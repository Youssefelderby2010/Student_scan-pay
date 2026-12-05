/**
 * Automated in-memory D1-replica tests for Trial Subscription Duration & Paid Renewal Separation.
 * Strictly local (:memory: SQLite) — NEVER touches Cloudflare D1 Production.
 *
 * Run with: npx tsx scripts/test-trial-subscriptions.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import {onRequest} from '../functions/api/[[route]].ts';
import {createSqliteD1Adapter} from '../server/d1Adapter.ts';

function buildInMemoryD1() {
  const mem = new Database(':memory:');
  mem.exec(fs.readFileSync('migrations/0001_initial_schema.sql', 'utf8'));
  mem.exec(`
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO tenants (id, name, slug, status) VALUES
      ('main_tenant', 'Scan & Pay Owner', 'main_tenant', 'active'),
      ('tenant_legacy_no_sub', 'مؤسسة بدون اشتراك سابق', 'tenant_legacy_no_sub', 'active'),
      ('tenant_existing_38d', 'مؤسسة بفترة 38 يوم سابقة', 'tenant_existing_38d', 'active');
  `);

  for (const tbl of [
    'users',
    'teachers',
    'groups',
    'students',
    'student_groups',
    'student_registration_requests',
    'attendance',
    'monthly_fees',
    'payments',
    'notifications',
    'audit_logs',
    'settings',
    'sessions',
  ]) {
    const cols = mem
      .prepare(`PRAGMA table_info(${tbl})`)
      .all()
      .map((c: unknown) => (c as {name: string}).name);
    if (!cols.includes('tenant_id')) {
      mem.exec(`ALTER TABLE ${tbl} ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'main_tenant'`);
    }
  }

  mem.exec(fs.readFileSync('migrations/0003_saas_subscriptions_text_compat.sql', 'utf8'));
  return {mem, d1: createSqliteD1Adapter(mem)};
}

async function runTests() {
  const {mem, d1} = buildInMemoryD1();

  const callApi = async (path: string, method = 'GET', body?: unknown, token?: string) => {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token) headers['authorization'] = `Bearer ${token}`;
    const req = new Request(`http://localhost/api${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const res = await onRequest({request: req, env: {DB: d1}});
    return {status: res.status, data: await res.json()};
  };

  // Seed Super Admin (id=1 in main_tenant)
  const setup = await callApi('/auth/setup-admin', 'POST', {
    full_name: 'صاحب المنصة',
    username: 'superowner',
    phone: '01000000099',
    center_name: 'Scan & Pay',
    password: 'SuperPassword123',
  });
  assert.ok(setup.status === 200 || setup.status === 201, 'Admin setup should succeed');
  mem.prepare('INSERT OR IGNORE INTO platform_admins (user_id, is_active) VALUES (1, 1)').run();
  const login = await callApi('/auth/login', 'POST', {
    identifier: 'superowner',
    password: 'SuperPassword123',
  });
  assert.equal(login.status, 200);
  const saToken: string = login.data.token;

  // Seed a pre-existing 38-day trial row to confirm our fix NEVER mutates existing rows automatically
  const preExisting38dEnd = new Date(Date.now() + 38 * 86400 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);
  mem
    .prepare(
      `INSERT INTO subscriptions (tenant_id, plan_name, status, monthly_price, currency, trial_ends_at, current_period_start, current_period_end, notes)
       VALUES ('tenant_existing_38d', 'trial_7d', 'trial', 300, 'EGP', ?, datetime('now'), ?, 'pre-existing row')`
    )
    .run(preExisting38dEnd, preExisting38dEnd);

  // 1. New tenant created in trial mode starts at EXACTLY 7 days
  const created = await callApi(
    '/super-admin/tenants',
    'POST',
    {
      name: 'مركز التجربة القياسي',
      slug: 'trial_std',
      admin_full_name: 'مدير التجربة',
      admin_username: 'trial_std_admin',
      admin_password: 'Password123',
      plan_mode: 'trial',
    },
    saToken
  );
  assert.equal(created.status, 201);
  const trialTenantId: string = created.data.tenant.id;
  assert.equal(created.data.subscription.effective_status, 'trial');
  assert.equal(created.data.subscription.days_remaining, 7);
  assert.equal(created.data.subscription.is_blocked, false);
  console.log('PASS 1: New tenant starts with exact 7-day trial');

  // 2. Attempting to send extend_months=1 with status='trial' is REJECTED (400)
  const blockedMonthlyTrial = await callApi(
    `/super-admin/tenants/${encodeURIComponent(trialTenantId)}/subscription/extend`,
    'POST',
    {status: 'trial', extend_months: 1, plan_name: 'trial_7d'},
    saToken
  );
  assert.equal(blockedMonthlyTrial.status, 400);
  assert.equal(blockedMonthlyTrial.data.code, 'TRIAL_MONTHLY_EXTENSION_FORBIDDEN');
  console.log('PASS 2: Sending extend_months with status=trial rejected (400 TRIAL_MONTHLY_EXTENSION_FORBIDDEN)');

  // 3. Setting status='trial' on a tenant without an existing subscription defaults to EXACTLY 7 days (NOT 31 days!)
  const initTrial = await callApi(
    '/super-admin/tenants/tenant_legacy_no_sub/subscription/extend',
    'POST',
    {status: 'trial'},
    saToken
  );
  assert.equal(initTrial.status, 200);
  assert.equal(initTrial.data.subscription.effective_status, 'trial');
  assert.equal(initTrial.data.subscription.days_remaining, 7);
  assert.equal(initTrial.data.subscription.plan_name, 'trial_7d');
  console.log('PASS 3: Activating trial without extend_months sets exact 7 days (never 31 days)');

  // 4. Countdown verification: 7 days, 6 days, 1 day, and 0 days (expired & blocked)
  const setTrialOffsetDays = (daysFromNow: number) => {
    const dt = new Date(Date.now() + daysFromNow * 86400 * 1000)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19);
    mem
      .prepare(`UPDATE subscriptions SET status = 'trial', trial_ends_at = ?, current_period_end = ? WHERE tenant_id = ?`)
      .run(dt, dt, trialTenantId);
  };

  setTrialOffsetDays(7);
  const day7Res = await callApi(`/super-admin/tenants/${encodeURIComponent(trialTenantId)}`, 'GET', undefined, saToken);
  assert.equal(day7Res.data.subscription.days_remaining, 7);
  assert.equal(day7Res.data.subscription.effective_status, 'trial');
  assert.equal(day7Res.data.subscription.is_blocked, false);

  setTrialOffsetDays(6);
  const day6Res = await callApi(`/super-admin/tenants/${encodeURIComponent(trialTenantId)}`, 'GET', undefined, saToken);
  assert.equal(day6Res.data.subscription.days_remaining, 6);
  assert.equal(day6Res.data.subscription.effective_status, 'trial');
  assert.equal(day6Res.data.subscription.is_blocked, false);

  setTrialOffsetDays(1);
  const day1Res = await callApi(`/super-admin/tenants/${encodeURIComponent(trialTenantId)}`, 'GET', undefined, saToken);
  assert.equal(day1Res.data.subscription.days_remaining, 1);
  assert.equal(day1Res.data.subscription.effective_status, 'trial');
  assert.equal(day1Res.data.subscription.is_expiring_soon, true);
  assert.equal(day1Res.data.subscription.is_blocked, false);

  setTrialOffsetDays(-0.01);
  const day0Res = await callApi(`/super-admin/tenants/${encodeURIComponent(trialTenantId)}`, 'GET', undefined, saToken);
  assert.equal(day0Res.data.subscription.days_remaining, 0);
  assert.equal(day0Res.data.subscription.effective_status, 'expired');
  assert.equal(day0Res.data.subscription.is_blocked, true);
  console.log('PASS 4: Trial countdown verified for 7, 6, 1, and 0 (expired + blocked) days');

  // 5. Paid monthly extension (status='active', extend_months=1 & 3) still works cleanly
  const paid1m = await callApi(
    `/super-admin/tenants/${encodeURIComponent(trialTenantId)}/subscription/extend`,
    'POST',
    {status: 'active', extend_months: 1, plan_name: 'monthly', notes: 'تجديد شهر مدفوع'},
    saToken
  );
  assert.equal(paid1m.status, 200);
  assert.equal(paid1m.data.subscription.effective_status, 'active');
  assert.equal(paid1m.data.subscription.plan_name, 'monthly');
  assert.ok(
    paid1m.data.subscription.days_remaining >= 28 && paid1m.data.subscription.days_remaining <= 31,
    `Expected 28..31 days for 1 paid month, got ${paid1m.data.subscription.days_remaining}`
  );
  assert.equal(paid1m.data.subscription.is_blocked, false);

  const paidPlus2m = await callApi(
    `/super-admin/tenants/${encodeURIComponent(trialTenantId)}/subscription/extend`,
    'POST',
    {status: 'active', extend_months: 2, plan_name: 'quarterly', notes: 'تمديد شهرين إضافيين'},
    saToken
  );
  assert.equal(paidPlus2m.status, 200);
  assert.equal(paidPlus2m.data.subscription.effective_status, 'active');
  assert.ok(
    paidPlus2m.data.subscription.days_remaining >= 88 && paidPlus2m.data.subscription.days_remaining <= 93,
    `Expected ~90 days for 1+2 paid months, got ${paidPlus2m.data.subscription.days_remaining}`
  );
  console.log(
    `PASS 5: Paid monthly extension works normally (1m=${paid1m.data.subscription.days_remaining}d, +2m=${paidPlus2m.data.subscription.days_remaining}d)`
  );

  // 6. Existing pre-fix 38-day row is NOT modified automatically on read
  const existingDet = await callApi('/super-admin/tenants/tenant_existing_38d', 'GET', undefined, saToken);
  assert.equal(existingDet.status, 200);
  assert.equal(existingDet.data.subscription.trial_ends_at, preExisting38dEnd);
  assert.equal(existingDet.data.subscription.days_remaining, 38);
  console.log('PASS 6: Pre-existing 38-day subscription row untouched automatically');

  // 7. Marking status='expired' sets days_remaining=0 and does NOT add a month
  const expRes = await callApi(
    `/super-admin/tenants/${encodeURIComponent(trialTenantId)}/subscription/extend`,
    'POST',
    {status: 'expired'},
    saToken
  );
  assert.equal(expRes.status, 200);
  assert.equal(expRes.data.subscription.effective_status, 'expired');
  assert.equal(expRes.data.subscription.days_remaining, 0);
  assert.equal(expRes.data.subscription.is_blocked, true);
  console.log('PASS 7: Setting status=expired immediately sets 0 days and blocks without adding months');

  console.log('\nALL 7 TRIAL & PAID SUBSCRIPTION TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
