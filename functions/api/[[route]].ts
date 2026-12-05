/**
 * Cloudflare Pages Functions API for Scan & Pay
 * Runs natively on Cloudflare Pages Free + Cloudflare D1 Free (binding: env.DB).
 *
 * Zero Node.js dependencies, zero local SQLite files, zero paid external APIs.
 * Uses Web Crypto API (PBKDF2-SHA256 + SHA-256) and Cloudflare D1 prepared statements.
 */

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<{
    success: boolean;
    meta: {last_row_id: number; changes: number};
    results?: T[];
  }>;
  all<T = Record<string, unknown>>(): Promise<{results: T[]}>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<T[]>;
}

export interface Env {
  DB: D1Database;
  ADMIN_INITIAL_PASSWORD?: string;
  ADMIN_RECOVERY_KEY?: string;
}

export interface CFContext {
  request: Request;
  env: Env;
  params?: {route?: string[]};
}

type Role = 'admin' | 'teacher' | 'accountant' | 'attendance_operator' | 'student';

interface TenantSubscriptionSummary {
  id: number | null;
  tenant_id: string;
  plan_name: string;
  status: 'trial' | 'active' | 'expired' | 'suspended';
  effective_status: 'trial' | 'active' | 'expired' | 'suspended';
  monthly_price: number;
  currency: string;
  trial_ends_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  days_remaining: number;
  is_expiring_soon: boolean;
  is_blocked: boolean;
  tenant_status: 'active' | 'suspended';
  renewal_instructions: string;
}

interface AuthUser {
  id: number;
  username: string;
  full_name: string;
  phone: string;
  role: Role;
  teacher_id: number | null;
  student_id: number | null;
  status: string;
  tenant_id: string;
  tenant_name: string;
  tenant_slug: string;
  tenant_status: 'active' | 'suspended';
  is_super_admin: boolean;
  subscription?: TenantSubscriptionSummary;
}

interface SchemaCapabilities {
  hasTenantsTable: boolean;
  tenantsIdIsText: boolean;
  hasTenantSlug: boolean;
  hasTenantPhone: boolean;
  hasTenantEmail: boolean;
  hasTenantAddress: boolean;
  hasTenantStatus: boolean;
  hasTenantSubscriptionPlan: boolean;
  hasTenantCreatedAt: boolean;
  hasTenantUpdatedAt: boolean;
  hasTenantSettingsTable: boolean;
  hasPlatformAdminsTable: boolean;
  hasPlatformSettingsTable: boolean;
  hasSubscriptionsTable: boolean;
  hasSubscriptionPaymentsTable: boolean;
  hasSubTrialEndsAt: boolean;
  hasSubNotes: boolean;
  hasSubUpdatedAt: boolean;
  hasSubPaySubscriptionId: boolean;
  hasSubPayRejectionReason: boolean;
  hasNotificationsTable: boolean;
  hasAuditLogsTable: boolean;
  hasSettingsTable: boolean;
  settingsHasTenantId: boolean;
  settingsHasUpdatedAt: boolean;
  defaultTenantId: string;
}

// ============================================================================
// Pure Web-Standard Helpers (Crypto + Validation)
// ============================================================================
function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return toHex(new Uint8Array(buf));
}

async function hashPasswordWeb(password: string): Promise<string> {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256'},
    key,
    256
  );
  return `pbkdf2$${toHex(saltBytes)}$${toHex(new Uint8Array(bits))}`;
}

async function verifyPasswordWeb(password: string, stored: string): Promise<boolean> {
  if (!stored || !stored.startsWith('pbkdf2$')) return false;
  const parts = stored.split('$');
  if (parts.length !== 3) return false;
  const [, saltHex, expectedHex] = parts;
  const matched = saltHex.match(/.{2}/g);
  if (!matched) return false;
  const saltBytes = new Uint8Array(matched.map((h) => parseInt(h, 16)));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256'},
    key,
    256
  );
  const actualHex = toHex(new Uint8Array(bits));
  if (actualHex.length !== expectedHex.length) return false;
  let diff = 0;
  for (let i = 0; i < actualHex.length; i++) {
    diff |= actualHex.charCodeAt(i) ^ expectedHex.charCodeAt(i);
  }
  return diff === 0;
}

async function verifySecretConstantTime(input: string, expected: string): Promise<boolean> {
  if (!input || !expected) return false;
  const [a, b] = await Promise.all([sha256Hex(input), sha256Hex(expected)]);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function countRecentAuditAttempts(
  db: D1Database,
  actions: string[],
  ipAddress: string,
  windowMinutes: number
): Promise<number> {
  const safeIp = ipAddress || 'unknown';
  const placeholders = actions.map(() => '?').join(', ');
  const row = await db
    .prepare(
      `SELECT COUNT(*) as c FROM audit_logs
       WHERE action IN (${placeholders})
         AND ip_address = ?
         AND created_at >= datetime('now', '-' || ? || ' minutes')`
    )
    .bind(...actions, safeIp, windowMinutes)
    .first<{c: number}>();
  return Number(row?.c || 0);
}

function randomHex(lenBytes: number): string {
  return toHex(crypto.getRandomValues(new Uint8Array(lenBytes)));
}

function generateQrToken(): string {
  return `SSP-${randomHex(12).toUpperCase()}`;
}

function convertArabicDigits(raw: string): string {
  return raw.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

function normalizePhone(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const converted = convertArabicDigits(raw)
    .replace(/[\s\-()+]/g, '')
    .trim();
  if (converted.startsWith('20') && converted.length === 12) {
    return '0' + converted.slice(2);
  }
  return converted;
}

function isValidPhone(phone: string): boolean {
  return /^01[0125][0-9]{8}$/.test(phone) || /^[0-9]{10,15}$/.test(phone);
}

function cleanText(raw: unknown, maxLen = 250): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

function cleanSlug(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function isValidBillingMonth(val: unknown): val is string {
  return typeof val === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(val);
}

function isValidIsoDate(val: unknown): val is string {
  return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val);
}

function validatePhotoDataUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const trimmed = raw.trim();
  if (trimmed.length > 450_000) {
    throw new Error('حجم الصورة كبير جداً (الحد الأقصى 300 كيلوبايت)');
  }
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    throw new Error('صيغة الصورة غير مدعومة (يدعم JPG, PNG, WebP فقط)');
  }
  return trimmed;
}

function getCurrentBillingMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function getTodayIsoDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function parsePositiveNumber(val: unknown, fallback = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.round(n * 100) / 100;
}

function parseSqliteDateMs(raw: string | null | undefined): number {
  if (!raw) return 0;
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toSqliteUtc(date: Date): string {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function addDaysToDate(base: Date, days: number): Date {
  return new Date(base.getTime() + days * 86400 * 1000);
}

function addMonthsToDate(base: Date, months: number): Date {
  const d = new Date(base.getTime());
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

function recalculateMonthlyFeeStatus(
  baseAmount: number,
  discountAmount: number,
  paidAmount: number,
  isExempt: number
): {final_amount: number; remaining_amount: number; status: 'unpaid' | 'partial' | 'paid' | 'exempt'} {
  if (isExempt === 1) {
    return {final_amount: 0, remaining_amount: 0, status: 'exempt'};
  }
  const finalAmount = Math.max(0, Math.round((baseAmount - discountAmount) * 100) / 100);
  const safePaid = Math.max(0, Math.round(paidAmount * 100) / 100);
  const remaining = Math.max(0, Math.round((finalAmount - safePaid) * 100) / 100);
  let status: 'unpaid' | 'partial' | 'paid' | 'exempt' = 'unpaid';
  if (finalAmount === 0 || remaining === 0) status = 'paid';
  else if (safePaid > 0) status = 'partial';
  return {final_amount: finalAmount, remaining_amount: remaining, status};
}

function getClientIp(request: Request): string {
  return request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || '';
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const parsed = await request.json();
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// ============================================================================
// D1 Database & Multi-Tenant Schema-Resilient Helpers
// Supports both legacy/production TEXT tenant_id ('main_tenant') without
// optional SaaS tables AND upgraded multi-tenant schemas seamlessly.
// ============================================================================
function normalizeTenantId(val: unknown, fallback = 'main_tenant'): string {
  if (val === null || val === undefined) return fallback;
  const s = String(val).trim();
  return s.length > 0 ? s : fallback;
}

interface SchemaCapsCacheEntry {
  promise: Promise<SchemaCapabilities>;
  expiresAt: number;
}
const SCHEMA_CAPS_TTL_COMPLETE_MS = 60_000;
const SCHEMA_CAPS_TTL_INCOMPLETE_MS = 5_000;
const schemaCapsCache = new WeakMap<D1Database, SchemaCapsCacheEntry>();

function hasAllSaasTables(caps: SchemaCapabilities): boolean {
  return (
    caps.hasPlatformSettingsTable &&
    caps.hasPlatformAdminsTable &&
    caps.hasTenantSettingsTable &&
    caps.hasSubscriptionsTable &&
    caps.hasSubscriptionPaymentsTable
  );
}

function isUniqueConstraintError(err: unknown): boolean {
  const parts: string[] = [];
  if (err instanceof Error) {
    parts.push(err.message);
    const cause = (err as Error & {cause?: unknown}).cause;
    if (cause instanceof Error) parts.push(cause.message);
    else if (cause !== undefined) parts.push(String(cause));
  } else {
    parts.push(String(err));
  }
  const combined = parts.join(' ').toLowerCase();
  return (
    combined.includes('unique constraint') ||
    combined.includes('sqlite_constraint_unique') ||
    combined.includes('idx_sub_payments_one_pending_per_tenant') ||
    combined.includes('unique')
  );
}

async function inspectSchemaCapabilities(db: D1Database): Promise<SchemaCapabilities> {
  const tablesRes = await db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
    .all<{name: string}>();
  const tableSet = new Set(tablesRes.results.map((r) => r.name));

  const hasTenantsTable = tableSet.has('tenants');
  const hasSettingsTable = tableSet.has('settings');
  const hasTenantSettingsTable = tableSet.has('tenant_settings');
  const hasPlatformAdminsTable = tableSet.has('platform_admins');
  const hasPlatformSettingsTable = tableSet.has('platform_settings');
  const hasSubscriptionsTable = tableSet.has('subscriptions');
  const hasSubscriptionPaymentsTable = tableSet.has('subscription_payments');
  const hasNotificationsTable = tableSet.has('notifications');
  const hasAuditLogsTable = tableSet.has('audit_logs');

  let tenantsIdIsText = true;
  let hasTenantSlug = false;
  let hasTenantPhone = false;
  let hasTenantEmail = false;
  let hasTenantAddress = false;
  let hasTenantStatus = false;
  let hasTenantSubscriptionPlan = false;
  let hasTenantCreatedAt = false;
  let hasTenantUpdatedAt = false;
  let defaultTenantId = 'main_tenant';

  if (hasTenantsTable) {
    const tColsRes = await db.prepare('PRAGMA table_info(tenants)').all<{name: string; type: string}>();
    const tCols = new Map(tColsRes.results.map((c) => [c.name.toLowerCase(), (c.type || '').toUpperCase()]));
    const idType = tCols.get('id') || 'TEXT';
    tenantsIdIsText = !idType.includes('INT');
    hasTenantSlug = tCols.has('slug');
    hasTenantPhone = tCols.has('phone');
    hasTenantEmail = tCols.has('email');
    hasTenantAddress = tCols.has('address');
    hasTenantStatus = tCols.has('status');
    hasTenantSubscriptionPlan = tCols.has('subscription_plan');
    hasTenantCreatedAt = tCols.has('created_at');
    hasTenantUpdatedAt = tCols.has('updated_at');

    const mainRow = await db
      .prepare(`SELECT id FROM tenants WHERE id = 'main_tenant' LIMIT 1`)
      .first<{id: string | number}>();
    if (mainRow && mainRow.id != null) {
      defaultTenantId = String(mainRow.id);
    } else {
      const firstRow = await db
        .prepare('SELECT id FROM tenants ORDER BY rowid ASC LIMIT 1')
        .first<{id: string | number}>();
      if (firstRow && firstRow.id != null) {
        defaultTenantId = String(firstRow.id);
      }
    }
  } else {
    const firstUserTenant = await db
      .prepare('SELECT tenant_id FROM users WHERE tenant_id IS NOT NULL ORDER BY id ASC LIMIT 1')
      .first<{tenant_id: string | number}>()
      .catch(() => null);
    if (firstUserTenant && firstUserTenant.tenant_id != null) {
      defaultTenantId = String(firstUserTenant.tenant_id);
    }
  }

  let hasSubTrialEndsAt = false;
  let hasSubNotes = false;
  let hasSubUpdatedAt = false;
  if (hasSubscriptionsTable) {
    const subColsRes = await db.prepare('PRAGMA table_info(subscriptions)').all<{name: string}>();
    const subCols = new Set(subColsRes.results.map((c) => c.name.toLowerCase()));
    hasSubTrialEndsAt = subCols.has('trial_ends_at');
    hasSubNotes = subCols.has('notes');
    hasSubUpdatedAt = subCols.has('updated_at');
  }

  let hasSubPaySubscriptionId = false;
  let hasSubPayRejectionReason = false;
  if (hasSubscriptionPaymentsTable) {
    const spColsRes = await db.prepare('PRAGMA table_info(subscription_payments)').all<{name: string}>();
    const spCols = new Set(spColsRes.results.map((c) => c.name.toLowerCase()));
    hasSubPaySubscriptionId = spCols.has('subscription_id');
    hasSubPayRejectionReason = spCols.has('rejection_reason');
  }

  let settingsHasTenantId = false;
  let settingsHasUpdatedAt = false;
  if (hasSettingsTable) {
    const sColsRes = await db.prepare('PRAGMA table_info(settings)').all<{name: string}>();
    const sCols = new Set(sColsRes.results.map((c) => c.name.toLowerCase()));
    settingsHasTenantId = sCols.has('tenant_id');
    settingsHasUpdatedAt = sCols.has('updated_at');
  }

  return {
    hasTenantsTable,
    tenantsIdIsText,
    hasTenantSlug,
    hasTenantPhone,
    hasTenantEmail,
    hasTenantAddress,
    hasTenantStatus,
    hasTenantSubscriptionPlan,
    hasTenantCreatedAt,
    hasTenantUpdatedAt,
    hasTenantSettingsTable,
    hasPlatformAdminsTable,
    hasPlatformSettingsTable,
    hasSubscriptionsTable,
    hasSubscriptionPaymentsTable,
    hasSubTrialEndsAt,
    hasSubNotes,
    hasSubUpdatedAt,
    hasSubPaySubscriptionId,
    hasSubPayRejectionReason,
    hasNotificationsTable,
    hasAuditLogsTable,
    hasSettingsTable,
    settingsHasTenantId,
    settingsHasUpdatedAt,
    defaultTenantId,
  };
}

function getSchemaCapabilities(db: D1Database): Promise<SchemaCapabilities> {
  const now = Date.now();
  const cached = schemaCapsCache.get(db);
  if (cached && now < cached.expiresAt) {
    return cached.promise;
  }
  const entry: SchemaCapsCacheEntry = {
    promise: Promise.resolve() as unknown as Promise<SchemaCapabilities>,
    expiresAt: now + SCHEMA_CAPS_TTL_INCOMPLETE_MS,
  };
  entry.promise = inspectSchemaCapabilities(db)
    .then((caps) => {
      entry.expiresAt = Date.now() + (hasAllSaasTables(caps) ? SCHEMA_CAPS_TTL_COMPLETE_MS : SCHEMA_CAPS_TTL_INCOMPLETE_MS);
      return caps;
    })
    .catch((err) => {
      if (schemaCapsCache.get(db) === entry) {
        schemaCapsCache.delete(db);
      }
      throw err;
    });
  schemaCapsCache.set(db, entry);
  return entry.promise;
}

function buildTenantSelectSql(caps: SchemaCapabilities, alias = 't'): string {
  const a = alias ? `${alias}.` : '';
  return [
    `${a}id as id`,
    `${a}name as name`,
    caps.hasTenantSlug ? `${a}slug as slug` : `${a}id as slug`,
    caps.hasTenantPhone ? `${a}phone as phone` : `'' as phone`,
    caps.hasTenantEmail ? `${a}email as email` : `'' as email`,
    caps.hasTenantAddress ? `${a}address as address` : `'' as address`,
    caps.hasTenantStatus ? `${a}status as status` : `'active' as status`,
    caps.hasTenantSubscriptionPlan ? `${a}subscription_plan as subscription_plan` : `'standard' as subscription_plan`,
    caps.hasTenantCreatedAt ? `${a}created_at as created_at` : `'' as created_at`,
  ].join(', ');
}

function cleanPlanName(val: unknown, fallback = 'monthly'): string {
  if (typeof val !== 'string') return fallback;
  const cleaned = val
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 40);
  return cleaned.length >= 2 ? cleaned : fallback;
}

async function getSetting(
  db: D1Database,
  key: string,
  defaultValue = '',
  tenantId?: string,
  capsOverride?: SchemaCapabilities
): Promise<string> {
  const caps = capsOverride || (await getSchemaCapabilities(db));
  const tid = normalizeTenantId(tenantId, caps.defaultTenantId);

  if (caps.hasTenantSettingsTable) {
    const row = await db
      .prepare('SELECT value FROM tenant_settings WHERE tenant_id = ? AND key = ?')
      .bind(tid, key)
      .first<{value: string}>();
    if (row) return row.value;
  }

  if (caps.hasSettingsTable) {
    if (caps.settingsHasTenantId) {
      const scoped = await db
        .prepare('SELECT value FROM settings WHERE key = ? AND tenant_id = ? LIMIT 1')
        .bind(key, tid)
        .first<{value: string}>();
      if (scoped) return scoped.value;
    }
    if (tid === caps.defaultTenantId || !caps.settingsHasTenantId) {
      const fallback = await db
        .prepare('SELECT value FROM settings WHERE key = ? LIMIT 1')
        .bind(key)
        .first<{value: string}>();
      if (fallback) return fallback.value;
    }
  }
  return defaultValue;
}

async function setSetting(
  db: D1Database,
  key: string,
  value: string,
  tenantId?: string,
  capsOverride?: SchemaCapabilities
): Promise<void> {
  const caps = capsOverride || (await getSchemaCapabilities(db));
  const tid = normalizeTenantId(tenantId, caps.defaultTenantId);

  if (caps.hasTenantSettingsTable) {
    await db
      .prepare(
        `INSERT INTO tenant_settings (tenant_id, key, value, updated_at)
         VALUES (?, ?, ?, datetime('now'))
         ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
      )
      .bind(tid, key, value)
      .run();
  }

  if (caps.hasSettingsTable && (!caps.hasTenantSettingsTable || tid === caps.defaultTenantId)) {
    if (caps.settingsHasTenantId) {
      const upd = await db
        .prepare(
          caps.settingsHasUpdatedAt
            ? `UPDATE settings SET value = ?, updated_at = datetime('now') WHERE key = ? AND tenant_id = ?`
            : `UPDATE settings SET value = ? WHERE key = ? AND tenant_id = ?`
        )
        .bind(value, key, tid)
        .run();
      if (!upd.meta?.changes) {
        const existingKey = await db
          .prepare('SELECT tenant_id FROM settings WHERE key = ? LIMIT 1')
          .bind(key)
          .first<{tenant_id?: string | number | null}>();
        if (existingKey && tid === caps.defaultTenantId) {
          await db
            .prepare(
              caps.settingsHasUpdatedAt
                ? `UPDATE settings SET value = ?, tenant_id = ?, updated_at = datetime('now') WHERE key = ?`
                : `UPDATE settings SET value = ?, tenant_id = ? WHERE key = ?`
            )
            .bind(value, tid, key)
            .run();
        } else {
          await db
            .prepare(
              caps.settingsHasUpdatedAt
                ? `INSERT OR REPLACE INTO settings (key, value, updated_at, tenant_id) VALUES (?, ?, datetime('now'), ?)`
                : `INSERT OR REPLACE INTO settings (key, value, tenant_id) VALUES (?, ?, ?)`
            )
            .bind(key, value, tid)
            .run();
        }
      }
    } else if (caps.settingsHasUpdatedAt) {
      await db
        .prepare(
          `INSERT INTO settings (key, value, updated_at)
           VALUES (?, ?, datetime('now'))
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
        )
        .bind(key, value)
        .run();
    } else {
      await db
        .prepare(
          `INSERT INTO settings (key, value)
           VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        )
        .bind(key, value)
        .run();
    }
  }
}

async function getPlatformSetting(
  db: D1Database,
  key: string,
  defaultValue = '',
  capsOverride?: SchemaCapabilities
): Promise<string> {
  const caps = capsOverride || (await getSchemaCapabilities(db));
  if (!caps.hasPlatformSettingsTable) return defaultValue;
  const row = await db
    .prepare('SELECT value FROM platform_settings WHERE key = ?')
    .bind(key)
    .first<{value: string}>();
  return row ? row.value : defaultValue;
}

async function setPlatformSetting(
  db: D1Database,
  key: string,
  value: string,
  capsOverride?: SchemaCapabilities
): Promise<void> {
  const caps = capsOverride || (await getSchemaCapabilities(db));
  if (!caps.hasPlatformSettingsTable) return;
  await db
    .prepare(
      `INSERT INTO platform_settings (key, value, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    )
    .bind(key, value)
    .run();
}

function buildSeedTenantDefaultSettingsStmts(
  db: D1Database,
  tenantId: string,
  tenantName: string,
  phone = '',
  address = '',
  currency = 'EGP',
  caps: SchemaCapabilities
): D1PreparedStatement[] {
  if (!caps.hasTenantSettingsTable) return [];
  const defaults: Array<[string, string]> = [
    ['center_name', tenantName],
    ['center_phone', phone],
    ['center_address', address],
    ['currency', currency || 'EGP'],
    ['currency_label', 'ج.م'],
    ['default_monthly_fee', '300'],
    ['receipt_footer', 'شكراً لتعاونكم — Scan & Pay'],
    ['registration_open', '1'],
  ];
  return defaults.map(([k, v]) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO tenant_settings (tenant_id, key, value, updated_at)
         VALUES (?, ?, ?, datetime('now'))`
      )
      .bind(tenantId, k, v)
  );
}

async function seedTenantDefaultSettings(
  db: D1Database,
  tenantId: string,
  tenantName: string,
  phone = '',
  address = '',
  capsOverride?: SchemaCapabilities
): Promise<void> {
  const caps = capsOverride || (await getSchemaCapabilities(db));
  if (!caps.hasTenantSettingsTable) return;
  const currency = await getPlatformSetting(db, 'currency', 'EGP', caps);
  const stmts = buildSeedTenantDefaultSettingsStmts(db, tenantId, tenantName, phone, address, currency, caps);
  if (stmts.length > 0) {
    await db.batch(stmts);
  }
}

async function evaluateTenantSubscription(
  db: D1Database,
  tenantIdRaw: string,
  capsOverride?: SchemaCapabilities
): Promise<TenantSubscriptionSummary> {
  const caps = capsOverride || (await getSchemaCapabilities(db));
  const tenantId = normalizeTenantId(tenantIdRaw, caps.defaultTenantId);
  const defaultInstructions =
    'قم بتحويل قيمة الاشتراك عبر فودافون كاش أو إنستاباي ثم أرسل طلب التجديد مع رقم العملية ليتم التفعيل فوراً.';

  let tenantStatus: 'active' | 'suspended' = 'active';
  let tenantPlan = 'standard';
  if (caps.hasTenantsTable) {
    const selCols: string[] = [];
    if (caps.hasTenantStatus) selCols.push('status');
    if (caps.hasTenantSubscriptionPlan) selCols.push('subscription_plan');
    if (selCols.length > 0) {
      const tRow = await db
        .prepare(`SELECT ${selCols.join(', ')} FROM tenants WHERE id = ?`)
        .bind(tenantId)
        .first<{status?: string; subscription_plan?: string}>();
      if (tRow?.status === 'suspended') {
        tenantStatus = 'suspended';
      }
      if (tRow?.subscription_plan && String(tRow.subscription_plan).trim()) {
        tenantPlan = String(tRow.subscription_plan).trim();
      }
    }
  }

  // If the subscriptions table does not exist on the existing D1 database,
  // keep active tenants operational without crashing or blocking login/API access.
  if (!caps.hasSubscriptionsTable) {
    const isBlocked = tenantStatus === 'suspended';
    return {
      id: null,
      tenant_id: tenantId,
      plan_name: tenantPlan,
      status: isBlocked ? 'suspended' : 'active',
      effective_status: isBlocked ? 'suspended' : 'active',
      monthly_price: 300,
      currency: 'EGP',
      trial_ends_at: null,
      current_period_start: null,
      current_period_end: null,
      days_remaining: 0,
      is_expiring_soon: false,
      is_blocked: isBlocked,
      tenant_status: tenantStatus,
      renewal_instructions: defaultInstructions,
    };
  }

  const trialEndSelect = caps.hasSubTrialEndsAt ? 'trial_ends_at' : 'NULL as trial_ends_at';
  const [subRow, warningDaysStr, defaultPriceStr, currencyStr, instructions] = await Promise.all([
    db
      .prepare(
        `SELECT id, tenant_id, plan_name, status, monthly_price, currency, ${trialEndSelect},
                current_period_start, current_period_end
         FROM subscriptions
         WHERE tenant_id = ?
         ORDER BY id DESC
         LIMIT 1`
      )
      .bind(tenantId)
      .first<{
        id: number;
        tenant_id: string | number;
        plan_name: string;
        status: 'trial' | 'active' | 'expired' | 'suspended';
        monthly_price: number;
        currency: string;
        trial_ends_at: string | null;
        current_period_start: string;
        current_period_end: string;
      }>(),
    getPlatformSetting(db, 'expiry_warning_days', '3', caps),
    getPlatformSetting(db, 'default_monthly_price', '300', caps),
    getPlatformSetting(db, 'currency', 'EGP', caps),
    getPlatformSetting(db, 'renewal_instructions', defaultInstructions, caps),
  ]);

  const warningDays = Math.max(1, Math.floor(Number(warningDaysStr) || 3));
  const defaultPrice = parsePositiveNumber(defaultPriceStr, 300);

  // When no row exists in `subscriptions` yet (e.g. immediately after additive migration
  // where unconfirmed default periods are intentionally NOT fabricated), honor `tenants.status`:
  // active tenants (such as `main_tenant`) stay active & operational; suspended tenants (`arqm`) stay blocked.
  if (!subRow) {
    const isSuspended = tenantStatus === 'suspended';
    return {
      id: null,
      tenant_id: tenantId,
      plan_name: tenantPlan,
      status: isSuspended ? 'suspended' : 'active',
      effective_status: isSuspended ? 'suspended' : 'active',
      monthly_price: defaultPrice,
      currency: currencyStr || 'EGP',
      trial_ends_at: null,
      current_period_start: null,
      current_period_end: null,
      days_remaining: 0,
      is_expiring_soon: false,
      is_blocked: isSuspended,
      tenant_status: tenantStatus,
      renewal_instructions: instructions,
    };
  }

  const endRef = subRow.status === 'trial' && subRow.trial_ends_at ? subRow.trial_ends_at : subRow.current_period_end;
  const endMs = parseSqliteDateMs(endRef);
  const msRemaining = endMs - Date.now();
  const rawDaysRemaining = msRemaining > 0 ? Math.ceil(msRemaining / 86400000) : 0;

  let effectiveStatus: 'trial' | 'active' | 'expired' | 'suspended' = subRow.status;
  if (tenantStatus === 'suspended' || subRow.status === 'suspended') {
    effectiveStatus = 'suspended';
  } else if (subRow.status === 'expired' || msRemaining <= 0) {
    effectiveStatus = 'expired';
  }

  const daysRemaining = effectiveStatus === 'expired' ? 0 : rawDaysRemaining;
  const isBlocked = effectiveStatus === 'expired' || effectiveStatus === 'suspended';
  const isExpiringSoon = !isBlocked && daysRemaining <= warningDays;

  return {
    id: subRow.id,
    tenant_id: tenantId,
    plan_name: subRow.plan_name || tenantPlan,
    status: subRow.status,
    effective_status: effectiveStatus,
    monthly_price: subRow.monthly_price,
    currency: subRow.currency || currencyStr || 'EGP',
    trial_ends_at: subRow.trial_ends_at,
    current_period_start: subRow.current_period_start,
    current_period_end: subRow.current_period_end,
    days_remaining: daysRemaining,
    is_expiring_soon: isExpiringSoon,
    is_blocked: isBlocked,
    tenant_status: tenantStatus,
    renewal_instructions: instructions,
  };
}

async function nextD1Code(
  db: D1Database,
  entity: 'student' | 'teacher' | 'transaction' | 'reversal'
): Promise<string> {
  await db.batch([
    db.prepare('INSERT OR IGNORE INTO id_sequences (entity, last_value) VALUES (?, 0)').bind(entity),
    db.prepare('UPDATE id_sequences SET last_value = last_value + 1 WHERE entity = ?').bind(entity),
  ]);
  const row = await db
    .prepare('SELECT last_value FROM id_sequences WHERE entity = ?')
    .bind(entity)
    .first<{last_value: number}>();
  const val = row?.last_value || 1;
  if (entity === 'student') return `ST-${String(val).padStart(6, '0')}`;
  if (entity === 'teacher') return `TC-${String(val).padStart(4, '0')}`;
  if (entity === 'transaction') return `TXN-${String(val).padStart(6, '0')}`;
  return `REV-${String(val).padStart(6, '0')}`;
}

async function writeAuditLog(
  db: D1Database,
  params: {
    tenantId?: string;
    userId?: number | null;
    action: string;
    entityType: string;
    entityId?: string | number | null;
    details?: Record<string, unknown>;
    ipAddress?: string;
  }
): Promise<void> {
  const caps = await getSchemaCapabilities(db);
  const tid = normalizeTenantId(params.tenantId, caps.defaultTenantId);
  await db
    .prepare(
      `INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, details_json, ip_address)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      tid,
      params.userId ?? null,
      params.action,
      params.entityType,
      params.entityId != null ? String(params.entityId) : '',
      JSON.stringify(params.details ?? {}),
      params.ipAddress ?? ''
    )
    .run();
}

async function createSession(db: D1Database, userId: number, tenantId: string): Promise<string> {
  const rawToken = randomHex(32);
  const tokenHash = await sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + 7 * 86400 * 1000).toISOString();
  await db
    .prepare('INSERT INTO sessions (token_hash, user_id, tenant_id, expires_at) VALUES (?, ?, ?, ?)')
    .bind(tokenHash, userId, String(tenantId), expiresAt)
    .run();
  return rawToken;
}

async function checkIsSuperAdmin(
  db: D1Database,
  userId: number,
  role: string,
  tenantId: string,
  caps: SchemaCapabilities
): Promise<boolean> {
  if (role !== 'admin') return false;
  if (caps.hasPlatformAdminsTable) {
    const pa = await db
      .prepare('SELECT 1 as ok FROM platform_admins WHERE user_id = ? AND is_active = 1 LIMIT 1')
      .bind(userId)
      .first<{ok: number}>();
    return Boolean(pa?.ok);
  }
  // Fallback when platform_admins table is absent: primary active admin on the main tenant
  if (tenantId !== caps.defaultTenantId) return false;
  const primary = await db
    .prepare(`SELECT id FROM users WHERE tenant_id = ? AND role = 'admin' ORDER BY id ASC LIMIT 1`)
    .bind(caps.defaultTenantId)
    .first<{id: number}>();
  return primary ? primary.id === userId : userId === 1;
}

async function loadAuthUserById(
  db: D1Database,
  userId: number,
  capsOverride?: SchemaCapabilities
): Promise<AuthUser | null> {
  const caps = capsOverride || (await getSchemaCapabilities(db));
  const tenantJoin = caps.hasTenantsTable ? 'LEFT JOIN tenants t ON t.id = u.tenant_id' : '';
  const tenantCols = caps.hasTenantsTable
    ? `COALESCE(t.name, 'Scan & Pay') as tenant_name, ${
        caps.hasTenantSlug ? 'COALESCE(t.slug, u.tenant_id)' : 'u.tenant_id'
      } as tenant_slug, ${caps.hasTenantStatus ? "COALESCE(t.status, 'active')" : "'active'"} as tenant_status`
    : `'Scan & Pay' as tenant_name, u.tenant_id as tenant_slug, 'active' as tenant_status`;

  const row = await db
    .prepare(
      `SELECT u.id, u.username, u.full_name, u.phone, u.role, u.teacher_id, u.student_id, u.status,
              u.tenant_id, ${tenantCols}
       FROM users u
       ${tenantJoin}
       WHERE u.id = ?`
    )
    .bind(userId)
    .first<{
      id: number;
      username: string;
      full_name: string;
      phone: string;
      role: Role;
      teacher_id: number | null;
      student_id: number | null;
      status: string;
      tenant_id: string | number | null;
      tenant_name: string;
      tenant_slug: string | number | null;
      tenant_status: string;
    }>();

  if (!row) return null;
  const tenantId = normalizeTenantId(row.tenant_id, caps.defaultTenantId);
  const [isSuperAdmin, subscription] = await Promise.all([
    checkIsSuperAdmin(db, row.id, row.role, tenantId, caps),
    evaluateTenantSubscription(db, tenantId, caps),
  ]);

  return {
    id: row.id,
    username: row.username,
    full_name: row.full_name,
    phone: row.phone || '',
    role: row.role,
    teacher_id: row.teacher_id ?? null,
    student_id: row.student_id ?? null,
    status: row.status,
    tenant_id: tenantId,
    tenant_name: row.tenant_name || 'Scan & Pay',
    tenant_slug: normalizeTenantId(row.tenant_slug, tenantId),
    tenant_status: row.tenant_status === 'suspended' ? 'suspended' : 'active',
    is_super_admin: isSuperAdmin,
    subscription,
  };
}

async function authenticate(
  request: Request,
  db: D1Database,
  capsOverride?: SchemaCapabilities
): Promise<{user: AuthUser; tokenHash: string} | null> {
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const caps = capsOverride || (await getSchemaCapabilities(db));

  const tenantJoin = caps.hasTenantsTable ? 'LEFT JOIN tenants t ON t.id = u.tenant_id' : '';
  const tenantCols = caps.hasTenantsTable
    ? `COALESCE(t.name, 'Scan & Pay') as tenant_name, ${
        caps.hasTenantSlug ? 'COALESCE(t.slug, u.tenant_id)' : 'u.tenant_id'
      } as tenant_slug, ${caps.hasTenantStatus ? "COALESCE(t.status, 'active')" : "'active'"} as tenant_status`
    : `'Scan & Pay' as tenant_name, u.tenant_id as tenant_slug, 'active' as tenant_status`;

  const row = await db
    .prepare(
      `SELECT u.id, u.username, u.full_name, u.phone, u.role, u.teacher_id, u.student_id, u.status,
              u.tenant_id, ${tenantCols}, s.expires_at, s.tenant_id as session_tenant_id
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       ${tenantJoin}
       WHERE s.token_hash = ?`
    )
    .bind(tokenHash)
    .first<{
      id: number;
      username: string;
      full_name: string;
      phone: string;
      role: Role;
      teacher_id: number | null;
      student_id: number | null;
      status: string;
      tenant_id: string | number | null;
      session_tenant_id: string | number | null;
      tenant_name: string;
      tenant_slug: string | number | null;
      tenant_status: string;
      expires_at: string;
    }>();

  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    return null;
  }
  if (row.status !== 'active') return null;

  const userTenantId = normalizeTenantId(row.tenant_id, caps.defaultTenantId);
  if (row.session_tenant_id !== null && row.session_tenant_id !== undefined && String(row.session_tenant_id).trim() !== '') {
    if (String(row.session_tenant_id).trim() !== userTenantId) {
      return null;
    }
  }

  const [isSuperAdmin, subscription] = await Promise.all([
    checkIsSuperAdmin(db, row.id, row.role, userTenantId, caps),
    evaluateTenantSubscription(db, userTenantId, caps),
  ]);

  return {
    user: {
      id: row.id,
      username: row.username,
      full_name: row.full_name,
      phone: row.phone || '',
      role: row.role,
      teacher_id: row.teacher_id ?? null,
      student_id: row.student_id ?? null,
      status: row.status,
      tenant_id: userTenantId,
      tenant_name: row.tenant_name || 'Scan & Pay',
      tenant_slug: normalizeTenantId(row.tenant_slug, userTenantId),
      tenant_status: row.tenant_status === 'suspended' ? 'suspended' : 'active',
      is_super_admin: isSuperAdmin,
      subscription,
    },
    tokenHash,
  };
}

function hasRole(user: AuthUser, roles: Role[]): boolean {
  return roles.includes(user.role);
}

async function getStudentFullDetails(db: D1Database, studentId: number, tenantId: string) {
  const student = await db
    .prepare(
      `SELECT id, student_code, qr_token, full_name, phone, parent_phone,
              stage, grade, school_name, address, photo_data, status,
              custom_monthly_fee, notes, created_at, approved_at
       FROM students WHERE id = ? AND tenant_id = ?`
    )
    .bind(studentId, tenantId)
    .first<Record<string, unknown>>();
  if (!student) return null;

  const [groupsRes, attendanceRes, subscriptionsRes, paymentsRes, totals] = await Promise.all([
    db
      .prepare(
        `SELECT sg.id as enrollment_id, sg.group_id, sg.custom_monthly_fee, sg.enrolled_at,
                g.name as group_name, g.days_of_week, g.start_time, g.end_time, g.monthly_fee,
                t.id as teacher_id, t.full_name as teacher_name, t.subject
         FROM student_groups sg
         JOIN groups g ON g.id = sg.group_id AND g.tenant_id = ?
         JOIN teachers t ON t.id = g.teacher_id AND t.tenant_id = ?
         WHERE sg.student_id = ? AND sg.tenant_id = ? AND sg.status = 'active'`
      )
      .bind(tenantId, tenantId, studentId, tenantId)
      .all(),
    db
      .prepare(
        `SELECT a.id, a.session_date, a.scanned_at, a.method, g.name as group_name, t.full_name as teacher_name
         FROM attendance a
         JOIN groups g ON g.id = a.group_id AND g.tenant_id = ?
         JOIN teachers t ON t.id = g.teacher_id AND t.tenant_id = ?
         WHERE a.student_id = ? AND a.tenant_id = ?
         ORDER BY a.session_date DESC, a.scanned_at DESC
         LIMIT 100`
      )
      .bind(tenantId, tenantId, studentId, tenantId)
      .all(),
    db
      .prepare(
        `SELECT mf.*, g.name as group_name, t.full_name as teacher_name
         FROM monthly_fees mf
         JOIN groups g ON g.id = mf.group_id AND g.tenant_id = ?
         JOIN teachers t ON t.id = g.teacher_id AND t.tenant_id = ?
         WHERE mf.student_id = ? AND mf.tenant_id = ?
         ORDER BY mf.billing_month DESC`
      )
      .bind(tenantId, tenantId, studentId, tenantId)
      .all(),
    db
      .prepare(
        `SELECT p.*, g.name as group_name, t.full_name as teacher_name,
                pr.reversal_number, pr.reason as reversal_reason
         FROM payments p
         JOIN groups g ON g.id = p.group_id AND g.tenant_id = ?
         JOIN teachers t ON t.id = p.teacher_id AND t.tenant_id = ?
         LEFT JOIN payment_reversals pr ON pr.payment_id = p.id AND pr.tenant_id = ?
         WHERE p.student_id = ? AND p.tenant_id = ?
         ORDER BY p.created_at DESC`
      )
      .bind(tenantId, tenantId, tenantId, studentId, tenantId)
      .all(),
    db
      .prepare(
        `SELECT
          COALESCE((SELECT SUM(amount) FROM payments WHERE student_id = ? AND tenant_id = ? AND is_reversed = 0), 0) as total_paid,
          COALESCE((SELECT SUM(remaining_amount) FROM monthly_fees WHERE student_id = ? AND tenant_id = ? AND status IN ('unpaid', 'partial')), 0) as outstanding_balance`
      )
      .bind(studentId, tenantId, studentId, tenantId)
      .first<{total_paid: number; outstanding_balance: number}>(),
  ]);

  return {
    student,
    groups: groupsRes.results,
    attendance: attendanceRes.results,
    subscriptions: subscriptionsRes.results,
    payments: paymentsRes.results,
    totals: totals || {total_paid: 0, outstanding_balance: 0},
  };
}

async function resolvePublicTenant(
  db: D1Database,
  slugOrIdRaw: unknown,
  capsOverride?: SchemaCapabilities
): Promise<{id: string; name: string; slug: string; status: 'active' | 'suspended'} | null> {
  const caps = capsOverride || (await getSchemaCapabilities(db));
  const raw = typeof slugOrIdRaw === 'string' ? slugOrIdRaw.trim() : '';
  const requested = !raw || raw.toLowerCase() === 'default' ? caps.defaultTenantId : raw;

  if (!caps.hasTenantsTable) {
    return {
      id: caps.defaultTenantId,
      name: 'Scan & Pay',
      slug: caps.defaultTenantId,
      status: 'active',
    };
  }

  const fields = buildTenantSelectSql(caps, '');
  let row: {id: string | number; name: string; slug: string | number; status: string} | null = null;

  if (caps.hasTenantSlug) {
    row = await db
      .prepare(`SELECT ${fields} FROM tenants WHERE slug = ? OR id = ? LIMIT 1`)
      .bind(raw || 'default', requested)
      .first<{id: string | number; name: string; slug: string | number; status: string}>();
  } else {
    row = await db
      .prepare(`SELECT ${fields} FROM tenants WHERE id = ? LIMIT 1`)
      .bind(requested)
      .first<{id: string | number; name: string; slug: string | number; status: string}>();
  }

  if (!row && (!raw || raw.toLowerCase() === 'default')) {
    row = await db
      .prepare(`SELECT ${fields} FROM tenants ORDER BY rowid ASC LIMIT 1`)
      .first<{id: string | number; name: string; slug: string | number; status: string}>();
  }

  if (!row) return null;
  const tid = normalizeTenantId(row.id, caps.defaultTenantId);
  return {
    id: tid,
    name: row.name || 'Scan & Pay',
    slug: normalizeTenantId(row.slug, tid),
    status: row.status === 'suspended' ? 'suspended' : 'active',
  };
}

const TENANT_SLUG_REGEX = /^[a-z0-9][a-z0-9_-]{1,63}$/i;
const publicRateBuckets = new Map<string, number[]>();

function checkInMemoryRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const prev = publicRateBuckets.get(key) || [];
  const active = prev.filter((ts) => now - ts < windowMs);
  if (active.length >= maxRequests) {
    publicRateBuckets.set(key, active);
    return false;
  }
  active.push(now);
  publicRateBuckets.set(key, active);
  if (publicRateBuckets.size > 500) {
    for (const [k, list] of publicRateBuckets.entries()) {
      if (list.every((ts) => now - ts >= windowMs)) {
        publicRateBuckets.delete(k);
      }
    }
  }
  return true;
}

async function resolveStrictTenantBySlug(
  db: D1Database,
  rawSlug: unknown,
  capsOverride?: SchemaCapabilities
): Promise<{id: string; name: string; slug: string; status: 'active' | 'suspended'} | null> {
  if (typeof rawSlug !== 'string') return null;
  const slug = rawSlug.trim();
  if (!slug || !TENANT_SLUG_REGEX.test(slug)) return null;

  const caps = capsOverride || (await getSchemaCapabilities(db));
  if (!caps.hasTenantsTable) {
    return null;
  }

  const fields = buildTenantSelectSql(caps, '');
  let row: {id: string | number; name: string; slug: string | number; status: string} | null = null;

  if (caps.hasTenantSlug) {
    row = await db
      .prepare(`SELECT ${fields} FROM tenants WHERE LOWER(slug) = LOWER(?) LIMIT 1`)
      .bind(slug)
      .first<{id: string | number; name: string; slug: string | number; status: string}>();
  } else {
    row = await db
      .prepare(`SELECT ${fields} FROM tenants WHERE LOWER(id) = LOWER(?) LIMIT 1`)
      .bind(slug)
      .first<{id: string | number; name: string; slug: string | number; status: string}>();
  }

  if (!row) return null;
  const tid = normalizeTenantId(row.id, caps.defaultTenantId);
  return {
    id: tid,
    name: row.name || 'Scan & Pay',
    slug: normalizeTenantId(row.slug, tid),
    status: row.status === 'suspended' ? 'suspended' : 'active',
  };
}

// ============================================================================
// Main Cloudflare Pages Function Router
// ============================================================================
export const onRequest = async (context: CFContext): Promise<Response> => {
  const {request, env} = context;
  const db = env.DB;
  if (!db) {
    return json({error: 'D1 database binding "DB" is not configured in Cloudflare Pages.'}, 500);
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, '') || '/';
  const method = request.method.toUpperCase();
  const ip = getClientIp(request);

  try {
    const caps = await getSchemaCapabilities(db);

    // =======================================================================
    // 1. AUTHENTICATION & FIRST-RUN SETUP
    // =======================================================================
    if (path === '/auth/status' && method === 'GET') {
      const tenantSlug = url.searchParams.get('tenant') || 'default';
      const targetTenant = (await resolvePublicTenant(db, tenantSlug, caps)) || {
        id: caps.defaultTenantId,
        name: 'Scan & Pay',
        slug: caps.defaultTenantId,
        status: 'active' as const,
      };
      const adminRow = await db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin'`).first<{c: number}>();
      const [rawCenterName, currencyLabel] = await Promise.all([
        getSetting(db, 'center_name', targetTenant.name || 'Scan & Pay', targetTenant.id, caps),
        getSetting(db, 'currency_label', 'ج.م', targetTenant.id, caps),
      ]);
      const centerName =
        !rawCenterName || /^(student\s+scan\s*&\s*pay|arqam|arqm|أرقام)$/i.test(rawCenterName.trim())
          ? targetTenant.name || 'Scan & Pay'
          : rawCenterName;
      const hasEnv = Boolean(env.ADMIN_INITIAL_PASSWORD?.trim());
      return json({
        needsInitialSetup: (adminRow?.c || 0) === 0,
        hasEnvAdminPassword: hasEnv,
        centerName,
        currencyLabel,
        registrationOpen: false,
        tenantSlug: targetTenant.slug,
      });
    }

    if (path === '/auth/setup-admin' && method === 'POST') {
      const adminRow = await db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin'`).first<{c: number}>();
      if ((adminRow?.c || 0) > 0) {
        return json({error: 'تم إعداد حساب المدير مسبقاً. يرجى تسجيل الدخول.'}, 403);
      }
      const body = await readJsonBody(request);
      const fullName = cleanText(body.full_name, 120);
      const username = cleanText(body.username, 80).toLowerCase();
      const phone = normalizePhone(body.phone || '');
      const password = typeof body.password === 'string' ? body.password : '';
      const centerName = cleanText(body.center_name, 120);

      if (fullName.length < 3) {
        return json({error: 'يرجى إدخال اسم المدير الكامل (3 أحرف على الأقل).'}, 400);
      }
      if (!/^[a-z0-9._@-]{3,80}$/.test(username)) {
        return json({error: 'اسم المستخدم يجب أن يكون بالأحرف الإنجليزية أو الأرقام (3 أحرف على الأقل).'}, 400);
      }
      if (password.length < 6) {
        return json({error: 'كلمة المرور يجب أن لا تقل عن 6 أحرف.'}, 400);
      }

      const hashed = await hashPasswordWeb(password);
      const ins = await db
        .prepare(
          `INSERT INTO users (tenant_id, username, full_name, phone, password_hash, role, status)
           VALUES (?, ?, ?, ?, ?, 'admin', 'active')`
        )
        .bind(caps.defaultTenantId, username, fullName, phone, hashed)
        .run();
      const adminId = ins.meta.last_row_id;

      // Grant initial owner Super Admin access automatically if table exists
      if (caps.hasPlatformAdminsTable) {
        await db
          .prepare(`INSERT OR IGNORE INTO platform_admins (user_id, is_active) VALUES (?, 1)`)
          .bind(adminId)
          .run();
      }

      if (centerName) {
        await setSetting(db, 'center_name', centerName, caps.defaultTenantId, caps);
        if (caps.hasTenantsTable) {
          await db
            .prepare(
              caps.hasTenantUpdatedAt
                ? `UPDATE tenants SET name = ?, updated_at = datetime('now') WHERE id = ?`
                : `UPDATE tenants SET name = ? WHERE id = ?`
            )
            .bind(centerName, caps.defaultTenantId)
            .run();
        }
      }
      await writeAuditLog(db, {
        tenantId: caps.defaultTenantId,
        userId: adminId,
        action: 'ADMIN_INITIAL_SETUP',
        entityType: 'user',
        entityId: adminId,
        details: {username, superAdminGranted: true},
        ipAddress: ip,
      });

      const token = await createSession(db, adminId, caps.defaultTenantId);
      const user = await loadAuthUserById(db, adminId, caps);
      return json({token, user}, 201);
    }

    if (path === '/auth/login' && method === 'POST') {
      const body = await readJsonBody(request);
      const rawIdentifier = cleanText(body.identifier, 120);
      const identifier = convertArabicDigits(rawIdentifier);
      const password = typeof body.password === 'string' ? body.password : '';

      if (!identifier || !password) {
        return json({error: 'يرجى إدخال اسم المستخدم (أو رقم الطالب) وكلمة المرور.'}, 400);
      }

      const normalizedLower = identifier.toLowerCase();
      const normalizedUpper = identifier.toUpperCase();
      const normalizedPhone = normalizePhone(identifier);

      // Optional env ADMIN_INITIAL_PASSWORD support for bootstrapping
      const envAdminPass = env.ADMIN_INITIAL_PASSWORD?.trim();
      if (envAdminPass && normalizedLower === 'admin' && password === envAdminPass) {
        let adminIdRow = await db
          .prepare(`SELECT id, tenant_id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1`)
          .first<{id: number; tenant_id: string | number}>();
        if (!adminIdRow) {
          const hashed = await hashPasswordWeb(envAdminPass);
          const ins = await db
            .prepare(
              `INSERT INTO users (tenant_id, username, full_name, phone, password_hash, role, status)
               VALUES (?, 'admin', 'مدير النظام', '', ?, 'admin', 'active')`
            )
            .bind(caps.defaultTenantId, hashed)
            .run();
          if (caps.hasPlatformAdminsTable) {
            await db
              .prepare(`INSERT OR IGNORE INTO platform_admins (user_id, is_active) VALUES (?, 1)`)
              .bind(ins.meta.last_row_id)
              .run();
          }
          adminIdRow = {id: ins.meta.last_row_id, tenant_id: caps.defaultTenantId};
        }
        const adminUser = await loadAuthUserById(db, adminIdRow.id, caps);
        if (adminUser) {
          const token = await createSession(db, adminUser.id, adminUser.tenant_id);
          return json({token, user: adminUser});
        }
      }

      const candidates = await db
        .prepare(
          `SELECT u.*, s.status as student_status
           FROM users u
           LEFT JOIN students s ON s.id = u.student_id AND s.tenant_id = u.tenant_id
           WHERE LOWER(u.username) = ?
              OR UPPER(u.username) = ?
              OR (u.phone != '' AND u.phone = ?)
              OR UPPER(s.student_code) = ?
              OR LOWER(TRIM(u.full_name)) = ?
           ORDER BY CASE WHEN u.role = 'admin' THEN 0 ELSE 1 END, u.id ASC`
        )
        .bind(normalizedLower, normalizedUpper, normalizedPhone || identifier, normalizedUpper, normalizedLower)
        .all<Record<string, unknown>>();

      let matchedRow: Record<string, unknown> | null = null;
      for (const row of candidates.results) {
        if (await verifyPasswordWeb(password, String(row.password_hash || ''))) {
          matchedRow = row;
          break;
        }
      }

      if (!matchedRow) {
        return json({error: 'بيانات الدخول غير صحيحة.'}, 401);
      }
      if (matchedRow.role === 'student' && (matchedRow.student_status === 'pending' || matchedRow.status === 'pending')) {
        return json({error: 'طلب تسجيلك ما زال قيد المراجعة من قبل الإدارة. سيتم تفعيل الحساب فور الموافقة.'}, 403);
      }
      if (matchedRow.role === 'student' && matchedRow.student_status === 'rejected') {
        return json({error: 'عذراً، تم رفض طلب التسجيل الخاص بك. يرجى مراجعة الإدارة.'}, 403);
      }
      if (matchedRow.status !== 'active') {
        return json({error: 'هذا الحساب غير مفعل حالياً. يرجى التواصل مع إدارة المركز.'}, 403);
      }

      const userId = Number(matchedRow.id);
      const authUser = await loadAuthUserById(db, userId, caps);
      if (!authUser) {
        return json({error: 'تعذر تحميل بيانات الحساب والمؤسسة.'}, 500);
      }
      const token = await createSession(db, userId, authUser.tenant_id);
      await writeAuditLog(db, {
        tenantId: authUser.tenant_id,
        userId,
        action: 'USER_LOGIN',
        entityType: 'user',
        entityId: userId,
        details: {role: authUser.role, tenantId: authUser.tenant_id},
        ipAddress: ip,
      });

      return json({token, user: authUser});
    }

    // Public Password Reset Request (Students & Staff — zero enumeration, rate limited, tenant-routed)
    if (path === '/auth/request-password-reset' && method === 'POST') {
      const safeIp = ip || 'unknown';
      const recentAttempts = await countRecentAuditAttempts(
        db,
        ['PASSWORD_RESET_REQUESTED', 'PASSWORD_RESET_REQUEST_IGNORED'],
        safeIp,
        15
      );
      if (recentAttempts >= 5) {
        return json(
          {error: 'تم تجاوز الحد المسموح من طلبات الاستعادة. يرجى الانتظار 15 دقيقة والمحاولة مرة أخرى.'},
          429
        );
      }

      const body = await readJsonBody(request);
      const accountType = body.account_type === 'staff' ? 'staff' : 'student';
      const identifierRaw = cleanText(body.identifier, 120);
      const note = cleanText(body.note || '', 200);

      if (identifierRaw.length < 2) {
        return json({error: 'يرجى إدخال كود الطالب أو اسم المستخدم.'}, 400);
      }

      const normalized = convertArabicDigits(identifierRaw).trim();
      const genericResponse = {
        success: true,
        message:
          'تم استلام طلبك. إذا كانت البيانات مطابقة لحساب نشط، فستقوم إدارة المركز بمراجعته وإعادة تعيين كلمة المرور وإبلاغك.',
      };

      if (accountType === 'student') {
        const upperCode = normalized.toUpperCase();
        const phone = normalizePhone(normalized);
        const studentRow = await db
          .prepare(
            `SELECT s.id as student_id, s.tenant_id, s.student_code, s.full_name, u.id as user_id
             FROM students s
             JOIN users u ON u.student_id = s.id AND u.role = 'student' AND u.tenant_id = s.tenant_id
             WHERE s.status = 'approved' AND u.status = 'active'
               AND (UPPER(s.student_code) = ? OR (s.phone != '' AND s.phone = ?))
             LIMIT 1`
          )
          .bind(upperCode, phone || '__no_phone__')
          .first<{student_id: number; tenant_id: string | number; student_code: string; full_name: string; user_id: number}>();

        if (studentRow) {
          const rowTenantId = normalizeTenantId(studentRow.tenant_id, caps.defaultTenantId);
          const notifMsg = note
            ? `الطالب ${studentRow.full_name} (${studentRow.student_code}) طلب إعادة تعيين كلمة المرور. ملاحظة: ${note}`
            : `الطالب ${studentRow.full_name} (${studentRow.student_code}) طلب إعادة تعيين كلمة المرور.`;
          await db
            .prepare(
              `INSERT INTO notifications (tenant_id, recipient_role, title, message, type, related_entity, related_id)
               VALUES (?, 'admin', 'طلب إعادة تعيين كلمة مرور طالب', ?, 'password_reset', 'student', ?)`
            )
            .bind(rowTenantId, notifMsg, studentRow.student_id)
            .run();
          await writeAuditLog(db, {
            tenantId: rowTenantId,
            userId: null,
            action: 'PASSWORD_RESET_REQUESTED',
            entityType: 'student',
            entityId: studentRow.student_id,
            details: {accountType: 'student', studentCode: studentRow.student_code},
            ipAddress: safeIp,
          });
        } else {
          await writeAuditLog(db, {
            tenantId: caps.defaultTenantId,
            userId: null,
            action: 'PASSWORD_RESET_REQUEST_IGNORED',
            entityType: 'auth',
            entityId: '',
            details: {accountType: 'student'},
            ipAddress: safeIp,
          });
        }
        return json(genericResponse);
      }

      // Staff / Teacher reset request (never allow admin accounts here)
      const lowerUsername = normalized.toLowerCase();
      const staffRow = await db
        .prepare(
          `SELECT id, tenant_id, username, full_name, role
           FROM users
           WHERE LOWER(username) = ?
             AND role IN ('teacher', 'accountant', 'attendance_operator')
             AND status = 'active'
           LIMIT 1`
        )
        .bind(lowerUsername)
        .first<{id: number; tenant_id: string | number; username: string; full_name: string; role: string}>();

      if (staffRow) {
        const rowTenantId = normalizeTenantId(staffRow.tenant_id, caps.defaultTenantId);
        const notifMsg = note
          ? `المستخدم ${staffRow.full_name} (${staffRow.username}) طلب إعادة تعيين كلمة المرور. ملاحظة: ${note}`
          : `المستخدم ${staffRow.full_name} (${staffRow.username}) طلب إعادة تعيين كلمة المرور.`;
        await db
          .prepare(
            `INSERT INTO notifications (tenant_id, recipient_role, title, message, type, related_entity, related_id)
             VALUES (?, 'admin', 'طلب إعادة تعيين كلمة مرور موظف/معلم', ?, 'password_reset', 'user', ?)`
          )
          .bind(rowTenantId, notifMsg, staffRow.id)
          .run();
        await writeAuditLog(db, {
          tenantId: rowTenantId,
          userId: null,
          action: 'PASSWORD_RESET_REQUESTED',
          entityType: 'user',
          entityId: staffRow.id,
          details: {accountType: 'staff', username: staffRow.username, role: staffRow.role},
          ipAddress: safeIp,
        });
      } else {
        await writeAuditLog(db, {
          tenantId: caps.defaultTenantId,
          userId: null,
          action: 'PASSWORD_RESET_REQUEST_IGNORED',
          entityType: 'auth',
          entityId: '',
          details: {accountType: 'staff'},
          ipAddress: safeIp,
        });
      }
      return json(genericResponse);
    }

    // Emergency Admin Recovery (Requires Cloudflare Secret ADMIN_RECOVERY_KEY)
    if (path === '/auth/admin-recovery' && method === 'POST') {
      const safeIp = ip || 'unknown';
      const failedAttempts = await countRecentAuditAttempts(db, ['ADMIN_RECOVERY_FAILED'], safeIp, 15);
      if (failedAttempts >= 5) {
        return json(
          {error: 'تم حظر محاولات استرداد المدير مؤقتاً بسبب تكرار المحاولات الفاشلة. يرجى الانتظار 15 دقيقة.'},
          429
        );
      }

      const configuredKey = (env.ADMIN_RECOVERY_KEY || '').trim();
      if (!configuredKey || configuredKey.length < 16) {
        return json(
          {
            error:
              'آلية استرداد المدير غير مفعلة على الخادم. يرجى ضبط متغير البيئة السري ADMIN_RECOVERY_KEY (بطول 16 حرفاً على الأقل) في إعدادات Cloudflare.',
          },
          503
        );
      }

      const body = await readJsonBody(request);
      const username = cleanText(body.username, 80).toLowerCase();
      const recoveryKey = typeof body.recovery_key === 'string' ? body.recovery_key.trim() : '';
      const newPassword = typeof body.new_password === 'string' ? body.new_password : '';

      if (!username || !recoveryKey) {
        return json({error: 'يرجى إدخال اسم مستخدم المدير ومفتاح الاسترداد السري.'}, 400);
      }
      if (newPassword.length < 8) {
        return json({error: 'يجب أن لا تقل كلمة مرور المدير الجديدة عن 8 أحرف.'}, 400);
      }

      const [keyValid, adminUser] = await Promise.all([
        verifySecretConstantTime(recoveryKey, configuredKey),
        db
          .prepare(`SELECT id, tenant_id, username, status FROM users WHERE LOWER(username) = ? AND role = 'admin' LIMIT 1`)
          .bind(username)
          .first<{id: number; tenant_id: string | number; username: string; status: string}>(),
      ]);

      const adminTenantId = normalizeTenantId(adminUser?.tenant_id, caps.defaultTenantId);
      if (!keyValid || !adminUser || adminUser.status !== 'active') {
        await writeAuditLog(db, {
          tenantId: adminTenantId,
          userId: null,
          action: 'ADMIN_RECOVERY_FAILED',
          entityType: 'auth',
          entityId: '',
          details: {reason: keyValid ? 'invalid_admin_account' : 'invalid_recovery_key'},
          ipAddress: safeIp,
        });
        return json({error: 'تعذر التحقق من بيانات استرداد المدير.'}, 403);
      }

      const passHash = await hashPasswordWeb(newPassword);
      await db.batch([
        db
          .prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`)
          .bind(passHash, adminUser.id),
        db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(adminUser.id),
      ]);

      await writeAuditLog(db, {
        tenantId: adminTenantId,
        userId: adminUser.id,
        action: 'ADMIN_PASSWORD_RECOVERED',
        entityType: 'user',
        entityId: adminUser.id,
        details: {username: adminUser.username, sessionsInvalidated: true},
        ipAddress: safeIp,
      });

      return json({
        success: true,
        message: 'تم إعادة تعيين كلمة مرور المدير بنجاح وإنهاء جميع الجلسات السابقة. يمكنك الآن تسجيل الدخول بكلمة المرور الجديدة.',
      });
    }

    // =======================================================================
    // 2. PUBLIC STUDENT SELF-REGISTRATION — STRICTLY PER-TENANT (/register/:slug)
    //    Global unified endpoints remain permanently blocked (403).
    // =======================================================================
    if (path === '/public/registration-options' && method === 'GET') {
      return json(
        {
          error: 'التسجيل العام الموحد غير متاح. يرجى استخدام رابط التسجيل الخاص بمركزك.',
          code: 'GLOBAL_REGISTRATION_DISABLED',
          registrationOpen: false,
          teachers: [],
          groups: [],
        },
        403
      );
    }

    if (path === '/public/register' && method === 'POST') {
      return json(
        {
          error: 'التسجيل العام الموحد غير متاح. يرجى استخدام رابط التسجيل الخاص بمركزك.',
          code: 'GLOBAL_REGISTRATION_DISABLED',
        },
        403
      );
    }

    const publicTenantRegMatch = path.match(/^\/public\/register\/([^/]+)$/);
    if (publicTenantRegMatch && method === 'GET') {
      const safeIp = ip || 'unknown';
      if (!checkInMemoryRateLimit(`pub_reg_info:${safeIp}`, 30, 60_000)) {
        return json({error: 'تم تجاوز عدد الطلبات المسموح به. يرجى المحاولة بعد قليل.'}, 429);
      }

      let rawSlug = '';
      try {
        rawSlug = decodeURIComponent(publicTenantRegMatch[1]).trim();
      } catch {
        return json({error: 'رابط المؤسسة غير صالح.'}, 400);
      }

      const targetTenant = await resolveStrictTenantBySlug(db, rawSlug, caps);
      if (!targetTenant) {
        return json({error: 'رابط التسجيل غير صحيح أو المؤسسة غير موجودة.'}, 404);
      }

      const subState = await evaluateTenantSubscription(db, targetTenant.id, caps);
      if (targetTenant.status === 'suspended' || subState.is_blocked) {
        return json(
          {
            registrationOpen: false,
            blocked: true,
            centerName: targetTenant.name,
            tenantSlug: targetTenant.slug,
            error: 'التسجيل غير متاح حالياً لهذه المؤسسة.',
          },
          403
        );
      }

      const [regOpen, centerName] = await Promise.all([
        getSetting(db, 'registration_open', '1', targetTenant.id, caps),
        getSetting(db, 'center_name', targetTenant.name, targetTenant.id, caps),
      ]);

      return json({
        registrationOpen: regOpen === '1',
        centerName: centerName || targetTenant.name,
        tenantSlug: targetTenant.slug,
      });
    }

    if (publicTenantRegMatch && method === 'POST') {
      const safeIp = ip || 'unknown';
      if (!checkInMemoryRateLimit(`pub_reg_submit:${safeIp}`, 8, 5 * 60_000)) {
        return json(
          {error: 'تم تجاوز الحد المسموح من محاولات التسجيل. يرجى الانتظار قليلاً والمحاولة مرة أخرى.'},
          429
        );
      }
      const recentRegAttempts = await countRecentAuditAttempts(
        db,
        ['STUDENT_SELF_REGISTERED', 'STUDENT_SELF_REGISTER_REJECTED'],
        safeIp,
        15
      );
      if (recentRegAttempts >= 10) {
        return json(
          {error: 'تم تجاوز الحد المسموح من محاولات التسجيل. يرجى الانتظار 15 دقيقة والمحاولة مرة أخرى.'},
          429
        );
      }

      let rawSlug = '';
      try {
        rawSlug = decodeURIComponent(publicTenantRegMatch[1]).trim();
      } catch {
        return json({error: 'رابط المؤسسة غير صالح.'}, 400);
      }

      const targetTenant = await resolveStrictTenantBySlug(db, rawSlug, caps);
      if (!targetTenant) {
        await writeAuditLog(db, {
          tenantId: caps.defaultTenantId,
          action: 'STUDENT_SELF_REGISTER_REJECTED',
          entityType: 'registration',
          entityId: rawSlug.slice(0, 64),
          details: {reason: 'INVALID_TENANT_SLUG'},
          ipAddress: safeIp,
        });
        return json({error: 'رابط التسجيل غير صحيح أو المؤسسة غير موجودة.'}, 404);
      }

      const body = await readJsonBody(request);
      // Security: strictly forbid any client-supplied tenant identifier override
      const spoofKeys = ['tenant_id', 'tenantId', 'tenant', 'tenant_slug', 'tenantSlug'];
      const hasSpoofedField = spoofKeys.some((k) => body[k] !== undefined && body[k] !== null && body[k] !== '');
      const hasQueryTenant = url.searchParams.has('tenant') || url.searchParams.has('tenant_id');
      if (hasSpoofedField || hasQueryTenant) {
        await writeAuditLog(db, {
          tenantId: targetTenant.id,
          action: 'STUDENT_SELF_REGISTER_REJECTED',
          entityType: 'registration',
          entityId: targetTenant.slug,
          details: {reason: 'TENANT_SPOOF_ATTEMPT'},
          ipAddress: safeIp,
        });
        return json(
          {
            error: 'غير مسموح بتحديد أو تعديل هوية المؤسسة يدوياً.',
            code: 'TENANT_OVERRIDE_FORBIDDEN',
          },
          403
        );
      }

      // Server-derived tenant_id ONLY — never from client payload
      const pubTenantId = targetTenant.id;
      const subState = await evaluateTenantSubscription(db, pubTenantId, caps);
      if (targetTenant.status === 'suspended' || subState.is_blocked) {
        return json({error: 'عذراً، التسجيل غير متاح حالياً لهذه المؤسسة.'}, 403);
      }
      if ((await getSetting(db, 'registration_open', '1', pubTenantId, caps)) !== '1') {
        return json({error: 'التسجيل الذاتي مغلق حالياً من قبل إدارة هذه المؤسسة.'}, 403);
      }

      const fullName = cleanText(body.full_name, 140);
      const phone = normalizePhone(body.phone);
      const parentPhone = normalizePhone(body.parent_phone);
      const stage = cleanText(body.stage, 80);
      const grade = cleanText(body.grade, 80);
      const schoolName = cleanText(body.school_name, 140);
      const address = cleanText(body.address, 200);
      const consentAccepted = body.consent_accepted === true;
      const password = typeof body.password === 'string' ? body.password : '';

      if (fullName.length < 4) {
        return json({error: 'يرجى إدخال الاسم العربي الثلاثي أو الرباعي بشكل صحيح.'}, 400);
      }
      if (!isValidPhone(phone)) {
        return json({error: 'رقم هاتف الطالب غير صحيح. يرجى إدخال رقم موبايل صحيح.'}, 400);
      }
      if (!isValidPhone(parentPhone)) {
        return json({error: 'رقم هاتف ولي الأمر غير صحيح. يرجى إدخال رقم موبايل صحيح.'}, 400);
      }
      if (!stage || !grade) {
        return json({error: 'يرجى اختيار المرحلة الدراسية والصف الدراسي.'}, 400);
      }
      if (!consentAccepted) {
        return json({error: 'يجب الموافقة على إقرار صحة البيانات قبل تأكيد التسجيل.'}, 400);
      }
      if (password.length < 6 || password.length > 128) {
        return json({error: 'يرجى اختيار كلمة مرور لحساب الطالب (6 أحرف على الأقل).'}, 400);
      }

      let photoData = '';
      try {
        photoData = validatePhotoDataUrl(body.photo_data);
      } catch (e: unknown) {
        return json({error: e instanceof Error ? e.message : 'صورة غير صالحة.'}, 400);
      }

      // Duplicate prevention without leaking student codes or cross-tenant records
      const existingPhone = await db
        .prepare('SELECT id FROM students WHERE phone = ? LIMIT 1')
        .bind(phone)
        .first<{id: number}>();
      if (existingPhone) {
        return json({error: 'رقم الهاتف مسجل بالفعل في النظام. يرجى مراجعة إدارة المركز.'}, 409);
      }

      const existingSame = await db
        .prepare('SELECT id FROM students WHERE tenant_id = ? AND full_name = ? AND parent_phone = ? LIMIT 1')
        .bind(pubTenantId, fullName, parentPhone)
        .first<{id: number}>();
      if (existingSame) {
        return json({error: 'يوجد طلب تسجيل مطابق بالفعل لهذا الطالب ورقم ولي الأمر.'}, 409);
      }

      const studentCode = await nextD1Code(db, 'student');
      const qrToken = generateQrToken();
      const passHash = await hashPasswordWeb(password);

      const ins = await db
        .prepare(
          `INSERT INTO students (
            tenant_id, student_code, qr_token, full_name, phone, parent_phone,
            stage, grade, school_name, address, photo_data, status, consent_accepted
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1)`
        )
        .bind(pubTenantId, studentCode, qrToken, fullName, phone, parentPhone, stage, grade, schoolName, address, photoData)
        .run();
      const studentId = ins.meta.last_row_id;

      await db.batch([
        db
          .prepare(
            `INSERT INTO users (tenant_id, username, full_name, phone, password_hash, role, student_id, status)
             VALUES (?, ?, ?, ?, ?, 'student', ?, 'pending')`
          )
          .bind(pubTenantId, studentCode, fullName, phone, passHash, studentId),
        db
          .prepare(
            `INSERT INTO student_registration_requests (tenant_id, student_id, preferred_teacher_id, preferred_group_id, status)
             VALUES (?, ?, NULL, NULL, 'pending')`
          )
          .bind(pubTenantId, studentId),
        db
          .prepare(
            `INSERT INTO notifications (tenant_id, recipient_role, title, message, type, related_entity, related_id)
             VALUES (?, 'admin', 'طلب تسجيل طالب جديد', ?, 'registration', 'student', ?)`
          )
          .bind(pubTenantId, `قام الطالب ${fullName} بالتسجيل (${studentCode}) وبانتظار موافقة الإدارة.`, studentId),
      ]);

      await writeAuditLog(db, {
        tenantId: pubTenantId,
        action: 'STUDENT_SELF_REGISTERED',
        entityType: 'student',
        entityId: studentId,
        details: {studentCode, fullName, tenantSlug: targetTenant.slug},
        ipAddress: safeIp,
      });

      return json(
        {
          student_id: studentId,
          student_code: studentCode,
          status: 'pending',
          center_name: targetTenant.name,
          message:
            'تم استلام طلب التسجيل بنجاح وتوليد رقمك التعريفي الدائم. حسابك الآن قيد المراجعة وسيتم تفعيله فور موافقة إدارة المركز.',
        },
        201
      );
    }

    // =======================================================================
    // AUTHENTICATED ENDPOINTS GUARD (SERVER-DERIVED tenant_id)
    // =======================================================================
    const auth = await authenticate(request, db, caps);
    if (!auth) {
      return json({error: 'يرجى تسجيل الدخول أولاً.'}, 401);
    }
    const {user, tokenHash} = auth;
    const tenantId = user.tenant_id;

    if (path === '/auth/logout' && method === 'POST') {
      await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
      return json({success: true});
    }

    if (path === '/auth/me' && method === 'GET') {
      const [centerName, currencyLabel] = await Promise.all([
        getSetting(db, 'center_name', user.tenant_name || 'Scan & Pay', tenantId, caps),
        getSetting(db, 'currency_label', 'ج.م', tenantId, caps),
      ]);
      return json({user, centerName, currencyLabel});
    }

    // =======================================================================
    // TENANT SUBSCRIPTION STATUS & MANUAL RENEWAL (ALLOWED EVEN WHEN EXPIRED)
    // =======================================================================
    if (path === '/tenant/subscription' && method === 'GET') {
      const tenantFields = buildTenantSelectSql(caps, '');
      const [tenantRow, subscription, paymentsRes] = await Promise.all([
        caps.hasTenantsTable
          ? db.prepare(`SELECT ${tenantFields} FROM tenants WHERE id = ?`).bind(tenantId).first<Record<string, unknown>>()
          : Promise.resolve({
              id: tenantId,
              name: user.tenant_name,
              slug: user.tenant_slug,
              phone: '',
              email: '',
              address: '',
              status: user.tenant_status,
              created_at: '',
            }),
        evaluateTenantSubscription(db, tenantId, caps),
        caps.hasSubscriptionPaymentsTable
          ? db
              .prepare(
                `SELECT sp.*, u1.full_name as submitted_by_name, u2.full_name as reviewed_by_name
                 FROM subscription_payments sp
                 LEFT JOIN users u1 ON u1.id = sp.submitted_by
                 LEFT JOIN users u2 ON u2.id = sp.reviewed_by
                 WHERE sp.tenant_id = ?
                 ORDER BY sp.created_at DESC LIMIT 50`
              )
              .bind(tenantId)
              .all()
          : Promise.resolve({results: []}),
      ]);
      const normalizedTenant = tenantRow
        ? {
            ...tenantRow,
            id: normalizeTenantId(tenantRow.id, tenantId),
            slug: normalizeTenantId(tenantRow.slug, tenantId),
          }
        : {
            id: tenantId,
            name: user.tenant_name,
            slug: user.tenant_slug,
            phone: '',
            email: '',
            address: '',
            status: user.tenant_status,
            created_at: '',
          };
      return json({
        tenant: normalizedTenant,
        subscription,
        payments: paymentsRes.results,
      });
    }

    if (path === '/tenant/subscription/renew-request' && method === 'POST') {
      if (!hasRole(user, ['admin'])) {
        return json({error: 'إرسال طلبات تجديد الاشتراك متاح لمدير المؤسسة فقط.'}, 403);
      }
      if (!caps.hasSubscriptionPaymentsTable) {
        return json({error: 'جداول اشتراكات المنصة غير مفعلة بعد في قاعدة البيانات الحالية.'}, 503);
      }
      // Always scope strictly to authenticated session tenantId (never trust body.tenant_id)
      const existingPending = await db
        .prepare(
          `SELECT id, amount, period_months, payment_date, created_at
           FROM subscription_payments
           WHERE tenant_id = ? AND status = 'pending_review'
           ORDER BY id DESC
           LIMIT 1`
        )
        .bind(tenantId)
        .first<{id: number; amount: number; period_months: number; payment_date: string; created_at: string}>();
      if (existingPending) {
        return json(
          {
            error:
              'لديك طلب تجديد اشتراك قيد المراجعة بالفعل. يرجى انتظار مراجعة إدارة المنصة قبل إرسال طلب جديد.',
            existing_request_id: existingPending.id,
          },
          409
        );
      }

      const body = await readJsonBody(request);
      const subscription = await evaluateTenantSubscription(db, tenantId, caps);
      const periodMonths = Math.max(1, Math.min(24, Math.floor(Number(body.period_months) || 1)));
      const rawAmount = Number(body.amount);
      const amount =
        body.amount !== undefined && body.amount !== '' && Number.isFinite(rawAmount)
          ? Math.round(rawAmount * 100) / 100
          : subscription.monthly_price * periodMonths;
      const paymentMethod = cleanText(body.payment_method || 'vodafone_cash', 60) || 'vodafone_cash';
      const paymentDate = isValidIsoDate(body.payment_date) ? body.payment_date : getTodayIsoDate();
      const referenceNote = cleanText(body.reference_note, 300);

      if (!Number.isFinite(amount) || amount <= 0) {
        return json({error: 'يرجى إدخال مبلغ دفع صحيح أكبر من صفر.'}, 400);
      }

      let insertedId = 0;
      try {
        const ins = await db
          .prepare(
            `INSERT INTO subscription_payments (
              tenant_id, subscription_id, amount, currency, payment_method, payment_date,
              period_months, reference_note, status, submitted_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_review', ?)`
          )
          .bind(
            tenantId,
            subscription.id,
            amount,
            subscription.currency,
            paymentMethod,
            paymentDate,
            periodMonths,
            referenceNote,
            user.id
          )
          .run();
        insertedId = Number(ins.meta.last_row_id);
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          return json(
            {
              error:
                'لديك طلب تجديد اشتراك قيد المراجعة بالفعل. يرجى انتظار مراجعة إدارة المنصة قبل إرسال طلب جديد.',
            },
            409
          );
        }
        throw err;
      }

      if (caps.hasNotificationsTable) {
        await db
          .prepare(
            `INSERT INTO notifications (tenant_id, recipient_role, title, message, type, related_entity, related_id)
             VALUES (?, 'admin', 'طلب تجديد اشتراك مؤسسة', ?, 'subscription_renewal', 'subscription_payment', ?)`
          )
          .bind(
            caps.defaultTenantId,
            `قدّمت مؤسسة "${user.tenant_name}" (${tenantId}) طلب تجديد لمدة ${periodMonths} شهر بمبلغ ${amount} ${subscription.currency}.`,
            insertedId
          )
          .run();
      }

      if (caps.hasAuditLogsTable) {
        await writeAuditLog(db, {
          tenantId,
          userId: user.id,
          action: 'TENANT_RENEWAL_REQUESTED',
          entityType: 'subscription_payment',
          entityId: insertedId,
          details: {amount, periodMonths, paymentMethod, paymentDate, referenceNote},
          ipAddress: ip,
        });
      }

      return json(
        {
          id: insertedId,
          tenant_id: tenantId,
          status: 'pending_review',
          amount,
          currency: subscription.currency,
          period_months: periodMonths,
          payment_method: paymentMethod,
          payment_date: paymentDate,
          message:
            'تم إرسال طلب تجديد الاشتراك بنجاح. سيتم تفعيل المؤسسة فور مراجعة وتأكيد الدفع من إدارة المنصة.',
        },
        201
      );
    }

    // =======================================================================
    // SUPER ADMIN PLATFORM MANAGEMENT (/api/super-admin/*)
    // Strictly guarded by server-side Super Admin verification (never bypassed)
    // =======================================================================
    let m: RegExpMatchArray | null;
    if (path.startsWith('/super-admin')) {
      if (!user.is_super_admin) {
        return json({error: 'غير مصرح. هذه اللوحة مخصصة لصاحب المنصة (Super Admin) فقط.'}, 403);
      }

      if (path === '/super-admin/overview' && method === 'GET') {
        const tenantFields = buildTenantSelectSql(caps, '');
        const pendingTenantSlugExpr = caps.hasTenantSlug ? 'COALESCE(t.slug, sp.tenant_id)' : 'sp.tenant_id';
        const [tenantsRes, usersCount, studentsCount, revRow, pendingPaysRes, defaultPrice, trialDays, warningDays, currency, instructions] =
          await Promise.all([
            caps.hasTenantsTable
              ? db.prepare(`SELECT ${tenantFields} FROM tenants ORDER BY rowid ASC`).all<{
                  id: string | number;
                  name: string;
                  slug: string | number;
                  phone: string;
                  email: string;
                  status: 'active' | 'suspended';
                  subscription_plan?: string;
                  created_at: string;
                }>()
              : Promise.resolve({
                  results: [
                    {
                      id: caps.defaultTenantId,
                      name: user.tenant_name,
                      slug: caps.defaultTenantId,
                      phone: '',
                      email: '',
                      status: 'active' as const,
                      subscription_plan: 'standard',
                      created_at: '',
                    },
                  ],
                }),
            db.prepare('SELECT COUNT(*) as c FROM users').first<{c: number}>(),
            db.prepare(`SELECT COUNT(*) as c FROM students WHERE status != 'archived'`).first<{c: number}>(),
            caps.hasSubscriptionPaymentsTable
              ? db
                  .prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM subscription_payments WHERE status = 'approved'`)
                  .first<{total: number}>()
              : Promise.resolve({total: 0}),
            caps.hasSubscriptionPaymentsTable
              ? db
                  .prepare(
                    `SELECT sp.*, COALESCE(t.name, sp.tenant_id) as tenant_name, ${pendingTenantSlugExpr} as tenant_slug, u.full_name as submitted_by_name
                     FROM subscription_payments sp
                     LEFT JOIN tenants t ON t.id = sp.tenant_id
                     LEFT JOIN users u ON u.id = sp.submitted_by
                     WHERE sp.status = 'pending_review'
                     ORDER BY sp.created_at DESC LIMIT 50`
                  )
                  .all()
              : Promise.resolve({results: []}),
            getPlatformSetting(db, 'default_monthly_price', '300', caps),
            getPlatformSetting(db, 'trial_days', '7', caps),
            getPlatformSetting(db, 'expiry_warning_days', '3', caps),
            getPlatformSetting(db, 'currency', 'EGP', caps),
            getPlatformSetting(db, 'renewal_instructions', '', caps),
          ]);

        let activeTenants = 0;
        let trialTenants = 0;
        let expiredTenants = 0;
        let suspendedTenants = 0;
        const expiringSoonTenants: Array<Record<string, unknown>> = [];

        for (const t of tenantsRes.results) {
          const tid = normalizeTenantId(t.id, caps.defaultTenantId);
          const sub = await evaluateTenantSubscription(db, tid, caps);
          if (sub.effective_status === 'active') activeTenants++;
          else if (sub.effective_status === 'trial') trialTenants++;
          else if (sub.effective_status === 'suspended') suspendedTenants++;
          else expiredTenants++;

          if (sub.is_expiring_soon || sub.is_blocked) {
            expiringSoonTenants.push({
              id: tid,
              name: t.name,
              slug: normalizeTenantId(t.slug, tid),
              phone: t.phone || '',
              effective_status: sub.effective_status,
              days_remaining: sub.days_remaining,
              current_period_end: sub.status === 'trial' && sub.trial_ends_at ? sub.trial_ends_at : sub.current_period_end,
            });
          }
        }

        const normalizedPendingPayments = pendingPaysRes.results.map((p: Record<string, unknown>) => ({
          ...p,
          tenant_id: normalizeTenantId(p.tenant_id, caps.defaultTenantId),
        }));

        return json({
          kpis: {
            totalTenants: tenantsRes.results.length,
            activeTenants,
            trialTenants,
            expiredTenants,
            suspendedTenants,
            totalUsers: usersCount?.c || 0,
            totalStudents: studentsCount?.c || 0,
            totalRevenue: revRow?.total || 0,
            pendingPaymentsCount: normalizedPendingPayments.length,
          },
          pricing: {
            default_monthly_price: parsePositiveNumber(defaultPrice, 300),
            trial_days: Math.max(1, Math.floor(Number(trialDays) || 7)),
            expiry_warning_days: Math.max(1, Math.floor(Number(warningDays) || 3)),
            currency: currency || 'EGP',
            renewal_instructions: instructions,
          },
          expiringSoonTenants,
          pendingPayments: normalizedPendingPayments,
        });
      }

      if (path === '/super-admin/pricing' && method === 'PUT') {
        if (!caps.hasPlatformSettingsTable) {
          return json({error: 'جدول إعدادات المنصة غير متوفر في قاعدة البيانات الحالية.'}, 503);
        }
        const body = await readJsonBody(request);
        if (body.default_monthly_price !== undefined) {
          const rawPrice =
            typeof body.default_monthly_price === 'string' && body.default_monthly_price.trim() === ''
              ? NaN
              : Number(body.default_monthly_price);
          if (!Number.isFinite(rawPrice) || rawPrice <= 0) {
            return json({error: 'سعر الاشتراك الشهري يجب أن يكون رقماً أكبر من صفر.'}, 400);
          }
          const price = Math.round(rawPrice * 100) / 100;
          await setPlatformSetting(db, 'default_monthly_price', String(price), caps);
        }
        if (body.trial_days !== undefined) {
          const days = Math.max(1, Math.min(90, Math.floor(Number(body.trial_days) || 7)));
          await setPlatformSetting(db, 'trial_days', String(days), caps);
        }
        if (body.expiry_warning_days !== undefined) {
          const wDays = Math.max(1, Math.min(30, Math.floor(Number(body.expiry_warning_days) || 3)));
          await setPlatformSetting(db, 'expiry_warning_days', String(wDays), caps);
        }
        if (body.renewal_instructions !== undefined) {
          await setPlatformSetting(db, 'renewal_instructions', cleanText(body.renewal_instructions, 500), caps);
        }
        await writeAuditLog(db, {
          tenantId: caps.defaultTenantId,
          userId: user.id,
          action: 'SUPER_ADMIN_UPDATE_PRICING',
          entityType: 'platform_settings',
          details: body,
          ipAddress: ip,
        });
        return json({success: true, message: 'تم تحديث إعدادات التسعير والاشتراكات للمنصة بنجاح.'});
      }

      if (path === '/super-admin/tenants' && method === 'GET') {
        if (!caps.hasTenantsTable) {
          return json({tenants: []});
        }
        const tenantFields = buildTenantSelectSql(caps, 't');
        const rows = await db
          .prepare(
            `SELECT ${tenantFields},
                    (SELECT COUNT(*) FROM users u WHERE u.tenant_id = t.id) as user_count,
                    (SELECT COUNT(*) FROM students s WHERE s.tenant_id = t.id AND s.status != 'archived') as student_count,
                    (SELECT COUNT(*) FROM teachers tc WHERE tc.tenant_id = t.id AND tc.status = 'active') as teacher_count,
                    (SELECT COUNT(*) FROM groups g WHERE g.tenant_id = t.id AND g.status != 'archived') as group_count,
                    (SELECT u.full_name FROM users u WHERE u.tenant_id = t.id AND u.role = 'admin' ORDER BY u.id ASC LIMIT 1) as admin_name,
                    (SELECT u.username FROM users u WHERE u.tenant_id = t.id AND u.role = 'admin' ORDER BY u.id ASC LIMIT 1) as admin_username
             FROM tenants t
             ORDER BY t.rowid DESC`
          )
          .all<Record<string, unknown>>();

        const enriched = await Promise.all(
          rows.results.map(async (t) => {
            const tid = normalizeTenantId(t.id, caps.defaultTenantId);
            return {
              ...t,
              id: tid,
              slug: normalizeTenantId(t.slug, tid),
              subscription: await evaluateTenantSubscription(db, tid, caps),
            };
          })
        );
        return json({tenants: enriched});
      }

      if (path === '/super-admin/tenants' && method === 'POST') {
        if (!caps.hasTenantsTable) {
          return json({error: 'جدول المؤسسات (tenants) غير متوفر في قاعدة البيانات الحالية.'}, 503);
        }
        const body = await readJsonBody(request);
        const name = cleanText(body.name, 140);
        const slugInput = cleanSlug(body.slug || name);
        const slug = slugInput || `org-${randomHex(3)}`;
        const phone = normalizePhone(body.phone || '');
        const email = cleanText(body.email || '', 140);
        const address = cleanText(body.address || '', 240);

        const adminFullName = cleanText(body.admin_full_name, 120);
        const adminUsername = cleanText(body.admin_username, 80).toLowerCase();
        const adminPhone = normalizePhone(body.admin_phone || phone);
        const adminPassword = typeof body.admin_password === 'string' ? body.admin_password : '';

        const planMode = body.plan_mode === 'active' ? 'active' : 'trial';
        const periodMonths = Math.max(1, Math.min(36, Math.floor(Number(body.period_months) || 1)));

        if (name.length < 2) return json({error: 'يرجى إدخال اسم المؤسسة (حرفان على الأقل).'}, 400);
        if (!/^[a-z0-9_-]{2,60}$/.test(slug)) {
          return json({error: 'معرّف الرابط (Slug) يجب أن يحتوي على أحرف إنجليزية صغيرة وأرقام وشرطة فقط.'}, 400);
        }
        if (adminFullName.length < 3) return json({error: 'يرجى إدخال اسم مدير المؤسسة (3 أحرف على الأقل).'}, 400);
        if (!/^[a-z0-9._@-]{3,80}$/.test(adminUsername)) {
          return json({error: 'اسم مستخدم المدير غير صالح (3 أحرف إنجليزية أو أرقام على الأقل).'}, 400);
        }
        if (adminPassword.length < 6) {
          return json({error: 'كلمة مرور مدير المؤسسة يجب أن لا تقل عن 6 أحرف.'}, 400);
        }

        const [dupSlug, dupUser, defaultPriceStr, trialDaysStr, currency] = await Promise.all([
          caps.hasTenantSlug
            ? db.prepare('SELECT id FROM tenants WHERE slug = ? OR id = ?').bind(slug, slug).first()
            : db.prepare('SELECT id FROM tenants WHERE id = ?').bind(slug).first(),
          db.prepare('SELECT id FROM users WHERE LOWER(username) = ?').bind(adminUsername).first(),
          getPlatformSetting(db, 'default_monthly_price', '300', caps),
          getPlatformSetting(db, 'trial_days', '7', caps),
          getPlatformSetting(db, 'currency', 'EGP', caps),
        ]);
        if (dupSlug) return json({error: 'معرّف المؤسسة مستخدم بالفعل، يرجى اختيار معرّف آخر.'}, 409);
        if (dupUser) return json({error: 'اسم مستخدم المدير مستخدم بالفعل في المنصة.'}, 409);

        const monthlyPrice =
          body.monthly_price !== undefined && body.monthly_price !== ''
            ? parsePositiveNumber(body.monthly_price, parsePositiveNumber(defaultPriceStr, 300))
            : parsePositiveNumber(defaultPriceStr, 300);
        const trialDays = Math.max(1, Math.floor(Number(body.trial_days || trialDaysStr) || 7));

        const insertCols: string[] = [];
        const insertVals: unknown[] = [];
        let newTenantId = slug;

        if (caps.tenantsIdIsText) {
          insertCols.push('id');
          insertVals.push(newTenantId);
        }
        insertCols.push('name');
        insertVals.push(name);
        if (caps.hasTenantSlug) {
          insertCols.push('slug');
          insertVals.push(slug);
        }
        if (caps.hasTenantPhone) {
          insertCols.push('phone');
          insertVals.push(phone);
        }
        if (caps.hasTenantEmail) {
          insertCols.push('email');
          insertVals.push(email);
        }
        if (caps.hasTenantAddress) {
          insertCols.push('address');
          insertVals.push(address);
        }
        if (caps.hasTenantStatus) {
          insertCols.push('status');
          insertVals.push('active');
        }
        if (caps.hasTenantSubscriptionPlan) {
          insertCols.push('subscription_plan');
          insertVals.push(planMode === 'active' ? 'monthly' : 'trial_7d');
        }

        const placeholders = insertCols.map(() => '?').join(', ');
        const passHash = await hashPasswordWeb(adminPassword);
        const now = new Date();
        const periodStart = toSqliteUtc(now);
        const endDate =
          planMode === 'active' ? addMonthsToDate(now, periodMonths) : addDaysToDate(now, trialDays);
        const periodEnd = toSqliteUtc(endDate);
        const trialEndsAt = planMode === 'trial' ? periodEnd : null;

        let newAdminId = 0;

        if (caps.tenantsIdIsText) {
          // Single atomic db.batch: tenant + admin user + subscription + default settings + audit log
          const createBatch: D1PreparedStatement[] = [
            db.prepare(`INSERT INTO tenants (${insertCols.join(', ')}) VALUES (${placeholders})`).bind(...insertVals),
          ];
          const userStmtIdx = createBatch.length;
          createBatch.push(
            db
              .prepare(
                `INSERT INTO users (tenant_id, username, full_name, phone, password_hash, role, status)
                 VALUES (?, ?, ?, ?, ?, 'admin', 'active')`
              )
              .bind(newTenantId, adminUsername, adminFullName, adminPhone, passHash)
          );
          if (caps.hasSubscriptionsTable) {
            createBatch.push(
              db
                .prepare(
                  `INSERT INTO subscriptions (
                    tenant_id, plan_name, status, monthly_price, currency,
                    trial_ends_at, current_period_start, current_period_end, notes
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
                )
                .bind(
                  newTenantId,
                  planMode === 'active' ? 'monthly' : 'trial_7d',
                  planMode,
                  monthlyPrice,
                  currency || 'EGP',
                  trialEndsAt,
                  periodStart,
                  periodEnd,
                  planMode === 'active' ? 'تم الإنشاء باشتراك مفعل' : `فترة تجريبية مجانية (${trialDays} أيام)`
                )
            );
          }
          createBatch.push(
            ...buildSeedTenantDefaultSettingsStmts(db, newTenantId, name, phone, address, currency || 'EGP', caps)
          );
          if (caps.hasAuditLogsTable) {
            createBatch.push(
              db
                .prepare(
                  `INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, details_json, ip_address)
                   VALUES (?, ?, 'SUPER_ADMIN_CREATE_TENANT', 'tenant', ?, ?, ?)`
                )
                .bind(
                  caps.defaultTenantId,
                  user.id,
                  newTenantId,
                  JSON.stringify({name, slug, adminUsername, planMode, monthlyPrice}),
                  ip
                )
            );
          }
          const createRes = (await db.batch(createBatch)) as Array<{meta?: {last_row_id?: number}}>;
          newAdminId = Number(createRes[userStmtIdx]?.meta?.last_row_id || 0);
        } else {
          const tIns = await db
            .prepare(`INSERT INTO tenants (${insertCols.join(', ')}) VALUES (${placeholders})`)
            .bind(...insertVals)
            .run();
          newTenantId = String(tIns.meta.last_row_id);

          const postTenantBatch: D1PreparedStatement[] = [
            db
              .prepare(
                `INSERT INTO users (tenant_id, username, full_name, phone, password_hash, role, status)
                 VALUES (?, ?, ?, ?, ?, 'admin', 'active')`
              )
              .bind(newTenantId, adminUsername, adminFullName, adminPhone, passHash),
          ];
          if (caps.hasSubscriptionsTable) {
            postTenantBatch.push(
              db
                .prepare(
                  `INSERT INTO subscriptions (
                    tenant_id, plan_name, status, monthly_price, currency,
                    trial_ends_at, current_period_start, current_period_end, notes
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
                )
                .bind(
                  newTenantId,
                  planMode === 'active' ? 'monthly' : 'trial_7d',
                  planMode,
                  monthlyPrice,
                  currency || 'EGP',
                  trialEndsAt,
                  periodStart,
                  periodEnd,
                  planMode === 'active' ? 'تم الإنشاء باشتراك مفعل' : `فترة تجريبية مجانية (${trialDays} أيام)`
                )
            );
          }
          postTenantBatch.push(
            ...buildSeedTenantDefaultSettingsStmts(db, newTenantId, name, phone, address, currency || 'EGP', caps)
          );
          if (caps.hasAuditLogsTable) {
            postTenantBatch.push(
              db
                .prepare(
                  `INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, details_json, ip_address)
                   VALUES (?, ?, 'SUPER_ADMIN_CREATE_TENANT', 'tenant', ?, ?, ?)`
                )
                .bind(
                  caps.defaultTenantId,
                  user.id,
                  newTenantId,
                  JSON.stringify({name, slug, adminUsername, planMode, monthlyPrice}),
                  ip
                )
            );
          }
          const postRes = (await db.batch(postTenantBatch)) as Array<{meta?: {last_row_id?: number}}>;
          newAdminId = Number(postRes[0]?.meta?.last_row_id || 0);
        }

        const subscription = await evaluateTenantSubscription(db, newTenantId, caps);
        return json(
          {
            tenant: {id: newTenantId, name, slug: caps.hasTenantSlug ? slug : newTenantId, phone, email, address, status: 'active'},
            admin: {id: newAdminId, username: adminUsername, full_name: adminFullName},
            subscription,
            message: `تم إنشاء مؤسسة "${name}" وحساب المدير بنجاح.`,
          },
          201
        );
      }

      if ((m = path.match(/^\/super-admin\/tenants\/([^/]+)$/)) && method === 'GET') {
        const targetTenantId = decodeURIComponent(m[1]).trim();
        if (!caps.hasTenantsTable) return json({error: 'المؤسسة غير موجودة.'}, 404);
        const tenantFields = buildTenantSelectSql(caps, '');
        const tenantRow = await db
          .prepare(`SELECT ${tenantFields} FROM tenants WHERE id = ?`)
          .bind(targetTenantId)
          .first<Record<string, unknown>>();
        if (!tenantRow) return json({error: 'المؤسسة غير موجودة.'}, 404);

        const usersQuery = caps.hasPlatformAdminsTable
          ? `SELECT u.id, u.username, u.full_name, u.phone, u.role, u.status, u.created_at,
                    CASE WHEN pa.id IS NOT NULL AND pa.is_active = 1 THEN 1 ELSE 0 END as is_super_admin
             FROM users u
             LEFT JOIN platform_admins pa ON pa.user_id = u.id AND pa.is_active = 1
             WHERE u.tenant_id = ? AND u.role != 'student'
             ORDER BY CASE WHEN u.role = 'admin' THEN 0 ELSE 1 END, u.id ASC`
          : `SELECT u.id, u.username, u.full_name, u.phone, u.role, u.status, u.created_at,
                    CASE WHEN u.tenant_id = ? AND u.role = 'admin' AND u.id = 1 THEN 1 ELSE 0 END as is_super_admin
             FROM users u
             WHERE u.tenant_id = ? AND u.role != 'student'
             ORDER BY CASE WHEN u.role = 'admin' THEN 0 ELSE 1 END, u.id ASC`;

        const [subscription, usersRes, countsRow, paymentsRes] = await Promise.all([
          evaluateTenantSubscription(db, targetTenantId, caps),
          caps.hasPlatformAdminsTable
            ? db.prepare(usersQuery).bind(targetTenantId).all()
            : db.prepare(usersQuery).bind(caps.defaultTenantId, targetTenantId).all(),
          db
            .prepare(
              `SELECT
                (SELECT COUNT(*) FROM students WHERE tenant_id = ? AND status != 'archived') as students,
                (SELECT COUNT(*) FROM teachers WHERE tenant_id = ? AND status = 'active') as teachers,
                (SELECT COUNT(*) FROM groups WHERE tenant_id = ? AND status != 'archived') as groups,
                (SELECT COUNT(*) FROM payments WHERE tenant_id = ? AND is_reversed = 0) as payments`
            )
            .bind(targetTenantId, targetTenantId, targetTenantId, targetTenantId)
            .first(),
          caps.hasSubscriptionPaymentsTable
            ? db
                .prepare(
                  `SELECT sp.*, u1.full_name as submitted_by_name, u2.full_name as reviewed_by_name
                   FROM subscription_payments sp
                   LEFT JOIN users u1 ON u1.id = sp.submitted_by
                   LEFT JOIN users u2 ON u2.id = sp.reviewed_by
                   WHERE sp.tenant_id = ?
                   ORDER BY sp.created_at DESC LIMIT 50`
                )
                .bind(targetTenantId)
                .all()
            : Promise.resolve({results: []}),
        ]);

        return json({
          tenant: {
            ...tenantRow,
            id: normalizeTenantId(tenantRow.id, targetTenantId),
            slug: normalizeTenantId(tenantRow.slug, targetTenantId),
          },
          subscription,
          users: usersRes.results,
          counts: countsRow,
          payments: paymentsRes.results,
        });
      }

      if ((m = path.match(/^\/super-admin\/tenants\/([^/]+)$/)) && method === 'PUT') {
        const targetTenantId = decodeURIComponent(m[1]).trim();
        if (!caps.hasTenantsTable) return json({error: 'المؤسسة غير موجودة.'}, 404);
        const tenantFields = buildTenantSelectSql(caps, '');
        const existing = await db
          .prepare(`SELECT ${tenantFields} FROM tenants WHERE id = ?`)
          .bind(targetTenantId)
          .first<{id: string | number; name: string; slug: string | number; phone: string; email: string; address: string; status: string}>();
        if (!existing) return json({error: 'المؤسسة غير موجودة.'}, 404);

        const body = await readJsonBody(request);
        const name = cleanText(body.name ?? existing.name, 140);
        const existingSlug = normalizeTenantId(existing.slug, targetTenantId);
        const slug = body.slug !== undefined ? cleanSlug(body.slug) : existingSlug;
        const phone = body.phone !== undefined ? normalizePhone(body.phone) : existing.phone || '';
        const email = body.email !== undefined ? cleanText(body.email, 140) : existing.email || '';
        const address = body.address !== undefined ? cleanText(body.address, 240) : existing.address || '';
        const status = body.status === 'suspended' ? 'suspended' : body.status === 'active' ? 'active' : existing.status || 'active';
        const requestedPlan =
          body.subscription_plan !== undefined || body.plan_name !== undefined
            ? cleanPlanName(body.subscription_plan ?? body.plan_name, 'monthly')
            : null;

        if (name.length < 2) return json({error: 'اسم المؤسسة غير صالح.'}, 400);
        if (caps.hasTenantSlug && (!slug || !/^[a-z0-9_-]{2,60}$/.test(slug))) {
          return json({error: 'معرّف الرابط (Slug) غير صالح.'}, 400);
        }
        if (targetTenantId === user.tenant_id && status === 'suspended') {
          return json({error: 'لا يمكنك إيقاف مؤسسة المالك الأساسية الحالية.'}, 400);
        }
        if (caps.hasTenantSlug && slug !== existingSlug) {
          const dup = await db
            .prepare('SELECT id FROM tenants WHERE slug = ? AND id != ?')
            .bind(slug, targetTenantId)
            .first();
          if (dup) return json({error: 'معرّف الرابط مستخدم لمؤسسة أخرى.'}, 409);
        }

        const setClauses: string[] = ['name = ?'];
        const setParams: unknown[] = [name];
        if (caps.hasTenantSlug) {
          setClauses.push('slug = ?');
          setParams.push(slug);
        }
        if (caps.hasTenantPhone) {
          setClauses.push('phone = ?');
          setParams.push(phone);
        }
        if (caps.hasTenantEmail) {
          setClauses.push('email = ?');
          setParams.push(email);
        }
        if (caps.hasTenantAddress) {
          setClauses.push('address = ?');
          setParams.push(address);
        }
        if (caps.hasTenantStatus) {
          setClauses.push('status = ?');
          setParams.push(status);
        }
        if (caps.hasTenantSubscriptionPlan && requestedPlan) {
          setClauses.push('subscription_plan = ?');
          setParams.push(requestedPlan);
        }
        if (caps.hasTenantUpdatedAt) {
          setClauses.push(`updated_at = datetime('now')`);
        }
        setParams.push(targetTenantId);

        const updateTenantBatch: D1PreparedStatement[] = [
          db.prepare(`UPDATE tenants SET ${setClauses.join(', ')} WHERE id = ?`).bind(...setParams),
        ];

        if (body.name !== undefined && caps.hasTenantSettingsTable) {
          updateTenantBatch.push(
            db
              .prepare(
                `INSERT INTO tenant_settings (tenant_id, key, value, updated_at)
                 VALUES (?, 'center_name', ?, datetime('now'))
                 ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
              )
              .bind(targetTenantId, name)
          );
        }

        if (caps.hasSubscriptionsTable) {
          const subUpdates: string[] = [];
          const subParams: unknown[] = [];
          if (body.monthly_price !== undefined && body.monthly_price !== '') {
            const rawPrice = Number(body.monthly_price);
            if (!Number.isFinite(rawPrice) || rawPrice <= 0) {
              return json({error: 'سعر الاشتراك الشهري يجب أن يكون رقماً أكبر من صفر.'}, 400);
            }
            subUpdates.push('monthly_price = ?');
            subParams.push(Math.round(rawPrice * 100) / 100);
          }
          if (requestedPlan) {
            subUpdates.push('plan_name = ?');
            subParams.push(requestedPlan);
          }
          if (body.status === 'suspended') {
            subUpdates.push(`status = 'suspended'`);
          } else if (body.status === 'active') {
            // Re-sync suspended subscription when reactivating tenant: restore to active if period still valid, else expired
            subUpdates.push(
              `status = CASE WHEN status = 'suspended' THEN CASE WHEN datetime(current_period_end) > datetime('now') THEN 'active' ELSE 'expired' END ELSE status END`
            );
          }
          if (subUpdates.length > 0) {
            if (caps.hasSubUpdatedAt) subUpdates.push(`updated_at = datetime('now')`);
            subParams.push(targetTenantId);
            updateTenantBatch.push(
              db
                .prepare(
                  `UPDATE subscriptions SET ${subUpdates.join(', ')}
                   WHERE id = (SELECT id FROM subscriptions WHERE tenant_id = ? ORDER BY id DESC LIMIT 1)`
                )
                .bind(...subParams)
            );
          }
        }

        if (caps.hasAuditLogsTable) {
          updateTenantBatch.push(
            db
              .prepare(
                `INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, details_json, ip_address)
                 VALUES (?, ?, 'SUPER_ADMIN_UPDATE_TENANT', 'tenant', ?, ?, ?)`
              )
              .bind(
                caps.defaultTenantId,
                user.id,
                targetTenantId,
                JSON.stringify({name, slug: caps.hasTenantSlug ? slug : targetTenantId, status, subscription_plan: requestedPlan}),
                ip
              )
          );
        }

        await db.batch(updateTenantBatch);

        if (body.name !== undefined && (!caps.hasTenantSettingsTable || targetTenantId === caps.defaultTenantId)) {
          await setSetting(db, 'center_name', name, targetTenantId, caps);
        }

        return json({success: true, message: 'تم تحديث بيانات المؤسسة بنجاح.'});
      }

      if ((m = path.match(/^\/super-admin\/tenants\/([^/]+)\/admins$/)) && method === 'POST') {
        const targetTenantId = decodeURIComponent(m[1]).trim();
        if (!caps.hasTenantsTable) return json({error: 'المؤسسة غير موجودة.'}, 404);
        const tenantRow = await db.prepare('SELECT id FROM tenants WHERE id = ?').bind(targetTenantId).first();
        if (!tenantRow) return json({error: 'المؤسسة غير موجودة.'}, 404);

        const body = await readJsonBody(request);
        const fullName = cleanText(body.full_name, 120);
        const username = cleanText(body.username, 80).toLowerCase();
        const phone = normalizePhone(body.phone || '');
        const password = typeof body.password === 'string' ? body.password : '';

        if (fullName.length < 3 || !/^[a-z0-9._@-]{3,80}$/.test(username) || password.length < 6) {
          return json({error: 'يرجى إدخال الاسم الكامل واسم مستخدم إنجليزي وكلمة مرور (6 أحرف على الأقل).'}, 400);
        }
        if (await db.prepare('SELECT id FROM users WHERE LOWER(username) = ?').bind(username).first()) {
          return json({error: 'اسم المستخدم مستخدم بالفعل.'}, 409);
        }
        const passHash = await hashPasswordWeb(password);
        const ins = await db
          .prepare(
            `INSERT INTO users (tenant_id, username, full_name, phone, password_hash, role, status)
             VALUES (?, ?, ?, ?, ?, 'admin', 'active')`
          )
          .bind(targetTenantId, username, fullName, phone, passHash)
          .run();

        await writeAuditLog(db, {
          tenantId: targetTenantId,
          userId: user.id,
          action: 'SUPER_ADMIN_CREATE_TENANT_ADMIN',
          entityType: 'user',
          entityId: ins.meta.last_row_id,
          details: {targetTenantId, username},
          ipAddress: ip,
        });

        return json({id: ins.meta.last_row_id, message: 'تم إنشاء حساب مدير المؤسسة بنجاح.'}, 201);
      }

      if ((m = path.match(/^\/super-admin\/tenants\/([^/]+)\/users\/(\d+)\/reset-password$/)) && method === 'POST') {
        const targetTenantId = decodeURIComponent(m[1]).trim();
        const targetUserId = Number(m[2]);
        const body = await readJsonBody(request);
        const newPassword = typeof body.new_password === 'string' ? body.new_password.trim() : '';
        if (newPassword.length < 6) return json({error: 'كلمة المرور يجب أن لا تقل عن 6 أحرف.'}, 400);

        const targetUser = await db
          .prepare('SELECT id, username, full_name FROM users WHERE id = ? AND tenant_id = ?')
          .bind(targetUserId, targetTenantId)
          .first<{id: number; username: string; full_name: string}>();
        if (!targetUser) return json({error: 'المستخدم غير موجود ضمن هذه المؤسسة.'}, 404);

        const passHash = await hashPasswordWeb(newPassword);
        await db.batch([
          db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).bind(passHash, targetUserId),
          db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetUserId),
        ]);
        await writeAuditLog(db, {
          tenantId: targetTenantId,
          userId: user.id,
          action: 'SUPER_ADMIN_RESET_PASSWORD',
          entityType: 'user',
          entityId: targetUserId,
          details: {targetTenantId, username: targetUser.username},
          ipAddress: ip,
        });
        return json({success: true, message: `تم إعادة تعيين كلمة مرور ${targetUser.full_name} وإنهاء جلساته.`});
      }

      if ((m = path.match(/^\/super-admin\/tenants\/([^/]+)\/users\/(\d+)\/status$/)) && method === 'PUT') {
        const targetTenantId = decodeURIComponent(m[1]).trim();
        const targetUserId = Number(m[2]);
        if (targetUserId === user.id) return json({error: 'لا يمكنك تعطيل حسابك الحالي.'}, 400);
        const body = await readJsonBody(request);
        const status = body.status === 'inactive' ? 'inactive' : 'active';
        const targetUser = await db
          .prepare('SELECT id, username FROM users WHERE id = ? AND tenant_id = ?')
          .bind(targetUserId, targetTenantId)
          .first<{id: number; username: string}>();
        if (!targetUser) return json({error: 'المستخدم غير موجود ضمن هذه المؤسسة.'}, 404);

        const stmts: D1PreparedStatement[] = [
          db.prepare(`UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ?`).bind(status, targetUserId),
        ];
        if (status === 'inactive') {
          stmts.push(db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetUserId));
        }
        await db.batch(stmts);
        await writeAuditLog(db, {
          tenantId: targetTenantId,
          userId: user.id,
          action: 'SUPER_ADMIN_TOGGLE_USER',
          entityType: 'user',
          entityId: targetUserId,
          details: {status},
          ipAddress: ip,
        });
        return json({success: true, message: status === 'active' ? 'تم تفعيل الحساب.' : 'تم تعطيل الحساب وإنهاء جلساته.'});
      }

      if ((m = path.match(/^\/super-admin\/tenants\/([^/]+)\/subscription\/extend$/)) && method === 'POST') {
        if (!caps.hasSubscriptionsTable) {
          return json({error: 'جدول الاشتراكات غير متوفر في قاعدة البيانات الحالية.'}, 503);
        }
        const targetTenantId = decodeURIComponent(m[1]).trim();
        const tenantRow = await db
          .prepare('SELECT id, name FROM tenants WHERE id = ?')
          .bind(targetTenantId)
          .first<{id: string | number; name: string}>();
        if (!tenantRow) return json({error: 'المؤسسة غير موجودة.'}, 404);

        const body = await readJsonBody(request);
        const currentSub = await db
          .prepare('SELECT * FROM subscriptions WHERE tenant_id = ? ORDER BY id DESC LIMIT 1')
          .bind(targetTenantId)
          .first<{
            id: number;
            plan_name: string;
            status: string;
            monthly_price: number;
            currency: string;
            trial_ends_at?: string | null;
            current_period_end: string;
          }>();

        const defaultPrice = parsePositiveNumber(await getPlatformSetting(db, 'default_monthly_price', '300', caps), 300);
        const currency = (await getPlatformSetting(db, 'currency', 'EGP', caps)) || 'EGP';
        const monthlyPrice =
          body.monthly_price !== undefined && body.monthly_price !== ''
            ? parsePositiveNumber(body.monthly_price, currentSub?.monthly_price ?? defaultPrice)
            : (currentSub?.monthly_price ?? defaultPrice);

        const explicitStatus = ['trial', 'active', 'expired', 'suspended'].includes(String(body.status))
          ? (String(body.status) as 'trial' | 'active' | 'expired' | 'suspended')
          : 'active';

        if (targetTenantId === user.tenant_id && explicitStatus === 'suspended') {
          return json({error: 'لا يمكنك إيقاف مؤسسة المالك الأساسية الحالية.'}, 400);
        }

        // Strict separation: forbid monthly extensions on trial subscriptions
        const hasExtendMonthsParam =
          body.extend_months !== undefined &&
          body.extend_months !== null &&
          String(body.extend_months).trim() !== '';
        if (explicitStatus === 'trial' && hasExtendMonthsParam) {
          return json(
            {
              error:
                'لا يُسمح باستخدام التمديد الشهري مع الفترة التجريبية. مدة التجربة الافتراضية 7 أيام فقط، وللتمديد الشهري يرجى اختيار حالة «نشط (Active)».',
              code: 'TRIAL_MONTHLY_EXTENSION_FORBIDDEN',
            },
            400
          );
        }

        const planName =
          explicitStatus === 'trial'
            ? 'trial_7d'
            : cleanPlanName(body.plan_name ?? body.subscription_plan, currentSub?.plan_name || 'monthly');

        const now = new Date();
        const existingEndMs = parseSqliteDateMs(currentSub?.current_period_end);
        const existingTrialEndMs = parseSqliteDateMs(currentSub?.trial_ends_at ?? currentSub?.current_period_end);

        let newEndDate: Date;
        let resetPeriodStart = false;

        if (explicitStatus === 'trial') {
          // Dedicated Trial Logic — strictly decoupled from monthly paid renewals (default 7 days)
          if (typeof body.current_period_end === 'string' && body.current_period_end.trim()) {
            const parsed = parseSqliteDateMs(body.current_period_end.trim());
            if (!parsed) return json({error: 'تاريخ انتهاء الفترة التجريبية غير صالح.'}, 400);
            newEndDate = new Date(parsed);
          } else if (body.extend_days !== undefined && body.extend_days !== null && String(body.extend_days).trim() !== '') {
            const extDays = Math.floor(Number(body.extend_days));
            if (!Number.isFinite(extDays) || extDays < 1 || extDays > 14) {
              return json({error: 'تمديد الفترة التجريبية بالأيام يجب أن يكون بين 1 و14 يوماً فقط.'}, 400);
            }
            const trialAnchor =
              currentSub?.status === 'trial' && existingTrialEndMs > now.getTime()
                ? new Date(existingTrialEndMs)
                : now;
            newEndDate = addDaysToDate(trialAnchor, extDays);
          } else {
            const rawTrialDays =
              body.trial_days !== undefined && body.trial_days !== null && String(body.trial_days).trim() !== ''
                ? Math.floor(Number(body.trial_days))
                : 7;
            if (!Number.isFinite(rawTrialDays) || rawTrialDays < 1 || rawTrialDays > 14) {
              return json({error: 'مدة الفترة التجريبية يجب أن تكون بين 1 و14 يوماً (الافتراضي 7 أيام).'}, 400);
            }
            newEndDate = addDaysToDate(now, rawTrialDays);
            resetPeriodStart = true;
          }
        } else if (explicitStatus === 'expired') {
          if (typeof body.current_period_end === 'string' && body.current_period_end.trim()) {
            const parsed = parseSqliteDateMs(body.current_period_end.trim());
            if (!parsed) return json({error: 'تاريخ انتهاء الاشتراك غير صالح.'}, 400);
            newEndDate = new Date(parsed);
          } else {
            newEndDate = now;
          }
        } else if (explicitStatus === 'suspended') {
          if (typeof body.current_period_end === 'string' && body.current_period_end.trim()) {
            const parsed = parseSqliteDateMs(body.current_period_end.trim());
            if (!parsed) return json({error: 'تاريخ انتهاء الاشتراك غير صالح.'}, 400);
            newEndDate = new Date(parsed);
          } else {
            newEndDate = existingEndMs > 0 ? new Date(existingEndMs) : now;
          }
        } else {
          // Paid Active Subscription Logic — unchanged
          const anchorDate = existingEndMs > now.getTime() ? new Date(existingEndMs) : now;
          if (typeof body.current_period_end === 'string' && body.current_period_end.trim()) {
            const parsed = parseSqliteDateMs(body.current_period_end.trim());
            if (!parsed) return json({error: 'تاريخ انتهاء الاشتراك غير صالح.'}, 400);
            newEndDate = new Date(parsed);
          } else if (body.extend_days !== undefined && Number(body.extend_days) !== 0) {
            newEndDate = addDaysToDate(anchorDate, Number(body.extend_days));
          } else {
            const months = Math.max(1, Math.min(36, Math.floor(Number(body.extend_months) || 1)));
            newEndDate = addMonthsToDate(anchorDate, months);
          }
        }

        const newEndSql = toSqliteUtc(newEndDate);
        const notes = cleanText(body.notes || 'تعديل/تمديد يدوي من صاحب المنصة', 300);
        let subId = currentSub?.id || 0;

        const batchStmts: D1PreparedStatement[] = [];
        if (currentSub) {
          const updFields = [
            'plan_name = ?',
            'status = ?',
            'monthly_price = ?',
            'current_period_end = ?',
          ];
          const updVals: unknown[] = [planName, explicitStatus, monthlyPrice, newEndSql];
          if (resetPeriodStart) {
            updFields.push(`current_period_start = datetime('now')`);
          }
          if (caps.hasSubTrialEndsAt) {
            updFields.push(`trial_ends_at = CASE WHEN ? = 'trial' THEN ? ELSE trial_ends_at END`);
            updVals.push(explicitStatus, newEndSql);
          }
          if (caps.hasSubNotes) {
            updFields.push('notes = ?');
            updVals.push(notes);
          }
          if (caps.hasSubUpdatedAt) {
            updFields.push(`updated_at = datetime('now')`);
          }
          updVals.push(currentSub.id);
          batchStmts.push(
            db.prepare(`UPDATE subscriptions SET ${updFields.join(', ')} WHERE id = ?`).bind(...updVals)
          );
        } else {
          batchStmts.push(
            db
              .prepare(
                `INSERT INTO subscriptions (tenant_id, plan_name, status, monthly_price, currency, trial_ends_at, current_period_start, current_period_end, notes)
                 VALUES (?, ?, ?, ?, ?, ?, datetime('now'), ?, ?)`
              )
              .bind(
                targetTenantId,
                planName,
                explicitStatus,
                monthlyPrice,
                currency,
                explicitStatus === 'trial' ? newEndSql : null,
                newEndSql,
                notes
              )
          );
        }

        if (caps.hasTenantsTable) {
          const tenantSets: string[] = [];
          const tenantParams: unknown[] = [];
          if (caps.hasTenantStatus && (explicitStatus === 'active' || explicitStatus === 'trial' || explicitStatus === 'suspended')) {
            tenantSets.push('status = ?');
            tenantParams.push(explicitStatus === 'suspended' ? 'suspended' : 'active');
          }
          if (caps.hasTenantSubscriptionPlan) {
            tenantSets.push('subscription_plan = ?');
            tenantParams.push(planName);
          }
          if (tenantSets.length > 0) {
            if (caps.hasTenantUpdatedAt) tenantSets.push(`updated_at = datetime('now')`);
            tenantParams.push(targetTenantId);
            batchStmts.push(
              db.prepare(`UPDATE tenants SET ${tenantSets.join(', ')} WHERE id = ?`).bind(...tenantParams)
            );
          }
        }

        const batchResults = (await db.batch(batchStmts)) as Array<{meta?: {last_row_id?: number}}>;
        if (!currentSub && batchResults[0]?.meta?.last_row_id) {
          subId = Number(batchResults[0].meta.last_row_id);
        }

        if (caps.hasNotificationsTable) {
          await db
            .prepare(
              `INSERT INTO notifications (tenant_id, recipient_role, title, message, type, related_entity, related_id)
               VALUES (?, 'admin', 'تم تحديث اشتراك المؤسسة', ?, 'subscription_renewal', 'subscription', ?)`
            )
            .bind(
              targetTenantId,
              `تم تحديث خطة الاشتراك إلى (${planName}) بحالة (${explicitStatus}) حتى ${newEndSql}.`,
              subId || null
            )
            .run();
        }

        if (caps.hasAuditLogsTable) {
          await writeAuditLog(db, {
            tenantId: targetTenantId,
            userId: user.id,
            action: 'SUPER_ADMIN_EXTEND_SUBSCRIPTION',
            entityType: 'subscription',
            entityId: subId,
            details: {targetTenantId, planName, status: explicitStatus, newEndSql, monthlyPrice, notes},
            ipAddress: ip,
          });
        }

        const updatedSub = await evaluateTenantSubscription(db, targetTenantId, caps);
        return json({success: true, subscription: updatedSub, message: 'تم تحديث وتمديد اشتراك المؤسسة بنجاح.'});
      }

      if (path === '/super-admin/subscriptions' && method === 'GET') {
        const tenantFields = buildTenantSelectSql(caps, '');
        const paySlugExpr = caps.hasTenantSlug ? 'COALESCE(t.slug, sp.tenant_id)' : 'sp.tenant_id';
        const [tenantsRes, paymentsRes] = await Promise.all([
          caps.hasTenantsTable
            ? db.prepare(`SELECT ${tenantFields} FROM tenants ORDER BY rowid DESC`).all<{
                id: string | number;
                name: string;
                slug: string | number;
                phone: string;
                status: 'active' | 'suspended';
                subscription_plan?: string;
              }>()
            : Promise.resolve({results: []}),
          caps.hasSubscriptionPaymentsTable
            ? db
                .prepare(
                  `SELECT sp.*, COALESCE(t.name, sp.tenant_id) as tenant_name, ${paySlugExpr} as tenant_slug,
                          u1.full_name as submitted_by_name, u2.full_name as reviewed_by_name
                   FROM subscription_payments sp
                   LEFT JOIN tenants t ON t.id = sp.tenant_id
                   LEFT JOIN users u1 ON u1.id = sp.submitted_by
                   LEFT JOIN users u2 ON u2.id = sp.reviewed_by
                   ORDER BY CASE WHEN sp.status = 'pending_review' THEN 0 ELSE 1 END, sp.created_at DESC
                   LIMIT 150`
                )
                .all()
            : Promise.resolve({results: []}),
        ]);

        const subscriptions = await Promise.all(
          tenantsRes.results.map(async (t) => {
            const tid = normalizeTenantId(t.id, caps.defaultTenantId);
            return {
              tenant: {...t, id: tid, slug: normalizeTenantId(t.slug, tid)},
              subscription: await evaluateTenantSubscription(db, tid, caps),
            };
          })
        );
        const normalizedPayments = paymentsRes.results.map((p: Record<string, unknown>) => ({
          ...p,
          tenant_id: normalizeTenantId(p.tenant_id, caps.defaultTenantId),
        }));
        return json({subscriptions, payments: normalizedPayments});
      }

      if (path === '/super-admin/payments' && method === 'POST') {
        if (!caps.hasSubscriptionsTable || !caps.hasSubscriptionPaymentsTable) {
          return json({error: 'جداول اشتراكات ومدفوعات المنصة غير متوفرة في قاعدة البيانات الحالية.'}, 503);
        }
        const body = await readJsonBody(request);
        const targetTenantId = cleanText(String(body.tenant_id ?? ''), 120);
        const periodMonths = Math.max(1, Math.min(36, Math.floor(Number(body.period_months) || 1)));
        const amount = parsePositiveNumber(body.amount, 0);
        const paymentMethod = cleanText(body.payment_method || 'cash', 60) || 'cash';
        const paymentDate = isValidIsoDate(body.payment_date) ? body.payment_date : getTodayIsoDate();
        const referenceNote = cleanText(body.reference_note, 300);

        if (!targetTenantId || amount <= 0) {
          return json({error: 'يرجى تحديد المؤسسة وإدخال مبلغ دفع صحيح.'}, 400);
        }
        const tenantRow = await db
          .prepare('SELECT id, name FROM tenants WHERE id = ?')
          .bind(targetTenantId)
          .first<{id: string | number; name: string}>();
        if (!tenantRow) return json({error: 'المؤسسة غير موجودة.'}, 404);

        const currentSub = await db
          .prepare('SELECT * FROM subscriptions WHERE tenant_id = ? ORDER BY id DESC LIMIT 1')
          .bind(targetTenantId)
          .first<{id: number; plan_name: string; monthly_price: number; currency: string; current_period_end: string}>();

        const planName = cleanPlanName(body.plan_name ?? body.subscription_plan, currentSub?.plan_name || 'monthly');
        const currency = currentSub?.currency || (await getPlatformSetting(db, 'currency', 'EGP', caps)) || 'EGP';
        const now = new Date();
        const existingEndMs = parseSqliteDateMs(currentSub?.current_period_end);
        const anchor = existingEndMs > now.getTime() ? new Date(existingEndMs) : now;
        const newEndSql = toSqliteUtc(addMonthsToDate(anchor, periodMonths));

        const directBatch: D1PreparedStatement[] = [];
        if (currentSub) {
          directBatch.push(
            db
              .prepare(
                caps.hasSubUpdatedAt
                  ? `UPDATE subscriptions SET plan_name = ?, status = 'active', current_period_end = ?, updated_at = datetime('now') WHERE id = ?`
                  : `UPDATE subscriptions SET plan_name = ?, status = 'active', current_period_end = ? WHERE id = ?`
              )
              .bind(planName, newEndSql, currentSub.id)
          );
        } else {
          directBatch.push(
            db
              .prepare(
                `INSERT INTO subscriptions (tenant_id, plan_name, status, monthly_price, currency, current_period_start, current_period_end)
                 VALUES (?, ?, 'active', ?, ?, datetime('now'), ?)`
              )
              .bind(targetTenantId, planName, Math.round((amount / periodMonths) * 100) / 100, currency, newEndSql)
          );
        }

        const paymentStmtIdx = directBatch.length;
        directBatch.push(
          db
            .prepare(
              `INSERT INTO subscription_payments (
                tenant_id, subscription_id, amount, currency, payment_method, payment_date,
                period_months, reference_note, status, submitted_by, reviewed_by, reviewed_at
              )
              SELECT ?, (SELECT id FROM subscriptions WHERE tenant_id = ? ORDER BY id DESC LIMIT 1), ?, ?, ?, ?, ?, ?, 'approved', ?, ?, datetime('now')`
            )
            .bind(
              targetTenantId,
              targetTenantId,
              amount,
              currency,
              paymentMethod,
              paymentDate,
              periodMonths,
              referenceNote,
              user.id,
              user.id
            )
        );

        if (caps.hasTenantsTable) {
          const tSets: string[] = [];
          const tParams: unknown[] = [];
          if (caps.hasTenantStatus) {
            tSets.push(`status = 'active'`);
          }
          if (caps.hasTenantSubscriptionPlan) {
            tSets.push('subscription_plan = ?');
            tParams.push(planName);
          }
          if (tSets.length > 0) {
            if (caps.hasTenantUpdatedAt) tSets.push(`updated_at = datetime('now')`);
            tParams.push(targetTenantId);
            directBatch.push(db.prepare(`UPDATE tenants SET ${tSets.join(', ')} WHERE id = ?`).bind(...tParams));
          }
        }

        if (caps.hasNotificationsTable) {
          directBatch.push(
            db
              .prepare(
                `INSERT INTO notifications (tenant_id, recipient_role, title, message, type, related_entity, related_id)
                 SELECT ?, 'admin', 'تم تجديد اشتراك المؤسسة', ?, 'subscription_renewal', 'subscription',
                        (SELECT id FROM subscriptions WHERE tenant_id = ? ORDER BY id DESC LIMIT 1)`
              )
              .bind(
                targetTenantId,
                `تم تسجيل وتأكيد دفعة اشتراك بمبلغ ${amount} ${currency} وتمديد الاشتراك لمدة ${periodMonths} شهر.`,
                targetTenantId
              )
          );
        }

        if (caps.hasAuditLogsTable) {
          directBatch.push(
            db
              .prepare(
                `INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, details_json, ip_address)
                 SELECT ?, ?, 'SUPER_ADMIN_RECORD_SUBSCRIPTION_PAYMENT', 'subscription_payment',
                        CAST((SELECT id FROM subscription_payments WHERE tenant_id = ? ORDER BY id DESC LIMIT 1) AS TEXT),
                        ?, ?`
              )
              .bind(
                targetTenantId,
                user.id,
                targetTenantId,
                JSON.stringify({targetTenantId, planName, amount, periodMonths, paymentMethod, newEndSql}),
                ip
              )
          );
        }

        const directResults = (await db.batch(directBatch)) as Array<{meta?: {last_row_id?: number}}>;
        const paymentId = Number(directResults[paymentStmtIdx]?.meta?.last_row_id || 0);

        return json(
          {
            id: paymentId,
            subscription: await evaluateTenantSubscription(db, targetTenantId, caps),
            message: `تم تسجيل الدفعة وتفعيل اشتراك "${tenantRow.name}" لمدة ${periodMonths} شهر بنجاح.`,
          },
          201
        );
      }

      if ((m = path.match(/^\/super-admin\/payments\/(\d+)\/review$/)) && method === 'POST') {
        if (!caps.hasSubscriptionsTable || !caps.hasSubscriptionPaymentsTable) {
          return json({error: 'جداول اشتراكات ومدفوعات المنصة غير متوفرة في قاعدة البيانات الحالية.'}, 503);
        }
        const payId = Number(m[1]);
        if (!Number.isInteger(payId) || payId <= 0) {
          return json({error: 'معرّف طلب الدفع غير صالح.'}, 400);
        }

        const body = await readJsonBody(request);
        if (body.action !== 'approve' && body.action !== 'reject') {
          return json({error: 'إجراء المراجعة غير صالح (يجب أن يكون approve أو reject).'}, 400);
        }
        const action: 'approve' | 'reject' = body.action;
        const rejectionReason = cleanText(body.rejection_reason, 300);

        const payRow = await db
          .prepare('SELECT * FROM subscription_payments WHERE id = ?')
          .bind(payId)
          .first<{
            id: number;
            tenant_id: string | number;
            subscription_id: number | null;
            amount: number;
            currency: string;
            period_months: number;
            status: string;
          }>();
        if (!payRow) return json({error: 'طلب الدفع غير موجود.'}, 404);
        if (payRow.status !== 'pending_review') {
          return json({error: 'تمت مراجعة هذا الطلب مسبقاً.'}, 409);
        }
        const payTenantId = normalizeTenantId(payRow.tenant_id, caps.defaultTenantId);

        if (action === 'reject') {
          // Race-safe atomic reject inside one db.batch:
          // Every side effect is guarded by `EXISTS (... status = 'pending_review')` and
          // the status-flipping UPDATE executes LAST. Concurrent requests see `FALSE` on every
          // statement -> zero duplicate notifications/audit logs, zero tenant/subscription mutations.
          const rejectStmts: D1PreparedStatement[] = [];
          if (caps.hasNotificationsTable) {
            rejectStmts.push(
              db
                .prepare(
                  `INSERT INTO notifications (tenant_id, recipient_role, title, message, type, related_entity, related_id)
                   SELECT ?, 'admin', 'تم رفض طلب تجديد الاشتراك', ?, 'subscription_renewal', 'subscription_payment', ?
                   WHERE EXISTS (SELECT 1 FROM subscription_payments WHERE id = ? AND status = 'pending_review')`
                )
                .bind(
                  payTenantId,
                  rejectionReason
                    ? `تم رفض طلب التجديد. السبب: ${rejectionReason}`
                    : 'تم رفض طلب تجديد الاشتراك. يرجى مراجعة إدارة المنصة.',
                  payId,
                  payId
                )
            );
          }
          if (caps.hasAuditLogsTable) {
            rejectStmts.push(
              db
                .prepare(
                  `INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, details_json, ip_address)
                   SELECT ?, ?, 'SUPER_ADMIN_REJECT_PAYMENT', 'subscription_payment', ?, ?, ?
                   WHERE EXISTS (SELECT 1 FROM subscription_payments WHERE id = ? AND status = 'pending_review')`
                )
                .bind(payTenantId, user.id, String(payId), JSON.stringify({rejectionReason}), ip, payId)
            );
          }
          const rejectStatusIdx = rejectStmts.length;
          rejectStmts.push(
            db
              .prepare(
                caps.hasSubPayRejectionReason
                  ? `UPDATE subscription_payments
                     SET status = 'rejected', rejection_reason = ?, reviewed_by = ?, reviewed_at = datetime('now')
                     WHERE id = ? AND status = 'pending_review'`
                  : `UPDATE subscription_payments
                     SET status = 'rejected', reviewed_by = ?, reviewed_at = datetime('now')
                     WHERE id = ? AND status = 'pending_review'`
              )
              .bind(...(caps.hasSubPayRejectionReason ? [rejectionReason, user.id, payId] : [user.id, payId]))
          );

          const rejRes = (await db.batch(rejectStmts)) as Array<{meta?: {changes?: number}}>;
          if (!rejRes[rejectStatusIdx]?.meta?.changes) {
            return json({error: 'تمت مراجعة هذا الطلب مسبقاً.'}, 409);
          }

          return json({
            success: true,
            status: 'rejected',
            message: 'تم رفض طلب الدفع مع الاحتفاظ بسجل الطلب.',
          });
        }

        // Race-safe atomic approve inside ONE db.batch:
        // Every mutation (subscriptions upsert, tenants activation, notification, audit log) is guarded
        // by `WHERE EXISTS (SELECT 1 FROM subscription_payments WHERE id = ? AND status = 'pending_review')`,
        // and the final statement flips status -> 'approved' and links subscription_id atomically.
        const currentSub = await db
          .prepare('SELECT * FROM subscriptions WHERE tenant_id = ? ORDER BY id DESC LIMIT 1')
          .bind(payTenantId)
          .first<{
            id: number;
            plan_name: string;
            current_period_end: string;
            monthly_price: number;
            currency: string;
          }>();

        const planName = cleanPlanName(body.plan_name ?? body.subscription_plan, currentSub?.plan_name || 'monthly');
        const now = new Date();
        const existingEndMs = parseSqliteDateMs(currentSub?.current_period_end);
        const anchor = existingEndMs > now.getTime() ? new Date(existingEndMs) : now;
        const newEndSql = toSqliteUtc(addMonthsToDate(anchor, payRow.period_months));
        const derivedMonthlyPrice =
          currentSub?.monthly_price ?? Math.max(1, Math.round((payRow.amount / Math.max(1, payRow.period_months)) * 100) / 100);

        const stmts: D1PreparedStatement[] = [];

        if (currentSub) {
          stmts.push(
            db
              .prepare(
                caps.hasSubUpdatedAt
                  ? `UPDATE subscriptions
                     SET plan_name = ?, status = 'active', current_period_end = ?, updated_at = datetime('now')
                     WHERE id = ?
                       AND EXISTS (SELECT 1 FROM subscription_payments WHERE id = ? AND status = 'pending_review')`
                  : `UPDATE subscriptions
                     SET plan_name = ?, status = 'active', current_period_end = ?
                     WHERE id = ?
                       AND EXISTS (SELECT 1 FROM subscription_payments WHERE id = ? AND status = 'pending_review')`
              )
              .bind(planName, newEndSql, currentSub.id, payId)
          );
        } else {
          stmts.push(
            db
              .prepare(
                `INSERT INTO subscriptions (tenant_id, plan_name, status, monthly_price, currency, current_period_start, current_period_end, notes)
                 SELECT ?, ?, 'active', ?, ?, datetime('now'), ?, ?
                 WHERE EXISTS (SELECT 1 FROM subscription_payments WHERE id = ? AND status = 'pending_review')`
              )
              .bind(
                payTenantId,
                planName,
                derivedMonthlyPrice,
                payRow.currency || 'EGP',
                newEndSql,
                `تفعيل بعد اعتماد طلب التجديد #${payId}`,
                payId
              )
          );
        }

        if (caps.hasTenantsTable) {
          const tSets: string[] = [];
          const tParams: unknown[] = [];
          if (caps.hasTenantStatus) {
            tSets.push(`status = 'active'`);
          }
          if (caps.hasTenantSubscriptionPlan) {
            tSets.push('subscription_plan = ?');
            tParams.push(planName);
          }
          if (tSets.length > 0) {
            if (caps.hasTenantUpdatedAt) tSets.push(`updated_at = datetime('now')`);
            tParams.push(payTenantId, payId);
            stmts.push(
              db
                .prepare(
                  `UPDATE tenants SET ${tSets.join(', ')}
                   WHERE id = ?
                     AND EXISTS (SELECT 1 FROM subscription_payments WHERE id = ? AND status = 'pending_review')`
                )
                .bind(...tParams)
            );
          }
        }

        if (caps.hasNotificationsTable) {
          stmts.push(
            db
              .prepare(
                `INSERT INTO notifications (tenant_id, recipient_role, title, message, type, related_entity, related_id)
                 SELECT ?, 'admin', 'تم تفعيل تجديد الاشتراك بنجاح', ?, 'subscription_renewal', 'subscription_payment', ?
                 WHERE EXISTS (SELECT 1 FROM subscription_payments WHERE id = ? AND status = 'pending_review')`
              )
              .bind(
                payTenantId,
                `تم اعتماد دفعة الاشتراك بمبلغ ${payRow.amount} ${payRow.currency} وتمديد الاشتراك لمدة ${payRow.period_months} شهر.`,
                payId,
                payId
              )
          );
        }

        if (caps.hasAuditLogsTable) {
          stmts.push(
            db
              .prepare(
                `INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, details_json, ip_address)
                 SELECT ?, ?, 'SUPER_ADMIN_APPROVE_PAYMENT', 'subscription_payment', ?, ?, ?
                 WHERE EXISTS (SELECT 1 FROM subscription_payments WHERE id = ? AND status = 'pending_review')`
              )
              .bind(
                payTenantId,
                user.id,
                String(payId),
                JSON.stringify({amount: payRow.amount, periodMonths: payRow.period_months, planName, newEndSql}),
                ip,
                payId
              )
          );
        }

        const approveStatusIdx = stmts.length;
        if (caps.hasSubPaySubscriptionId) {
          stmts.push(
            db
              .prepare(
                `UPDATE subscription_payments
                 SET status = 'approved',
                     subscription_id = COALESCE((SELECT id FROM subscriptions WHERE tenant_id = ? ORDER BY id DESC LIMIT 1), subscription_id),
                     reviewed_by = ?,
                     reviewed_at = datetime('now')
                 WHERE id = ? AND status = 'pending_review'`
              )
              .bind(payTenantId, user.id, payId)
          );
        } else {
          stmts.push(
            db
              .prepare(
                `UPDATE subscription_payments
                 SET status = 'approved', reviewed_by = ?, reviewed_at = datetime('now')
                 WHERE id = ? AND status = 'pending_review'`
              )
              .bind(user.id, payId)
          );
        }

        const approveRes = (await db.batch(stmts)) as Array<{meta?: {changes?: number; last_row_id?: number}}>;
        if (!approveRes[approveStatusIdx]?.meta?.changes) {
          return json({error: 'تمت مراجعة هذا الطلب مسبقاً.'}, 409);
        }

        return json({
          success: true,
          status: 'approved',
          subscription: await evaluateTenantSubscription(db, payTenantId, caps),
          message: 'تم اعتماد الدفع وتفعيل اشتراك المؤسسة بنجاح.',
        });
      }

      return json({error: 'مسار إدارة المنصة غير موجود.'}, 404);
    }

    // =======================================================================
    // NOTIFICATIONS (TENANT-SCOPED — ALLOWED EVEN ON EXPIRY FOR ALERTS)
    // =======================================================================
    if (path === '/notifications' && method === 'GET') {
      const rows = await db
        .prepare(
          `SELECT * FROM notifications
           WHERE tenant_id = ? AND (recipient_user_id = ? OR (recipient_user_id IS NULL AND recipient_role = ?))
           ORDER BY created_at DESC LIMIT 30`
        )
        .bind(tenantId, user.id, user.role)
        .all();
      return json({notifications: rows.results});
    }

    if ((m = path.match(/^\/notifications\/(\d+)\/read$/)) && method === 'PATCH') {
      await db
        .prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND tenant_id = ?')
        .bind(Number(m[1]), tenantId)
        .run();
      return json({success: true});
    }

    if (path === '/notifications/read-all' && method === 'POST') {
      await db
        .prepare(
          `UPDATE notifications SET is_read = 1
           WHERE tenant_id = ? AND (recipient_user_id = ? OR (recipient_user_id IS NULL AND recipient_role = ?))`
        )
        .bind(tenantId, user.id, user.role)
        .run();
      return json({success: true});
    }

    // =======================================================================
    // SERVER-SIDE SUBSCRIPTION ENFORCEMENT GUARD
    // Blocks operational access when tenant subscription is expired/suspended.
    // Data is NEVER deleted; re-enables immediately upon renewal.
    // =======================================================================
    if (user.subscription?.is_blocked) {
      return json(
        {
          error:
            user.subscription.effective_status === 'suspended'
              ? 'تم إيقاف حساب هذه المؤسسة مؤقتاً من إدارة المنصة. جميع بياناتكم محفوظة بأمان.'
              : 'انتهت صلاحية اشتراك المؤسسة. جميع بياناتكم محفوظة بأمان — يرجى تجديد الاشتراك لاستئناف العمل.',
          code: user.subscription.effective_status === 'suspended' ? 'TENANT_SUSPENDED' : 'SUBSCRIPTION_EXPIRED',
          subscription: user.subscription,
        },
        402
      );
    }

    // =======================================================================
    // 3. DASHBOARD (TENANT-SCOPED)
    // =======================================================================
    if (path === '/dashboard' && method === 'GET') {
      if (!hasRole(user, ['admin', 'teacher', 'accountant', 'attendance_operator'])) {
        return json({error: 'ليس لديك صلاحية للوصول إلى هذا الإجراء.'}, 403);
      }
      const currentMonth = getCurrentBillingMonth();
      const today = getTodayIsoDate();

      if (user.role === 'teacher' && user.teacher_id != null) {
        const tid = user.teacher_id;
        const [tg, as_, ta, mc, tc, mb, ob, rp, rs, pm, fm, ss] = await Promise.all([
          db.prepare(`SELECT COUNT(*) as c FROM groups WHERE tenant_id = ? AND teacher_id = ? AND status != 'archived'`).bind(tenantId, tid).first<{c: number}>(),
          db.prepare(`SELECT COUNT(DISTINCT sg.student_id) as c FROM student_groups sg JOIN groups g ON g.id = sg.group_id AND g.tenant_id = ? JOIN students s ON s.id = sg.student_id AND s.tenant_id = ? WHERE sg.tenant_id = ? AND g.teacher_id = ? AND sg.status = 'active' AND s.status = 'approved'`).bind(tenantId, tenantId, tenantId, tid).first<{c: number}>(),
          db.prepare(`SELECT COUNT(*) as c FROM attendance a JOIN groups g ON g.id = a.group_id AND g.tenant_id = ? WHERE a.tenant_id = ? AND g.teacher_id = ? AND a.session_date = ?`).bind(tenantId, tenantId, tid, today).first<{c: number}>(),
          db.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM payments WHERE tenant_id = ? AND teacher_id = ? AND billing_month = ? AND is_reversed = 0`).bind(tenantId, tid, currentMonth).first<{total: number}>(),
          db.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM payments WHERE tenant_id = ? AND teacher_id = ? AND is_reversed = 0`).bind(tenantId, tid).first<{total: number}>(),
          db.prepare(`SELECT COALESCE(SUM(mf.final_amount), 0) as total FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id AND g.tenant_id = ? WHERE mf.tenant_id = ? AND g.teacher_id = ? AND mf.billing_month = ?`).bind(tenantId, tenantId, tid, currentMonth).first<{total: number}>(),
          db.prepare(`SELECT COALESCE(SUM(mf.remaining_amount), 0) as total FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id AND g.tenant_id = ? WHERE mf.tenant_id = ? AND g.teacher_id = ? AND mf.status IN ('unpaid', 'partial')`).bind(tenantId, tenantId, tid).first<{total: number}>(),
          db.prepare(`SELECT p.id, p.transaction_number, p.amount, p.payment_method, p.payment_date, p.billing_month, p.is_reversed, s.full_name as student_name, s.student_code, g.name as group_name FROM payments p JOIN students s ON s.id = p.student_id AND s.tenant_id = ? JOIN groups g ON g.id = p.group_id AND g.tenant_id = ? WHERE p.tenant_id = ? AND p.teacher_id = ? ORDER BY p.created_at DESC LIMIT 6`).bind(tenantId, tenantId, tenantId, tid).all(),
          db.prepare(`SELECT DISTINCT s.id as student_id, s.student_code, s.full_name, s.phone, s.stage, s.grade, s.status, s.created_at, g.name as preferred_group_name FROM student_groups sg JOIN groups g ON g.id = sg.group_id AND g.tenant_id = ? JOIN students s ON s.id = sg.student_id AND s.tenant_id = ? WHERE sg.tenant_id = ? AND g.teacher_id = ? AND sg.status = 'active' AND s.status != 'archived' ORDER BY s.created_at DESC LIMIT 6`).bind(tenantId, tenantId, tenantId, tid).all(),
          db.prepare(`SELECT billing_month, COUNT(*) as tx_count, COALESCE(SUM(amount), 0) as collected FROM payments WHERE tenant_id = ? AND teacher_id = ? AND is_reversed = 0 GROUP BY billing_month ORDER BY billing_month DESC LIMIT 6`).bind(tenantId, tid).all<{billing_month: string; tx_count: number; collected: number}>(),
          db.prepare(`SELECT mf.billing_month, COALESCE(SUM(mf.final_amount), 0) as billed, COALESCE(SUM(mf.remaining_amount), 0) as remaining FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id AND g.tenant_id = ? WHERE mf.tenant_id = ? AND g.teacher_id = ? GROUP BY mf.billing_month ORDER BY mf.billing_month DESC LIMIT 6`).bind(tenantId, tenantId, tid).all<{billing_month: string; billed: number; remaining: number}>(),
          db.prepare(`SELECT mf.status, COUNT(*) as count, COALESCE(SUM(mf.final_amount), 0) as total_billed, COALESCE(SUM(mf.paid_amount), 0) as total_paid, COALESCE(SUM(mf.remaining_amount), 0) as total_remaining FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id AND g.tenant_id = ? WHERE mf.tenant_id = ? AND g.teacher_id = ? AND mf.billing_month = ? GROUP BY mf.status`).bind(tenantId, tenantId, tid, currentMonth).all(),
        ]);

        const trendMap = new Map<string, {billing_month: string; collected: number; billed: number; remaining: number; tx_count: number}>();
        for (const f of fm.results) {
          trendMap.set(f.billing_month, {billing_month: f.billing_month, collected: 0, billed: f.billed, remaining: f.remaining, tx_count: 0});
        }
        for (const p of pm.results) {
          const cur = trendMap.get(p.billing_month) || {billing_month: p.billing_month, collected: 0, billed: 0, remaining: 0, tx_count: 0};
          cur.collected = p.collected;
          cur.tx_count = p.tx_count;
          trendMap.set(p.billing_month, cur);
        }
        const monthlyTrend = Array.from(trendMap.values())
          .sort((a, b) => a.billing_month.localeCompare(b.billing_month))
          .slice(-6);

        return json({
          kpis: {
            totalStudents: as_?.c || 0,
            pendingRequests: 0,
            approvedStudents: as_?.c || 0,
            totalTeachers: 1,
            totalGroups: tg?.c || 0,
            todayAttendance: ta?.c || 0,
            monthlyCollected: mc?.total || 0,
            totalCollected: tc?.total || 0,
            monthlyBilled: mb?.total || 0,
            outstandingBalance: ob?.total || 0,
          },
          currentMonth,
          today,
          recentRegistrations: [],
          recentStudents: rs.results,
          recentPayments: rp.results,
          monthlyTrend,
          subscriptionSummary: ss.results,
        });
      }

      const [ts, pr, as_, tt, tg, ta, mc, tc, mb, ob, rr, rs, rp, pm, fm, ss] = await Promise.all([
        db.prepare(`SELECT COUNT(*) as c FROM students WHERE tenant_id = ? AND status != 'archived'`).bind(tenantId).first<{c: number}>(),
        db.prepare(`SELECT COUNT(*) as c FROM student_registration_requests WHERE tenant_id = ? AND status = 'pending'`).bind(tenantId).first<{c: number}>(),
        db.prepare(`SELECT COUNT(*) as c FROM students WHERE tenant_id = ? AND status = 'approved'`).bind(tenantId).first<{c: number}>(),
        db.prepare(`SELECT COUNT(*) as c FROM teachers WHERE tenant_id = ? AND status = 'active'`).bind(tenantId).first<{c: number}>(),
        db.prepare(`SELECT COUNT(*) as c FROM groups WHERE tenant_id = ? AND status = 'active'`).bind(tenantId).first<{c: number}>(),
        db.prepare(`SELECT COUNT(*) as c FROM attendance WHERE tenant_id = ? AND session_date = ?`).bind(tenantId, today).first<{c: number}>(),
        db.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM payments WHERE tenant_id = ? AND billing_month = ? AND is_reversed = 0`).bind(tenantId, currentMonth).first<{total: number}>(),
        db.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM payments WHERE tenant_id = ? AND is_reversed = 0`).bind(tenantId).first<{total: number}>(),
        db.prepare(`SELECT COALESCE(SUM(final_amount), 0) as total FROM monthly_fees WHERE tenant_id = ? AND billing_month = ?`).bind(tenantId, currentMonth).first<{total: number}>(),
        db.prepare(`SELECT COALESCE(SUM(remaining_amount), 0) as total FROM monthly_fees WHERE tenant_id = ? AND status IN ('unpaid', 'partial')`).bind(tenantId).first<{total: number}>(),
        db.prepare(`SELECT r.id as request_id, r.status, r.created_at, s.id as student_id, s.student_code, s.full_name, s.phone, s.stage, s.grade, t.full_name as preferred_teacher_name, g.name as preferred_group_name FROM student_registration_requests r JOIN students s ON s.id = r.student_id AND s.tenant_id = ? LEFT JOIN teachers t ON t.id = r.preferred_teacher_id AND t.tenant_id = ? LEFT JOIN groups g ON g.id = r.preferred_group_id AND g.tenant_id = ? WHERE r.tenant_id = ? ORDER BY r.created_at DESC LIMIT 6`).bind(tenantId, tenantId, tenantId, tenantId).all(),
        db.prepare(`SELECT s.id as student_id, s.student_code, s.full_name, s.phone, s.stage, s.grade, s.status, s.created_at, (SELECT g.name FROM student_groups sg JOIN groups g ON g.id = sg.group_id AND g.tenant_id = s.tenant_id WHERE sg.student_id = s.id AND sg.tenant_id = s.tenant_id AND sg.status = 'active' LIMIT 1) as preferred_group_name FROM students s WHERE s.tenant_id = ? AND s.status != 'archived' ORDER BY s.created_at DESC LIMIT 6`).bind(tenantId).all(),
        db.prepare(`SELECT p.id, p.transaction_number, p.amount, p.payment_method, p.payment_date, p.billing_month, p.is_reversed, s.full_name as student_name, s.student_code, g.name as group_name, t.full_name as teacher_name FROM payments p JOIN students s ON s.id = p.student_id AND s.tenant_id = ? JOIN groups g ON g.id = p.group_id AND g.tenant_id = ? JOIN teachers t ON t.id = p.teacher_id AND t.tenant_id = ? WHERE p.tenant_id = ? ORDER BY p.created_at DESC LIMIT 6`).bind(tenantId, tenantId, tenantId, tenantId).all(),
        db.prepare(`SELECT billing_month, COUNT(*) as tx_count, COALESCE(SUM(amount), 0) as collected FROM payments WHERE tenant_id = ? AND is_reversed = 0 GROUP BY billing_month ORDER BY billing_month DESC LIMIT 6`).bind(tenantId).all<{billing_month: string; tx_count: number; collected: number}>(),
        db.prepare(`SELECT billing_month, COALESCE(SUM(final_amount), 0) as billed, COALESCE(SUM(remaining_amount), 0) as remaining FROM monthly_fees WHERE tenant_id = ? GROUP BY billing_month ORDER BY billing_month DESC LIMIT 6`).bind(tenantId).all<{billing_month: string; billed: number; remaining: number}>(),
        db.prepare(`SELECT status, COUNT(*) as count, COALESCE(SUM(final_amount), 0) as total_billed, COALESCE(SUM(paid_amount), 0) as total_paid, COALESCE(SUM(remaining_amount), 0) as total_remaining FROM monthly_fees WHERE tenant_id = ? AND billing_month = ? GROUP BY status`).bind(tenantId, currentMonth).all(),
      ]);

      const trendMap = new Map<string, {billing_month: string; collected: number; billed: number; remaining: number; tx_count: number}>();
      for (const f of fm.results) {
        trendMap.set(f.billing_month, {billing_month: f.billing_month, collected: 0, billed: f.billed, remaining: f.remaining, tx_count: 0});
      }
      for (const p of pm.results) {
        const cur = trendMap.get(p.billing_month) || {billing_month: p.billing_month, collected: 0, billed: 0, remaining: 0, tx_count: 0};
        cur.collected = p.collected;
        cur.tx_count = p.tx_count;
        trendMap.set(p.billing_month, cur);
      }
      const monthlyTrend = Array.from(trendMap.values())
        .sort((a, b) => a.billing_month.localeCompare(b.billing_month))
        .slice(-6);

      return json({
        kpis: {
          totalStudents: ts?.c || 0,
          pendingRequests: pr?.c || 0,
          approvedStudents: as_?.c || 0,
          totalTeachers: tt?.c || 0,
          totalGroups: tg?.c || 0,
          todayAttendance: ta?.c || 0,
          monthlyCollected: mc?.total || 0,
          totalCollected: tc?.total || 0,
          monthlyBilled: mb?.total || 0,
          outstandingBalance: ob?.total || 0,
        },
        currentMonth,
        today,
        recentRegistrations: rr.results,
        recentStudents: rs.results,
        recentPayments: rp.results,
        monthlyTrend,
        subscriptionSummary: ss.results,
      });
    }

    // =======================================================================
    // 4. REGISTRATIONS (TENANT-SCOPED)
    // =======================================================================
    if (path === '/registrations' && method === 'GET') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const status = url.searchParams.get('status') || 'all';
      const params: unknown[] = [tenantId, tenantId, tenantId, tenantId];
      let where = 'WHERE r.tenant_id = ?';
      if (status !== 'all' && ['pending', 'approved', 'rejected'].includes(status)) {
        where += ' AND r.status = ?';
        params.push(status);
      }
      const rows = await db
        .prepare(
          `SELECT r.id, r.student_id, r.preferred_teacher_id, r.preferred_group_id,
                  r.status, r.review_notes, r.reviewed_at, r.created_at,
                  s.student_code, s.full_name, s.phone, s.parent_phone, s.stage, s.grade,
                  s.school_name, s.address, s.photo_data,
                  t.full_name as preferred_teacher_name, g.name as preferred_group_name,
                  u.full_name as reviewed_by_name
           FROM student_registration_requests r
           JOIN students s ON s.id = r.student_id AND s.tenant_id = ?
           LEFT JOIN teachers t ON t.id = r.preferred_teacher_id AND t.tenant_id = ?
           LEFT JOIN groups g ON g.id = r.preferred_group_id AND g.tenant_id = ?
           LEFT JOIN users u ON u.id = r.reviewed_by
           ${where}
           ORDER BY CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END, r.created_at DESC`
        )
        .bind(...params)
        .all();
      return json({requests: rows.results});
    }

    if ((m = path.match(/^\/registrations\/(\d+)\/approve$/)) && method === 'POST') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const reqId = Number(m[1]);
      const body = await readJsonBody(request);
      const groupIds: number[] = Array.isArray(body.group_ids)
        ? body.group_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [];
      const generateCurrentFee = body.generate_current_fee !== false;
      const reviewNotes = cleanText(body.review_notes, 300);

      const regRow = await db
        .prepare('SELECT * FROM student_registration_requests WHERE id = ? AND tenant_id = ?')
        .bind(reqId, tenantId)
        .first<{id: number; student_id: number; preferred_group_id: number | null; status: string}>();
      if (!regRow) return json({error: 'طلب التسجيل غير موجود.'}, 404);
      if (regRow.status === 'approved') return json({error: 'تمت الموافقة على هذا الطلب مسبقاً.'}, 400);

      const targetGroups = groupIds.length > 0 ? groupIds : regRow.preferred_group_id ? [regRow.preferred_group_id] : [];
      const currentMonth = getCurrentBillingMonth();
      const defaultFee = parsePositiveNumber(await getSetting(db, 'default_monthly_fee', '300', tenantId), 300);

      const stmts: D1PreparedStatement[] = [
        db
          .prepare(`UPDATE student_registration_requests SET status = 'approved', review_notes = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ? AND tenant_id = ?`)
          .bind(reviewNotes, user.id, reqId, tenantId),
        db
          .prepare(`UPDATE students SET status = 'approved', approved_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`)
          .bind(regRow.student_id, tenantId),
        db
          .prepare(`UPDATE users SET status = 'active', updated_at = datetime('now') WHERE student_id = ? AND tenant_id = ? AND role = 'student'`)
          .bind(regRow.student_id, tenantId),
        db
          .prepare(`UPDATE notifications SET is_read = 1 WHERE tenant_id = ? AND related_entity = 'student' AND related_id = ?`)
          .bind(tenantId, regRow.student_id),
      ];

      for (const gid of targetGroups) {
        const groupRow = await db
          .prepare('SELECT id, monthly_fee FROM groups WHERE id = ? AND tenant_id = ?')
          .bind(gid, tenantId)
          .first<{id: number; monthly_fee: number}>();
        if (!groupRow) continue;
        stmts.push(
          db
            .prepare(`INSERT INTO student_groups (tenant_id, student_id, group_id, status) VALUES (?, ?, ?, 'active') ON CONFLICT(student_id, group_id) DO UPDATE SET status = 'active'`)
            .bind(tenantId, regRow.student_id, gid)
        );
        if (generateCurrentFee) {
          const baseAmount = groupRow.monthly_fee ?? defaultFee;
          const calc = recalculateMonthlyFeeStatus(baseAmount, 0, 0, 0);
          stmts.push(
            db
              .prepare(
                `INSERT OR IGNORE INTO monthly_fees (tenant_id, student_id, group_id, billing_month, base_amount, discount_amount, final_amount, paid_amount, remaining_amount, is_exempt, status)
                 VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?, 0, ?)`
              )
              .bind(tenantId, regRow.student_id, gid, currentMonth, baseAmount, calc.final_amount, calc.remaining_amount, calc.status)
          );
        }
      }
      await db.batch(stmts);
      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: 'APPROVE_REGISTRATION',
        entityType: 'student',
        entityId: regRow.student_id,
        details: {requestId: reqId, targetGroups, reviewNotes},
        ipAddress: ip,
      });
      return json({success: true, message: 'تمت الموافقة على الطالب وتفعيل حسابه وبطاقة الـ QR بنجاح.'});
    }

    if ((m = path.match(/^\/registrations\/(\d+)\/reject$/)) && method === 'POST') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const reqId = Number(m[1]);
      const body = await readJsonBody(request);
      const reviewNotes = cleanText(body.review_notes, 300);
      const regRow = await db
        .prepare('SELECT * FROM student_registration_requests WHERE id = ? AND tenant_id = ?')
        .bind(reqId, tenantId)
        .first<{id: number; student_id: number; status: string}>();
      if (!regRow) return json({error: 'طلب التسجيل غير موجود.'}, 404);

      await db.batch([
        db
          .prepare(`UPDATE student_registration_requests SET status = 'rejected', review_notes = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ? AND tenant_id = ?`)
          .bind(reviewNotes, user.id, reqId, tenantId),
        db.prepare(`UPDATE students SET status = 'rejected', updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`).bind(regRow.student_id, tenantId),
        db.prepare(`UPDATE users SET status = 'inactive', updated_at = datetime('now') WHERE student_id = ? AND tenant_id = ? AND role = 'student'`).bind(regRow.student_id, tenantId),
        db.prepare(`UPDATE notifications SET is_read = 1 WHERE tenant_id = ? AND related_entity = 'student' AND related_id = ?`).bind(tenantId, regRow.student_id),
      ]);
      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: 'REJECT_REGISTRATION',
        entityType: 'student',
        entityId: regRow.student_id,
        details: {requestId: reqId, reviewNotes},
        ipAddress: ip,
      });
      return json({success: true, message: 'تم رفض طلب التسجيل مع الاحتفاظ بسجل الكود وعدم إعادة استخدامه.'});
    }

    // =======================================================================
    // 5. STUDENT PORTAL & STUDENTS MANAGEMENT (TENANT-SCOPED)
    // =======================================================================
    if (path === '/student/me' && method === 'GET') {
      if (!hasRole(user, ['student'])) return json({error: 'غير مصرح.'}, 403);
      if (!user.student_id) return json({error: 'ملف الطالب غير مرتبط بهذا الحساب.'}, 404);
      const detail = await getStudentFullDetails(db, user.student_id, tenantId);
      if (!detail) return json({error: 'بيانات الطالب غير موجودة.'}, 404);
      return json(detail);
    }

    if (path === '/students' && method === 'GET') {
      if (!hasRole(user, ['admin', 'teacher', 'accountant', 'attendance_operator'])) {
        return json({error: 'غير مصرح.'}, 403);
      }
      const search = cleanText(url.searchParams.get('search'), 120);
      const status = url.searchParams.get('status') || 'all';
      const groupId = url.searchParams.get('group_id') ? Number(url.searchParams.get('group_id')) : null;

      const conditions: string[] = ['s.tenant_id = ?'];
      const params: unknown[] = [tenantId];

      if (status !== 'all' && ['pending', 'approved', 'rejected', 'archived'].includes(status)) {
        conditions.push('s.status = ?');
        params.push(status);
      } else if (status === 'all') {
        conditions.push("s.status != 'archived'");
      }
      if (search) {
        const normalized = normalizePhone(search);
        conditions.push('(s.full_name LIKE ? OR s.student_code LIKE ? OR s.phone LIKE ? OR s.parent_phone LIKE ?)');
        params.push(`%${search}%`, `%${search.toUpperCase()}%`, `%${normalized || search}%`, `%${normalized || search}%`);
      }
      if (groupId) {
        conditions.push(`EXISTS (SELECT 1 FROM student_groups sg WHERE sg.student_id = s.id AND sg.tenant_id = s.tenant_id AND sg.group_id = ? AND sg.status = 'active')`);
        params.push(groupId);
      }
      if (user.role === 'teacher' && user.teacher_id != null) {
        conditions.push(`EXISTS (SELECT 1 FROM student_groups sg JOIN groups g ON g.id = sg.group_id AND g.tenant_id = s.tenant_id WHERE sg.student_id = s.id AND sg.tenant_id = s.tenant_id AND g.teacher_id = ? AND sg.status = 'active')`);
        params.push(user.teacher_id);
      }

      const whereSql = `WHERE ${conditions.join(' AND ')}`;
      const [studentsRes, allLinksRes] = await Promise.all([
        db
          .prepare(
            `SELECT s.id, s.student_code, s.qr_token, s.full_name, s.phone, s.parent_phone,
                    s.stage, s.grade, s.school_name, s.address, s.photo_data, s.status,
                    s.custom_monthly_fee, s.notes, s.created_at, s.approved_at,
                    (SELECT COALESCE(SUM(mf.remaining_amount), 0) FROM monthly_fees mf WHERE mf.student_id = s.id AND mf.tenant_id = s.tenant_id AND mf.status IN ('unpaid', 'partial')) as outstanding_balance,
                    (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.student_id = s.id AND p.tenant_id = s.tenant_id AND p.is_reversed = 0) as total_paid
             FROM students s ${whereSql} ORDER BY s.id DESC`
          )
          .bind(...params)
          .all<Record<string, unknown>>(),
        db
          .prepare(
            `SELECT sg.student_id, sg.group_id, sg.custom_monthly_fee, g.name as group_name, g.monthly_fee,
                    t.id as teacher_id, t.full_name as teacher_name
             FROM student_groups sg
             JOIN groups g ON g.id = sg.group_id AND g.tenant_id = ?
             JOIN teachers t ON t.id = g.teacher_id AND t.tenant_id = ?
             WHERE sg.tenant_id = ? AND sg.status = 'active'`
          )
          .bind(tenantId, tenantId, tenantId)
          .all<Record<string, unknown>>(),
      ]);

      const groupsByStudent = new Map<number, Array<Record<string, unknown>>>();
      for (const link of allLinksRes.results) {
        const sid = Number(link.student_id);
        const arr = groupsByStudent.get(sid) || [];
        arr.push(link);
        groupsByStudent.set(sid, arr);
      }

      const enriched = studentsRes.results.map((st) => ({
        ...st,
        groups: groupsByStudent.get(Number(st.id)) || [],
      }));
      return json({students: enriched});
    }

    if (path === '/students' && method === 'POST') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const body = await readJsonBody(request);
      const fullName = cleanText(body.full_name, 140);
      const phone = normalizePhone(body.phone);
      const parentPhone = normalizePhone(body.parent_phone);
      const stage = cleanText(body.stage, 80);
      const grade = cleanText(body.grade, 80);
      const schoolName = cleanText(body.school_name, 140);
      const address = cleanText(body.address, 200);
      const notes = cleanText(body.notes, 400);
      const customFee =
        body.custom_monthly_fee !== '' && body.custom_monthly_fee != null
          ? parsePositiveNumber(body.custom_monthly_fee)
          : null;
      const password = typeof body.password === 'string' && body.password.trim() ? body.password.trim() : phone;
      const groupIds: number[] = Array.isArray(body.group_ids)
        ? body.group_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [];

      if (fullName.length < 3) return json({error: 'يرجى إدخال اسم الطالب بالكامل.'}, 400);
      if (!isValidPhone(phone) || !isValidPhone(parentPhone)) {
        return json({error: 'يرجى إدخال رقم هاتف طالب وولي أمر صحيحين.'}, 400);
      }
      if (!stage || !grade) return json({error: 'يرجى تحديد المرحلة والصف الدراسي.'}, 400);

      let photoData = '';
      try {
        photoData = validatePhotoDataUrl(body.photo_data);
      } catch (e: unknown) {
        return json({error: e instanceof Error ? e.message : 'صورة غير صالحة.'}, 400);
      }

      const dup = await db
        .prepare('SELECT student_code, tenant_id FROM students WHERE phone = ?')
        .bind(phone)
        .first<{student_code: string; tenant_id: string | number}>();
      if (dup) {
        return json(
          {
            error:
              normalizeTenantId(dup.tenant_id, caps.defaultTenantId) === tenantId
                ? `رقم الهاتف مسجل بالفعل للطالب ${dup.student_code}.`
                : 'رقم الهاتف مسجل مسبقاً في المنصة. يرجى استخدام رقم مختلف.',
          },
          409
        );
      }

      const currentMonth = getCurrentBillingMonth();
      const defaultFee = parsePositiveNumber(await getSetting(db, 'default_monthly_fee', '300', tenantId), 300);
      const studentCode = await nextD1Code(db, 'student');
      const qrToken = generateQrToken();
      const passHash = await hashPasswordWeb(password);

      const ins = await db
        .prepare(
          `INSERT INTO students (
            tenant_id, student_code, qr_token, full_name, phone, parent_phone,
            stage, grade, school_name, address, photo_data,
            status, custom_monthly_fee, consent_accepted, notes, approved_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, 1, ?, datetime('now'))`
        )
        .bind(tenantId, studentCode, qrToken, fullName, phone, parentPhone, stage, grade, schoolName, address, photoData, customFee, notes)
        .run();
      const studentId = ins.meta.last_row_id;

      const stmts: D1PreparedStatement[] = [
        db
          .prepare(`INSERT INTO users (tenant_id, username, full_name, phone, password_hash, role, student_id, status) VALUES (?, ?, ?, ?, ?, 'student', ?, 'active')`)
          .bind(tenantId, studentCode, fullName, phone, passHash, studentId),
      ];
      for (const gid of groupIds) {
        const groupRow = await db
          .prepare('SELECT id, monthly_fee FROM groups WHERE id = ? AND tenant_id = ?')
          .bind(gid, tenantId)
          .first<{id: number; monthly_fee: number}>();
        if (!groupRow) continue;
        stmts.push(
          db
            .prepare(`INSERT OR IGNORE INTO student_groups (tenant_id, student_id, group_id, status) VALUES (?, ?, ?, 'active')`)
            .bind(tenantId, studentId, gid)
        );
        const baseAmount = customFee ?? groupRow.monthly_fee ?? defaultFee;
        const calc = recalculateMonthlyFeeStatus(baseAmount, 0, 0, 0);
        stmts.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO monthly_fees (tenant_id, student_id, group_id, billing_month, base_amount, discount_amount, final_amount, paid_amount, remaining_amount, is_exempt, status)
               VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?, 0, ?)`
            )
            .bind(tenantId, studentId, gid, currentMonth, baseAmount, calc.final_amount, calc.remaining_amount, calc.status)
        );
      }
      await db.batch(stmts);
      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: 'CREATE_STUDENT_MANUAL',
        entityType: 'student',
        entityId: studentId,
        details: {studentCode, fullName, groupIds},
        ipAddress: ip,
      });

      return json(
        {student: {id: studentId, student_code: studentCode, qr_token: qrToken}, message: 'تم إضافة الطالب بنجاح وتوليد الرقم التعريفي والـ QR.'},
        201
      );
    }

    if (path === '/students/import' && method === 'POST') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const body = await readJsonBody(request);
      const rows = Array.isArray(body.rows) ? (body.rows as Array<Record<string, unknown>>) : [];
      if (rows.length === 0) return json({error: 'لا توجد بيانات طلاب للاستيراد.'}, 400);
      if (rows.length > 500) return json({error: 'الحد الأقصى للاستيراد في الدفعة الواحدة هو 500 طالب.'}, 400);

      const allGroupsRes = await db
        .prepare(`SELECT id, name FROM groups WHERE tenant_id = ? AND status = 'active'`)
        .bind(tenantId)
        .all<{id: number; name: string}>();
      const groupNameMap = new Map(allGroupsRes.results.map((g) => [g.name.trim().toLowerCase(), g.id]));
      let imported = 0;
      const errors: Array<{row: number; reason: string}> = [];

      for (let idx = 0; idx < rows.length; idx++) {
        const raw = rows[idx];
        const rowNum = idx + 2;
        const fullName = cleanText(raw.full_name ?? raw['الاسم الكامل'] ?? raw['الاسم'], 140);
        const phone = normalizePhone(raw.phone ?? raw['رقم الهاتف'] ?? raw['الموبايل']);
        const parentPhone = normalizePhone(raw.parent_phone ?? raw['هاتف ولي الأمر'] ?? raw['رقم ولي الأمر']);
        const stage = cleanText(raw.stage ?? raw['المرحلة'] ?? 'الثانوية', 80) || 'الثانوية';
        const grade = cleanText(raw.grade ?? raw['الصف'] ?? 'الأول الثانوي', 80) || 'الأول الثانوي';
        const schoolName = cleanText(raw.school_name ?? raw['المدرسة'] ?? '', 140);
        const address = cleanText(raw.address ?? raw['العنوان'] ?? '', 200);
        const groupName = cleanText(raw.group_name ?? raw['المجموعة'] ?? '', 120);

        if (fullName.length < 3) {
          errors.push({row: rowNum, reason: 'الاسم غير مكتمل'});
          continue;
        }
        if (!isValidPhone(phone)) {
          errors.push({row: rowNum, reason: `رقم هاتف غير صحيح (${phone || 'فارغ'})`});
          continue;
        }
        const safeParent = isValidPhone(parentPhone) ? parentPhone : phone;
        const dup = await db.prepare('SELECT id FROM students WHERE phone = ?').bind(phone).first();
        if (dup) {
          errors.push({row: rowNum, reason: `رقم الهاتف مسجل مسبقاً (${phone})`});
          continue;
        }

        const studentCode = await nextD1Code(db, 'student');
        const qrToken = generateQrToken();
        const passHash = await hashPasswordWeb(phone);
        const ins = await db
          .prepare(
            `INSERT INTO students (tenant_id, student_code, qr_token, full_name, phone, parent_phone, stage, grade, school_name, address, status, consent_accepted, approved_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', 1, datetime('now'))`
          )
          .bind(tenantId, studentCode, qrToken, fullName, phone, safeParent, stage, grade, schoolName, address)
          .run();
        const studentId = ins.meta.last_row_id;

        const batchStmts: D1PreparedStatement[] = [
          db
            .prepare(`INSERT INTO users (tenant_id, username, full_name, phone, password_hash, role, student_id, status) VALUES (?, ?, ?, ?, ?, 'student', ?, 'active')`)
            .bind(tenantId, studentCode, fullName, phone, passHash, studentId),
        ];
        if (groupName) {
          const matchedGid = groupNameMap.get(groupName.toLowerCase());
          if (matchedGid) {
            batchStmts.push(
              db
                .prepare(`INSERT OR IGNORE INTO student_groups (tenant_id, student_id, group_id, status) VALUES (?, ?, ?, 'active')`)
                .bind(tenantId, studentId, matchedGid)
            );
          }
        }
        await db.batch(batchStmts);
        imported++;
      }

      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: 'IMPORT_STUDENTS_EXCEL',
        entityType: 'student',
        details: {imported, errorCount: errors.length},
        ipAddress: ip,
      });
      return json({imported, errors, message: `تم استيراد ${imported} طالب بنجاح.`});
    }

    if ((m = path.match(/^\/students\/(\d+)$/)) && method === 'GET') {
      const studentId = Number(m[1]);
      if (user.role === 'student' && user.student_id !== studentId) {
        return json({error: 'لا يمكنك الاطلاع على بيانات طالب آخر.'}, 403);
      }
      if (user.role === 'teacher' && user.teacher_id != null) {
        const assigned = await db
          .prepare(`SELECT 1 FROM student_groups sg JOIN groups g ON g.id = sg.group_id AND g.tenant_id = ? WHERE sg.tenant_id = ? AND sg.student_id = ? AND g.teacher_id = ? LIMIT 1`)
          .bind(tenantId, tenantId, studentId, user.teacher_id)
          .first();
        if (!assigned) return json({error: 'هذا الطالب غير مسجل في مجموعاتك.'}, 403);
      }
      const detail = await getStudentFullDetails(db, studentId, tenantId);
      if (!detail) return json({error: 'الطالب غير موجود.'}, 404);
      return json(detail);
    }

    if ((m = path.match(/^\/students\/(\d+)$/)) && method === 'PUT') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const studentId = Number(m[1]);
      const existing = await db
        .prepare('SELECT * FROM students WHERE id = ? AND tenant_id = ?')
        .bind(studentId, tenantId)
        .first<Record<string, unknown>>();
      if (!existing) return json({error: 'الطالب غير موجود.'}, 404);

      const body = await readJsonBody(request);
      const fullName = cleanText(body.full_name ?? existing.full_name, 140);
      const phone = normalizePhone(body.phone ?? existing.phone);
      const parentPhone = normalizePhone(body.parent_phone ?? existing.parent_phone);
      const stage = cleanText(body.stage ?? existing.stage, 80);
      const grade = cleanText(body.grade ?? existing.grade, 80);
      const schoolName = cleanText(body.school_name ?? existing.school_name, 140);
      const address = cleanText(body.address ?? existing.address, 200);
      const notes = cleanText(body.notes ?? existing.notes, 400);
      const customFee =
        body.custom_monthly_fee === '' || body.custom_monthly_fee === null
          ? null
          : body.custom_monthly_fee !== undefined
            ? parsePositiveNumber(body.custom_monthly_fee)
            : (existing.custom_monthly_fee as number | null);
      const newPassword = typeof body.new_password === 'string' ? body.new_password.trim() : '';

      if (!isValidPhone(phone) || !isValidPhone(parentPhone)) return json({error: 'رقم الهاتف غير صحيح.'}, 400);
      let photoData = String(existing.photo_data || '');
      if (body.photo_data !== undefined) {
        try {
          photoData = validatePhotoDataUrl(body.photo_data);
        } catch (e: unknown) {
          return json({error: e instanceof Error ? e.message : 'صورة غير صالحة.'}, 400);
        }
      }

      const dup = await db
        .prepare('SELECT student_code, tenant_id FROM students WHERE phone = ? AND id != ?')
        .bind(phone, studentId)
        .first<{student_code: string; tenant_id: string | number}>();
      if (dup) {
        return json(
          {
            error:
              normalizeTenantId(dup.tenant_id, caps.defaultTenantId) === tenantId
                ? `رقم الهاتف مستخدم بالفعل للطالب ${dup.student_code}.`
                : 'رقم الهاتف مستخدم مسبقاً في المنصة.',
          },
          409
        );
      }

      const stmts: D1PreparedStatement[] = [
        db
          .prepare(
            `UPDATE students SET full_name = ?, phone = ?, parent_phone = ?, stage = ?, grade = ?,
              school_name = ?, address = ?, photo_data = ?, custom_monthly_fee = ?, notes = ?, updated_at = datetime('now')
             WHERE id = ? AND tenant_id = ?`
          )
          .bind(fullName, phone, parentPhone, stage, grade, schoolName, address, photoData, customFee, notes, studentId, tenantId),
        db
          .prepare(`UPDATE users SET full_name = ?, phone = ?, updated_at = datetime('now') WHERE student_id = ? AND tenant_id = ? AND role = 'student'`)
          .bind(fullName, phone, studentId, tenantId),
      ];
      if (newPassword.length > 0 && newPassword.length < 6) {
        return json({error: 'كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.'}, 400);
      }
      let passwordResetDone = false;
      if (newPassword.length >= 6) {
        const passHash = await hashPasswordWeb(newPassword);
        stmts.push(
          db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE student_id = ? AND tenant_id = ? AND role = 'student'`).bind(passHash, studentId, tenantId),
          db.prepare(`DELETE FROM sessions WHERE tenant_id = ? AND user_id IN (SELECT id FROM users WHERE student_id = ? AND tenant_id = ? AND role = 'student')`).bind(tenantId, studentId, tenantId)
        );
        passwordResetDone = true;
      }
      if (Array.isArray(body.group_ids)) {
        const desiredIds = new Set<number>(body.group_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0));
        const currentRows = await db
          .prepare('SELECT group_id FROM student_groups WHERE student_id = ? AND tenant_id = ?')
          .bind(studentId, tenantId)
          .all<{group_id: number}>();
        for (const r of currentRows.results) {
          if (!desiredIds.has(r.group_id)) {
            stmts.push(
              db
                .prepare(`UPDATE student_groups SET status = 'inactive' WHERE student_id = ? AND group_id = ? AND tenant_id = ?`)
                .bind(studentId, r.group_id, tenantId)
            );
          }
        }
        for (const gid of desiredIds) {
          const validG = await db.prepare('SELECT id FROM groups WHERE id = ? AND tenant_id = ?').bind(gid, tenantId).first();
          if (!validG) continue;
          stmts.push(
            db
              .prepare(`INSERT INTO student_groups (tenant_id, student_id, group_id, status) VALUES (?, ?, ?, 'active') ON CONFLICT(student_id, group_id) DO UPDATE SET status = 'active'`)
              .bind(tenantId, studentId, gid)
          );
        }
      }
      await db.batch(stmts);
      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: passwordResetDone ? 'ADMIN_RESET_STUDENT_PASSWORD' : 'UPDATE_STUDENT',
        entityType: 'student',
        entityId: studentId,
        details: {fullName, phone, passwordReset: passwordResetDone, sessionsInvalidated: passwordResetDone},
        ipAddress: ip,
      });
      return json({
        success: true,
        message: passwordResetDone
          ? 'تم تحديث بيانات الطالب وإعادة تعيين كلمة المرور وإنهاء جلساته السابقة.'
          : 'تم تحديث بيانات الطالب بنجاح.',
      });
    }

    if ((m = path.match(/^\/students\/(\d+)\/reset-password$/)) && method === 'POST') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const studentId = Number(m[1]);
      const body = await readJsonBody(request);
      const newPassword = typeof body.new_password === 'string' ? body.new_password.trim() : '';
      if (newPassword.length < 6) {
        return json({error: 'كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.'}, 400);
      }

      const student = await db
        .prepare('SELECT id, student_code, full_name, phone, status FROM students WHERE id = ? AND tenant_id = ?')
        .bind(studentId, tenantId)
        .first<{id: number; student_code: string; full_name: string; phone: string; status: string}>();
      if (!student) return json({error: 'الطالب غير موجود.'}, 404);
      if (student.status === 'rejected' || student.status === 'archived') {
        return json({error: 'لا يمكن إعادة تعيين كلمة مرور لطالب مرفوض أو مؤرشف.'}, 400);
      }

      const passHash = await hashPasswordWeb(newPassword);
      const linkedUser = await db
        .prepare(`SELECT id FROM users WHERE student_id = ? AND tenant_id = ? AND role = 'student' LIMIT 1`)
        .bind(studentId, tenantId)
        .first<{id: number}>();

      let targetUserId: number;
      if (linkedUser) {
        targetUserId = linkedUser.id;
        await db.batch([
          db
            .prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`)
            .bind(passHash, targetUserId, tenantId),
          db.prepare(`DELETE FROM sessions WHERE user_id = ? AND tenant_id = ?`).bind(targetUserId, tenantId),
        ]);
      } else if (student.status === 'approved') {
        const ins = await db
          .prepare(
            `INSERT INTO users (tenant_id, username, full_name, phone, password_hash, role, student_id, status)
             VALUES (?, ?, ?, ?, ?, 'student', ?, 'active')`
          )
          .bind(tenantId, student.student_code.toLowerCase(), student.full_name, student.phone, passHash, student.id)
          .run();
        targetUserId = Number(ins.meta.last_row_id);
      } else {
        return json({error: 'حساب الطالب ما زال قيد المراجعة ولم يُعتمد بعد.'}, 400);
      }

      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: 'ADMIN_RESET_STUDENT_PASSWORD',
        entityType: 'student',
        entityId: studentId,
        details: {studentCode: student.student_code, studentUserId: targetUserId, sessionsInvalidated: true},
        ipAddress: ip,
      });

      return json({
        success: true,
        message: `تم إعادة تعيين كلمة مرور الطالب (${student.student_code}) بنجاح وإنهاء جلساته السابقة.`,
      });
    }

    if ((m = path.match(/^\/students\/(\d+)\/archive$/)) && method === 'POST') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const studentId = Number(m[1]);
      const exists = await db.prepare('SELECT id FROM students WHERE id = ? AND tenant_id = ?').bind(studentId, tenantId).first();
      if (!exists) return json({error: 'الطالب غير موجود.'}, 404);
      await db.batch([
        db.prepare(`UPDATE students SET status = 'archived', updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`).bind(studentId, tenantId),
        db.prepare(`UPDATE users SET status = 'inactive', updated_at = datetime('now') WHERE student_id = ? AND tenant_id = ? AND role = 'student'`).bind(studentId, tenantId),
      ]);
      await writeAuditLog(db, {tenantId, userId: user.id, action: 'ARCHIVE_STUDENT', entityType: 'student', entityId: studentId, ipAddress: ip});
      return json({success: true, message: 'تم أرشفة الطالب مع الحفاظ على رقمه التعريفي وسجلاته التاريخية.'});
    }

    if ((m = path.match(/^\/students\/(\d+)\/restore$/)) && method === 'POST') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const studentId = Number(m[1]);
      const exists = await db.prepare('SELECT id FROM students WHERE id = ? AND tenant_id = ?').bind(studentId, tenantId).first();
      if (!exists) return json({error: 'الطالب غير موجود.'}, 404);
      await db.batch([
        db.prepare(`UPDATE students SET status = 'approved', updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`).bind(studentId, tenantId),
        db.prepare(`UPDATE users SET status = 'active', updated_at = datetime('now') WHERE student_id = ? AND tenant_id = ? AND role = 'student'`).bind(studentId, tenantId),
      ]);
      await writeAuditLog(db, {tenantId, userId: user.id, action: 'RESTORE_STUDENT', entityType: 'student', entityId: studentId, ipAddress: ip});
      return json({success: true, message: 'تم استعادة حساب الطالب وتفعيله بنجاح.'});
    }

    // =======================================================================
    // 6. TEACHERS MANAGEMENT (TENANT-SCOPED)
    // =======================================================================
    if (path === '/teachers' && method === 'GET') {
      if (!hasRole(user, ['admin', 'teacher', 'accountant', 'attendance_operator'])) return json({error: 'غير مصرح.'}, 403);
      const currentMonth = getCurrentBillingMonth();
      const includeArchived = url.searchParams.get('include_archived') === '1';
      let where = includeArchived ? 'WHERE t.tenant_id = ?' : "WHERE t.tenant_id = ? AND t.status = 'active'";
      const params: unknown[] = [currentMonth, currentMonth, tenantId];
      if (user.role === 'teacher' && user.teacher_id != null) {
        where += ' AND t.id = ?';
        params.push(user.teacher_id);
      }
      const rows = await db
        .prepare(
          `SELECT t.*,
                  (SELECT COUNT(*) FROM groups g WHERE g.teacher_id = t.id AND g.tenant_id = t.tenant_id AND g.status = 'active') as group_count,
                  (SELECT COUNT(DISTINCT sg.student_id) FROM student_groups sg JOIN groups g ON g.id = sg.group_id AND g.tenant_id = t.tenant_id JOIN students s ON s.id = sg.student_id AND s.tenant_id = t.tenant_id WHERE sg.tenant_id = t.tenant_id AND g.teacher_id = t.id AND sg.status = 'active' AND s.status = 'approved') as student_count,
                  (SELECT COUNT(*) FROM attendance a JOIN groups g ON g.id = a.group_id AND g.tenant_id = t.tenant_id WHERE a.tenant_id = t.tenant_id AND g.teacher_id = t.id AND substr(a.session_date, 1, 7) = ?) as monthly_attendance,
                  (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.teacher_id = t.id AND p.tenant_id = t.tenant_id AND p.billing_month = ? AND p.is_reversed = 0) as monthly_revenue
           FROM teachers t ${where} ORDER BY t.id DESC`
        )
        .bind(...params)
        .all();
      return json({teachers: rows.results});
    }

    if (path === '/teachers' && method === 'POST') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const body = await readJsonBody(request);
      const fullName = cleanText(body.full_name, 140);
      const phone = normalizePhone(body.phone);
      const subject = cleanText(body.subject, 100);
      const notes = cleanText(body.notes, 300);
      const createAccount = Boolean(body.create_account);
      const username = cleanText(body.username, 80).toLowerCase();
      const password = typeof body.password === 'string' ? body.password : '';

      if (fullName.length < 3) return json({error: 'يرجى إدخال اسم المعلم الكامل.'}, 400);
      if (!isValidPhone(phone)) return json({error: 'يرجى إدخال رقم هاتف معلم صحيح.'}, 400);
      if (await db.prepare('SELECT id FROM teachers WHERE phone = ?').bind(phone).first()) {
        return json({error: 'رقم هاتف المعلم مسجل بالفعل.'}, 409);
      }
      if (createAccount) {
        if (!username || password.length < 6) {
          return json({error: 'لإنشاء حساب دخول للمعلم، يرجى إدخال اسم مستخدم وكلمة مرور (6 أحرف على الأقل).'}, 400);
        }
        if (await db.prepare('SELECT id FROM users WHERE LOWER(username) = ?').bind(username).first()) {
          return json({error: 'اسم المستخدم محجوز بالفعل.'}, 409);
        }
      }

      const code = await nextD1Code(db, 'teacher');
      const ins = await db
        .prepare(`INSERT INTO teachers (tenant_id, teacher_code, full_name, phone, subject, status, notes) VALUES (?, ?, ?, ?, ?, 'active', ?)`)
        .bind(tenantId, code, fullName, phone, subject, notes)
        .run();
      const teacherId = ins.meta.last_row_id;
      if (createAccount) {
        const passHash = await hashPasswordWeb(password);
        await db
          .prepare(`INSERT INTO users (tenant_id, username, full_name, phone, password_hash, role, teacher_id, status) VALUES (?, ?, ?, ?, ?, 'teacher', ?, 'active')`)
          .bind(tenantId, username, fullName, phone, passHash, teacherId)
          .run();
      }
      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: 'CREATE_TEACHER',
        entityType: 'teacher',
        entityId: teacherId,
        details: {code, fullName, subject},
        ipAddress: ip,
      });
      return json({teacher: {id: teacherId, teacher_code: code}, message: 'تم إضافة المعلم بنجاح.'}, 201);
    }

    if ((m = path.match(/^\/teachers\/(\d+)$/)) && method === 'PUT') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const teacherId = Number(m[1]);
      const existing = await db
        .prepare('SELECT * FROM teachers WHERE id = ? AND tenant_id = ?')
        .bind(teacherId, tenantId)
        .first<Record<string, unknown>>();
      if (!existing) return json({error: 'المعلم غير موجود.'}, 404);
      const body = await readJsonBody(request);
      const fullName = cleanText(body.full_name ?? existing.full_name, 140);
      const phone = normalizePhone(body.phone ?? existing.phone);
      const subject = cleanText(body.subject ?? existing.subject, 100);
      const notes = cleanText(body.notes ?? existing.notes, 300);
      if (!isValidPhone(phone)) return json({error: 'رقم الهاتف غير صحيح.'}, 400);
      if (await db.prepare('SELECT id FROM teachers WHERE phone = ? AND id != ?').bind(phone, teacherId).first()) {
        return json({error: 'رقم الهاتف مستخدم لمعلم آخر.'}, 409);
      }
      await db
        .prepare(`UPDATE teachers SET full_name = ?, phone = ?, subject = ?, notes = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`)
        .bind(fullName, phone, subject, notes, teacherId, tenantId)
        .run();
      await writeAuditLog(db, {tenantId, userId: user.id, action: 'UPDATE_TEACHER', entityType: 'teacher', entityId: teacherId, details: {fullName, phone, subject}, ipAddress: ip});
      return json({success: true, message: 'تم تحديث بيانات المعلم.'});
    }

    if ((m = path.match(/^\/teachers\/(\d+)\/archive$/)) && method === 'POST') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const teacherId = Number(m[1]);
      const exists = await db.prepare('SELECT id FROM teachers WHERE id = ? AND tenant_id = ?').bind(teacherId, tenantId).first();
      if (!exists) return json({error: 'المعلم غير موجود.'}, 404);
      const body = await readJsonBody(request);
      const targetStatus = body.status === 'active' ? 'active' : 'archived';
      await db.prepare(`UPDATE teachers SET status = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`).bind(targetStatus, teacherId, tenantId).run();
      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: targetStatus === 'archived' ? 'ARCHIVE_TEACHER' : 'RESTORE_TEACHER',
        entityType: 'teacher',
        entityId: teacherId,
        ipAddress: ip,
      });
      return json({success: true, message: targetStatus === 'archived' ? 'تم أرشفة المعلم.' : 'تم تفعيل المعلم.'});
    }

    if ((m = path.match(/^\/teachers\/(\d+)\/report$/)) && method === 'GET') {
      if (!hasRole(user, ['admin', 'accountant', 'teacher'])) return json({error: 'غير مصرح.'}, 403);
      const teacherId = Number(m[1]);
      if (user.role === 'teacher' && user.teacher_id !== teacherId) {
        return json({error: 'لا يمكنك الاطلاع على تقارير معلم آخر.'}, 403);
      }
      const qMonth = url.searchParams.get('billing_month');
      const billingMonth = isValidBillingMonth(qMonth) ? qMonth : getCurrentBillingMonth();
      const teacher = await db.prepare('SELECT * FROM teachers WHERE id = ? AND tenant_id = ?').bind(teacherId, tenantId).first();
      if (!teacher) return json({error: 'المعلم غير موجود.'}, 404);

      const [groupsRes, studentsRes] = await Promise.all([
        db
          .prepare(
            `SELECT g.*,
                    (SELECT COUNT(*) FROM student_groups sg WHERE sg.group_id = g.id AND sg.tenant_id = g.tenant_id AND sg.status = 'active') as student_count,
                    (SELECT COUNT(*) FROM attendance a WHERE a.group_id = g.id AND a.tenant_id = g.tenant_id AND substr(a.session_date, 1, 7) = ?) as attendance_count,
                    (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.group_id = g.id AND p.tenant_id = g.tenant_id AND p.billing_month = ? AND p.is_reversed = 0) as collected_amount,
                    (SELECT COALESCE(SUM(mf.remaining_amount), 0) FROM monthly_fees mf WHERE mf.group_id = g.id AND mf.tenant_id = g.tenant_id AND mf.billing_month = ? AND mf.status IN ('unpaid', 'partial')) as remaining_amount
             FROM groups g WHERE g.teacher_id = ? AND g.tenant_id = ?`
          )
          .bind(billingMonth, billingMonth, billingMonth, teacherId, tenantId)
          .all(),
        db
          .prepare(
            `SELECT DISTINCT s.id, s.student_code, s.full_name, s.phone, s.stage, s.grade, g.name as group_name
             FROM student_groups sg
             JOIN groups g ON g.id = sg.group_id AND g.tenant_id = ?
             JOIN students s ON s.id = sg.student_id AND s.tenant_id = ?
             WHERE sg.tenant_id = ? AND g.teacher_id = ? AND sg.status = 'active' AND s.status = 'approved'
             ORDER BY s.full_name ASC`
          )
          .bind(tenantId, tenantId, tenantId, teacherId)
          .all(),
      ]);
      return json({teacher, billingMonth, groups: groupsRes.results, students: studentsRes.results});
    }

    // =======================================================================
    // 7. GROUPS MANAGEMENT (TENANT-SCOPED)
    // =======================================================================
    if (path === '/groups' && method === 'GET') {
      if (!hasRole(user, ['admin', 'teacher', 'accountant', 'attendance_operator'])) return json({error: 'غير مصرح.'}, 403);
      const includeArchived = url.searchParams.get('include_archived') === '1';
      let where = includeArchived ? 'WHERE g.tenant_id = ?' : "WHERE g.tenant_id = ? AND g.status != 'archived'";
      const params: unknown[] = [tenantId, tenantId];
      if (user.role === 'teacher' && user.teacher_id != null) {
        where += ' AND g.teacher_id = ?';
        params.push(user.teacher_id);
      }
      const rows = await db
        .prepare(
          `SELECT g.*, t.full_name as teacher_name, t.teacher_code,
                  (SELECT COUNT(*) FROM student_groups sg JOIN students s ON s.id = sg.student_id AND s.tenant_id = g.tenant_id
                   WHERE sg.group_id = g.id AND sg.tenant_id = g.tenant_id AND sg.status = 'active' AND s.status = 'approved') as enrolled_count
           FROM groups g JOIN teachers t ON t.id = g.teacher_id AND t.tenant_id = ? ${where} ORDER BY g.id DESC`
        )
        .bind(...params)
        .all();
      return json({groups: rows.results});
    }

    if (path === '/groups' && method === 'POST') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const body = await readJsonBody(request);
      const name = cleanText(body.name, 140);
      const teacherId = Number(body.teacher_id);
      const stage = cleanText(body.stage, 80);
      const grade = cleanText(body.grade, 80);
      const daysOfWeek = cleanText(body.days_of_week, 140);
      const startTime = cleanText(body.start_time, 20);
      const endTime = cleanText(body.end_time, 20);
      const monthlyFee = parsePositiveNumber(body.monthly_fee, 300);
      const maxCapacity = Math.max(1, Math.floor(Number(body.max_capacity) || 30));

      if (!name || !teacherId || !stage || !grade || !daysOfWeek || !startTime || !endTime) {
        return json({error: 'يرجى استكمال جميع حقول المجموعة المطلوبة.'}, 400);
      }
      if (!(await db.prepare('SELECT id FROM teachers WHERE id = ? AND tenant_id = ?').bind(teacherId, tenantId).first())) {
        return json({error: 'المعلم المحدد غير موجود.'}, 404);
      }
      const ins = await db
        .prepare(
          `INSERT INTO groups (tenant_id, name, teacher_id, stage, grade, days_of_week, start_time, end_time, monthly_fee, max_capacity, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`
        )
        .bind(tenantId, name, teacherId, stage, grade, daysOfWeek, startTime, endTime, monthlyFee, maxCapacity)
        .run();
      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: 'CREATE_GROUP',
        entityType: 'group',
        entityId: ins.meta.last_row_id,
        details: {name, teacherId, monthlyFee},
        ipAddress: ip,
      });
      return json({id: ins.meta.last_row_id, message: 'تم إنشاء المجموعة بنجاح.'}, 201);
    }

    if ((m = path.match(/^\/groups\/(\d+)$/)) && method === 'PUT') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const groupId = Number(m[1]);
      const existing = await db.prepare('SELECT * FROM groups WHERE id = ? AND tenant_id = ?').bind(groupId, tenantId).first<Record<string, unknown>>();
      if (!existing) return json({error: 'المجموعة غير موجودة.'}, 404);
      const body = await readJsonBody(request);
      const name = cleanText(body.name ?? existing.name, 140);
      const teacherId = Number(body.teacher_id ?? existing.teacher_id);
      const stage = cleanText(body.stage ?? existing.stage, 80);
      const grade = cleanText(body.grade ?? existing.grade, 80);
      const daysOfWeek = cleanText(body.days_of_week ?? existing.days_of_week, 140);
      const startTime = cleanText(body.start_time ?? existing.start_time, 20);
      const endTime = cleanText(body.end_time ?? existing.end_time, 20);
      const monthlyFee = parsePositiveNumber(body.monthly_fee ?? existing.monthly_fee, 0);
      const maxCapacity = Math.max(1, Math.floor(Number(body.max_capacity ?? existing.max_capacity) || 30));
      const status = ['active', 'inactive', 'archived'].includes(String(body.status)) ? String(body.status) : String(existing.status);

      if (!(await db.prepare('SELECT id FROM teachers WHERE id = ? AND tenant_id = ?').bind(teacherId, tenantId).first())) {
        return json({error: 'المعلم المحدد غير موجود.'}, 404);
      }

      await db
        .prepare(
          `UPDATE groups SET name = ?, teacher_id = ?, stage = ?, grade = ?, days_of_week = ?,
            start_time = ?, end_time = ?, monthly_fee = ?, max_capacity = ?, status = ?, updated_at = datetime('now')
           WHERE id = ? AND tenant_id = ?`
        )
        .bind(name, teacherId, stage, grade, daysOfWeek, startTime, endTime, monthlyFee, maxCapacity, status, groupId, tenantId)
        .run();
      await writeAuditLog(db, {tenantId, userId: user.id, action: 'UPDATE_GROUP', entityType: 'group', entityId: groupId, details: {name, monthlyFee, status}, ipAddress: ip});
      return json({success: true, message: 'تم تحديث بيانات المجموعة.'});
    }

    if ((m = path.match(/^\/groups\/(\d+)\/students$/)) && method === 'GET') {
      if (!hasRole(user, ['admin', 'teacher', 'accountant', 'attendance_operator'])) return json({error: 'غير مصرح.'}, 403);
      const groupId = Number(m[1]);
      const group = await db.prepare('SELECT id, teacher_id FROM groups WHERE id = ? AND tenant_id = ?').bind(groupId, tenantId).first<{id: number; teacher_id: number}>();
      if (!group) return json({error: 'المجموعة غير موجودة.'}, 404);
      if (user.role === 'teacher' && user.teacher_id !== group.teacher_id) {
        return json({error: 'لا يمكنك الوصول لطلاب مجموعة معلم آخر.'}, 403);
      }
      const rows = await db
        .prepare(
          `SELECT s.id, s.student_code, s.full_name, s.phone, s.stage, s.grade, sg.custom_monthly_fee, sg.enrolled_at
           FROM student_groups sg JOIN students s ON s.id = sg.student_id AND s.tenant_id = ?
           WHERE sg.group_id = ? AND sg.tenant_id = ? AND sg.status = 'active' AND s.status = 'approved'
           ORDER BY s.full_name ASC`
        )
        .bind(tenantId, groupId, tenantId)
        .all();
      return json({students: rows.results});
    }

    if ((m = path.match(/^\/groups\/(\d+)\/enroll$/)) && method === 'POST') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const groupId = Number(m[1]);
      const body = await readJsonBody(request);
      const studentId = Number(body.student_id);
      const customFee =
        body.custom_monthly_fee !== '' && body.custom_monthly_fee != null
          ? parsePositiveNumber(body.custom_monthly_fee)
          : null;
      const [group, student] = await Promise.all([
        db.prepare('SELECT id, max_capacity FROM groups WHERE id = ? AND tenant_id = ?').bind(groupId, tenantId).first<{id: number; max_capacity: number}>(),
        db.prepare('SELECT id FROM students WHERE id = ? AND tenant_id = ?').bind(studentId, tenantId).first<{id: number}>(),
      ]);
      if (!group) return json({error: 'المجموعة غير موجودة.'}, 404);
      if (!student) return json({error: 'الطالب غير موجود.'}, 404);

      const enrolledRow = await db
        .prepare(`SELECT COUNT(*) as c FROM student_groups WHERE group_id = ? AND tenant_id = ? AND status = 'active'`)
        .bind(groupId, tenantId)
        .first<{c: number}>();
      const alreadyIn = await db
        .prepare(`SELECT id FROM student_groups WHERE group_id = ? AND student_id = ? AND tenant_id = ? AND status = 'active'`)
        .bind(groupId, studentId, tenantId)
        .first();
      if (!alreadyIn && (enrolledRow?.c || 0) >= group.max_capacity) {
        return json({error: 'المجموعة وصلت للحد الأقصى للسعة الاستيعابية.'}, 400);
      }
      await db
        .prepare(
          `INSERT INTO student_groups (tenant_id, student_id, group_id, custom_monthly_fee, status)
           VALUES (?, ?, ?, ?, 'active')
           ON CONFLICT(student_id, group_id) DO UPDATE SET status = 'active', custom_monthly_fee = excluded.custom_monthly_fee`
        )
        .bind(tenantId, studentId, groupId, customFee)
        .run();
      return json({success: true, message: 'تم تسكين الطالب في المجموعة بنجاح.'});
    }

    if ((m = path.match(/^\/groups\/(\d+)\/students\/(\d+)$/)) && method === 'DELETE') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      await db
        .prepare(`UPDATE student_groups SET status = 'inactive' WHERE group_id = ? AND student_id = ? AND tenant_id = ?`)
        .bind(Number(m[1]), Number(m[2]), tenantId)
        .run();
      return json({success: true, message: 'تم إلغاء تسجيل الطالب من المجموعة مع الحفاظ على السجلات التاريخية.'});
    }

    // =======================================================================
    // 8. QR ATTENDANCE SCANNER & LOGS (TENANT-SCOPED)
    // =======================================================================
    if (path === '/attendance/scan' && method === 'POST') {
      if (!hasRole(user, ['admin', 'teacher', 'attendance_operator'])) return json({error: 'غير مصرح.'}, 403);
      const body = await readJsonBody(request);
      const qrToken = cleanText(body.qr_token, 120);
      const studentCode = cleanText(body.student_code, 40).toUpperCase();
      const studentIdParam = body.student_id ? Number(body.student_id) : null;
      const groupId = Number(body.group_id);
      const sessionDate = isValidIsoDate(body.session_date) ? body.session_date : getTodayIsoDate();
      const scanMethod: 'qr' | 'manual' = body.method === 'manual' ? 'manual' : 'qr';

      if (!groupId) return json({error: 'يرجى اختيار المجموعة الدراسية قبل تسجيل الحضور.'}, 400);
      const group = await db
        .prepare(`SELECT g.*, t.full_name as teacher_name FROM groups g JOIN teachers t ON t.id = g.teacher_id AND t.tenant_id = g.tenant_id WHERE g.id = ? AND g.tenant_id = ?`)
        .bind(groupId, tenantId)
        .first<{id: number; name: string; teacher_id: number; teacher_name: string}>();
      if (!group) return json({error: 'المجموعة المختارة غير موجودة.'}, 404);
      if (user.role === 'teacher' && user.teacher_id !== group.teacher_id) {
        return json({error: 'لا يمكنك تسجيل حضور لمجموعة معلم آخر.'}, 403);
      }

      let student: Record<string, unknown> | null = null;
      if (qrToken) {
        student = await db
          .prepare('SELECT * FROM students WHERE tenant_id = ? AND (qr_token = ? OR UPPER(student_code) = ?)')
          .bind(tenantId, qrToken, qrToken.toUpperCase())
          .first();
      } else if (studentCode) {
        student = await db
          .prepare('SELECT * FROM students WHERE tenant_id = ? AND UPPER(student_code) = ?')
          .bind(tenantId, studentCode)
          .first();
      } else if (studentIdParam) {
        student = await db
          .prepare('SELECT * FROM students WHERE tenant_id = ? AND id = ?')
          .bind(tenantId, studentIdParam)
          .first();
      }
      if (!student) return json({error: 'رمز الـ QR غير مطابق لأي طالب مسجل في هذه المؤسسة.'}, 404);

      const sId = Number(student.id);
      if (student.status !== 'approved') {
        return json(
          {
            error:
              student.status === 'pending'
                ? `الطالب ${student.full_name} (${student.student_code}) ما زال بانتظار موافقة الإدارة.`
                : `حساب الطالب ${student.full_name} (${student.student_code}) غير مفعل (${student.status}).`,
          },
          403
        );
      }

      const enrollment = await db
        .prepare(`SELECT id FROM student_groups WHERE tenant_id = ? AND student_id = ? AND group_id = ? AND status = 'active'`)
        .bind(tenantId, sId, groupId)
        .first();
      if (!enrollment) {
        return json({error: `الطالب ${student.full_name} (${student.student_code}) غير مسجل في مجموعة "${group.name}".`}, 400);
      }

      const currentMonth = sessionDate.slice(0, 7);
      const [feeRow, outRow, existingAtt] = await Promise.all([
        db
          .prepare(`SELECT status, final_amount, paid_amount, remaining_amount FROM monthly_fees WHERE tenant_id = ? AND student_id = ? AND group_id = ? AND billing_month = ?`)
          .bind(tenantId, sId, groupId, currentMonth)
          .first<{status: string; remaining_amount: number}>(),
        db
          .prepare(`SELECT COALESCE(SUM(remaining_amount), 0) as total FROM monthly_fees WHERE tenant_id = ? AND student_id = ? AND status IN ('unpaid', 'partial')`)
          .bind(tenantId, sId)
          .first<{total: number}>(),
        db
          .prepare('SELECT id, scanned_at FROM attendance WHERE tenant_id = ? AND student_id = ? AND group_id = ? AND session_date = ?')
          .bind(tenantId, sId, groupId, sessionDate)
          .first<{id: number; scanned_at: string}>(),
      ]);

      const studentPayload = {
        id: sId,
        student_code: student.student_code,
        full_name: student.full_name,
        photo_data: student.photo_data,
        stage: student.stage,
        grade: student.grade,
        group_name: group.name,
        teacher_name: group.teacher_name,
        subscription_status: feeRow?.status || 'unbilled',
        month_remaining: feeRow?.remaining_amount ?? 0,
        total_outstanding: outRow?.total || 0,
      };

      if (existingAtt) {
        return json(
          {
            error: `تم تسجيل حضور الطالب ${student.full_name} بالفعل في هذه المجموعة بتاريخ ${sessionDate}.`,
            duplicate: true,
            scanned_at: existingAtt.scanned_at,
            student: studentPayload,
          },
          409
        );
      }

      const scannedAt = new Date().toISOString();
      const ins = await db
        .prepare(`INSERT INTO attendance (tenant_id, student_id, group_id, session_date, scanned_at, method, recorded_by) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .bind(tenantId, sId, groupId, sessionDate, scannedAt, scanMethod, user.id)
        .run();

      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: 'RECORD_ATTENDANCE',
        entityType: 'attendance',
        entityId: ins.meta.last_row_id,
        details: {studentId: sId, groupId, sessionDate, method: scanMethod},
        ipAddress: ip,
      });

      return json(
        {
          success: true,
          message: `تم تسجيل حضور ${student.full_name} بنجاح.`,
          attendance_id: ins.meta.last_row_id,
          session_date: sessionDate,
          scanned_at: scannedAt,
          student: studentPayload,
        },
        201
      );
    }

    if (path === '/attendance' && method === 'GET') {
      if (!hasRole(user, ['admin', 'teacher', 'attendance_operator'])) return json({error: 'غير مصرح.'}, 403);
      const qDate = url.searchParams.get('date');
      const date = isValidIsoDate(qDate) ? qDate : '';
      const groupId = url.searchParams.get('group_id') ? Number(url.searchParams.get('group_id')) : null;
      const search = cleanText(url.searchParams.get('search'), 100);
      const conditions: string[] = ['a.tenant_id = ?'];
      const params: unknown[] = [tenantId, tenantId, tenantId, tenantId];

      if (date) {
        conditions.push('a.session_date = ?');
        params.push(date);
      }
      if (groupId) {
        conditions.push('a.group_id = ?');
        params.push(groupId);
      }
      if (search) {
        conditions.push('(s.full_name LIKE ? OR s.student_code LIKE ?)');
        params.push(`%${search}%`, `%${search.toUpperCase()}%`);
      }
      if (user.role === 'teacher' && user.teacher_id != null) {
        conditions.push('g.teacher_id = ?');
        params.push(user.teacher_id);
      }
      const whereSql = `WHERE ${conditions.join(' AND ')}`;
      const rows = await db
        .prepare(
          `SELECT a.id, a.session_date, a.scanned_at, a.method, a.notes,
                  s.id as student_id, s.student_code, s.full_name as student_name,
                  g.id as group_id, g.name as group_name, t.full_name as teacher_name, u.full_name as recorded_by_name
           FROM attendance a
           JOIN students s ON s.id = a.student_id AND s.tenant_id = ?
           JOIN groups g ON g.id = a.group_id AND g.tenant_id = ?
           JOIN teachers t ON t.id = g.teacher_id AND t.tenant_id = ?
           LEFT JOIN users u ON u.id = a.recorded_by
           ${whereSql}
           ORDER BY a.session_date DESC, a.scanned_at DESC LIMIT 300`
        )
        .bind(...params)
        .all();
      return json({records: rows.results});
    }

    // =======================================================================
    // 9. MONTHLY SUBSCRIPTIONS (TENANT-SCOPED)
    // =======================================================================
    if (path === '/subscriptions/lookup' && method === 'GET') {
      if (!hasRole(user, ['admin', 'accountant'])) return json({error: 'غير مصرح.'}, 403);
      const qrToken = cleanText(url.searchParams.get('qr_token'), 120);
      const studentCode = cleanText(url.searchParams.get('student_code'), 60).toUpperCase();
      const studentIdParam = url.searchParams.get('student_id') ? Number(url.searchParams.get('student_id')) : null;
      const ensureCurrentMonth =
        url.searchParams.get('ensure_current_month') === '1' ||
        url.searchParams.get('ensure_current_month') === 'true';

      if (!qrToken && !studentCode && !studentIdParam) {
        return json({error: 'يرجى مسح رمز الـ QR أو إدخال كود الطالب.'}, 400);
      }

      type LookupStudent = {
        id: number;
        student_code: string;
        full_name: string;
        phone: string;
        parent_phone: string;
        stage: string;
        grade: string;
        school_name: string;
        address: string;
        photo_data: string;
        status: string;
        custom_monthly_fee: number | null;
        notes: string;
        created_at: string;
        approved_at: string | null;
      };

      let studentRow: LookupStudent | null = null;
      if (studentIdParam && Number.isFinite(studentIdParam)) {
        studentRow = await db
          .prepare(
            `SELECT id, student_code, full_name, phone, parent_phone, stage, grade, school_name, address,
                    photo_data, status, custom_monthly_fee, notes, created_at, approved_at
             FROM students WHERE id = ? AND tenant_id = ?`
          )
          .bind(studentIdParam, tenantId)
          .first<LookupStudent>();
      } else if (qrToken) {
        studentRow = await db
          .prepare(
            `SELECT id, student_code, full_name, phone, parent_phone, stage, grade, school_name, address,
                    photo_data, status, custom_monthly_fee, notes, created_at, approved_at
             FROM students WHERE tenant_id = ? AND (qr_token = ? OR UPPER(student_code) = ?)`
          )
          .bind(tenantId, qrToken, qrToken.toUpperCase())
          .first<LookupStudent>();
      } else if (studentCode) {
        studentRow = await db
          .prepare(
            `SELECT id, student_code, full_name, phone, parent_phone, stage, grade, school_name, address,
                    photo_data, status, custom_monthly_fee, notes, created_at, approved_at
             FROM students WHERE tenant_id = ? AND UPPER(student_code) = ?`
          )
          .bind(tenantId, studentCode)
          .first<LookupStudent>();
      }

      if (!studentRow) {
        return json({error: 'لم يتم العثور على طالب مطابق لرمز الـ QR أو الكود المدخل.'}, 404);
      }
      if (studentRow.status === 'archived' || studentRow.status === 'rejected') {
        return json({error: 'حساب هذا الطالب غير نشط (مؤرشف أو مرفوض) ولا يمكن تحصيل اشتراكات له.'}, 400);
      }

      const currentMonth = getCurrentBillingMonth();
      const groupsRes = await db
        .prepare(
          `SELECT sg.id as enrollment_id, sg.group_id, sg.custom_monthly_fee, sg.enrolled_at,
                  g.name as group_name, g.days_of_week, g.start_time, g.end_time, g.monthly_fee, g.status as group_status,
                  t.id as teacher_id, t.full_name as teacher_name, t.subject
           FROM student_groups sg
           JOIN groups g ON g.id = sg.group_id AND g.tenant_id = ?
           JOIN teachers t ON t.id = g.teacher_id AND t.tenant_id = ?
           WHERE sg.student_id = ? AND sg.tenant_id = ? AND sg.status = 'active' AND g.status != 'archived'
           ORDER BY g.name ASC`
        )
        .bind(tenantId, tenantId, studentRow.id, tenantId)
        .all<{
          enrollment_id: number;
          group_id: number;
          custom_monthly_fee: number | null;
          enrolled_at: string;
          group_name: string;
          days_of_week: string;
          start_time: string;
          end_time: string;
          monthly_fee: number;
          group_status: string;
          teacher_id: number;
          teacher_name: string;
          subject: string;
        }>();

      if (ensureCurrentMonth && studentRow.status === 'approved' && groupsRes.results.length > 0) {
        const defaultFee = parsePositiveNumber(await getSetting(db, 'default_monthly_fee', '300', tenantId), 300);
        const stmts: D1PreparedStatement[] = [];
        for (const g of groupsRes.results) {
          if (g.group_status !== 'active') continue;
          const baseAmount = g.custom_monthly_fee ?? studentRow.custom_monthly_fee ?? g.monthly_fee ?? defaultFee;
          const calc = recalculateMonthlyFeeStatus(baseAmount, 0, 0, 0);
          stmts.push(
            db
              .prepare(
                `INSERT OR IGNORE INTO monthly_fees (
                  tenant_id, student_id, group_id, billing_month, base_amount, discount_amount,
                  final_amount, paid_amount, remaining_amount, is_exempt, status
                ) VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?, 0, ?)`
              )
              .bind(tenantId, studentRow.id, g.group_id, currentMonth, baseAmount, calc.final_amount, calc.remaining_amount, calc.status)
          );
        }
        if (stmts.length > 0) await db.batch(stmts);
      }

      const [subsRes, paysRes, totals] = await Promise.all([
        db
          .prepare(
            `SELECT mf.*, s.student_code, s.full_name as student_name, s.phone as student_phone,
                    g.name as group_name, g.teacher_id, t.full_name as teacher_name
             FROM monthly_fees mf
             JOIN students s ON s.id = mf.student_id AND s.tenant_id = ?
             JOIN groups g ON g.id = mf.group_id AND g.tenant_id = ?
             JOIN teachers t ON t.id = g.teacher_id AND t.tenant_id = ?
             WHERE mf.student_id = ? AND mf.tenant_id = ?
             ORDER BY
               CASE WHEN mf.status IN ('unpaid', 'partial') THEN 0 ELSE 1 END ASC,
               mf.billing_month DESC,
               g.name ASC`
          )
          .bind(tenantId, tenantId, tenantId, studentRow.id, tenantId)
          .all(),
        db
          .prepare(
            `SELECT p.*, s.student_code, s.full_name as student_name,
                    g.name as group_name, t.full_name as teacher_name, u.full_name as recorded_by_name,
                    pr.reversal_number, pr.reason as reversal_reason, pr.created_at as reversed_at,
                    mf.final_amount as fee_final_amount, mf.paid_amount as fee_paid_amount, mf.remaining_amount as fee_remaining_amount
             FROM payments p
             JOIN students s ON s.id = p.student_id AND s.tenant_id = ?
             JOIN groups g ON g.id = p.group_id AND g.tenant_id = ?
             JOIN teachers t ON t.id = p.teacher_id AND t.tenant_id = ?
             LEFT JOIN users u ON u.id = p.recorded_by
             LEFT JOIN payment_reversals pr ON pr.payment_id = p.id AND pr.tenant_id = ?
             LEFT JOIN monthly_fees mf ON mf.id = p.monthly_fee_id AND mf.tenant_id = ?
             WHERE p.student_id = ? AND p.tenant_id = ?
             ORDER BY p.created_at DESC LIMIT 30`
          )
          .bind(tenantId, tenantId, tenantId, tenantId, tenantId, studentRow.id, tenantId)
          .all(),
        db
          .prepare(
            `SELECT
              COALESCE((SELECT SUM(final_amount) FROM monthly_fees WHERE student_id = ? AND tenant_id = ? AND is_exempt = 0), 0) as total_billed,
              COALESCE((SELECT SUM(amount) FROM payments WHERE student_id = ? AND tenant_id = ? AND is_reversed = 0), 0) as total_paid,
              COALESCE((SELECT SUM(remaining_amount) FROM monthly_fees WHERE student_id = ? AND tenant_id = ? AND status IN ('unpaid', 'partial')), 0) as outstanding_balance`
          )
          .bind(studentRow.id, tenantId, studentRow.id, tenantId, studentRow.id, tenantId)
          .first<{total_billed: number; total_paid: number; outstanding_balance: number}>(),
      ]);

      return json({
        student: studentRow,
        groups: groupsRes.results,
        subscriptions: subsRes.results,
        payments: paysRes.results,
        totals: totals || {total_billed: 0, total_paid: 0, outstanding_balance: 0},
        currentMonth,
      });
    }

    if (path === '/subscriptions' && method === 'GET') {
      if (!hasRole(user, ['admin', 'accountant', 'teacher'])) return json({error: 'غير مصرح.'}, 403);
      const qMonth = url.searchParams.get('billing_month');
      const billingMonth = isValidBillingMonth(qMonth) ? qMonth : '';
      const groupId = url.searchParams.get('group_id') ? Number(url.searchParams.get('group_id')) : null;
      const status = url.searchParams.get('status') || 'all';
      const search = cleanText(url.searchParams.get('search'), 100);
      const conditions: string[] = ['mf.tenant_id = ?'];
      const params: unknown[] = [tenantId, tenantId, tenantId, tenantId];

      if (billingMonth) {
        conditions.push('mf.billing_month = ?');
        params.push(billingMonth);
      }
      if (groupId) {
        conditions.push('mf.group_id = ?');
        params.push(groupId);
      }
      if (status !== 'all' && ['unpaid', 'partial', 'paid', 'exempt'].includes(status)) {
        conditions.push('mf.status = ?');
        params.push(status);
      }
      if (search) {
        conditions.push('(s.full_name LIKE ? OR s.student_code LIKE ?)');
        params.push(`%${search}%`, `%${search.toUpperCase()}%`);
      }
      if (user.role === 'teacher' && user.teacher_id != null) {
        conditions.push('g.teacher_id = ?');
        params.push(user.teacher_id);
      }
      const whereSql = `WHERE ${conditions.join(' AND ')}`;
      const [subsRes, monthsRes] = await Promise.all([
        db
          .prepare(
            `SELECT mf.*, s.student_code, s.full_name as student_name, s.phone as student_phone,
                    g.name as group_name, g.teacher_id, t.full_name as teacher_name
             FROM monthly_fees mf
             JOIN students s ON s.id = mf.student_id AND s.tenant_id = ?
             JOIN groups g ON g.id = mf.group_id AND g.tenant_id = ?
             JOIN teachers t ON t.id = g.teacher_id AND t.tenant_id = ?
             ${whereSql}
             ORDER BY mf.billing_month DESC, s.full_name ASC`
          )
          .bind(...params)
          .all(),
        db
          .prepare('SELECT DISTINCT billing_month FROM monthly_fees WHERE tenant_id = ? ORDER BY billing_month DESC')
          .bind(tenantId)
          .all<{billing_month: string}>(),
      ]);
      return json({subscriptions: subsRes.results, months: monthsRes.results.map((r) => r.billing_month)});
    }

    if (path === '/subscriptions/generate' && method === 'POST') {
      if (!hasRole(user, ['admin', 'accountant'])) return json({error: 'غير مصرح.'}, 403);
      const body = await readJsonBody(request);
      const billingMonth = isValidBillingMonth(body.billing_month) ? body.billing_month : getCurrentBillingMonth();
      const groupId = body.group_id ? Number(body.group_id) : null;
      const defaultFee = parsePositiveNumber(await getSetting(db, 'default_monthly_fee', '300', tenantId), 300);

      const enrollmentsRes = await db
        .prepare(
          `SELECT sg.student_id, sg.group_id, sg.custom_monthly_fee as sg_fee,
                  s.custom_monthly_fee as student_fee, g.monthly_fee as group_fee
           FROM student_groups sg
           JOIN students s ON s.id = sg.student_id AND s.tenant_id = ?
           JOIN groups g ON g.id = sg.group_id AND g.tenant_id = ?
           WHERE sg.tenant_id = ? AND sg.status = 'active' AND s.status = 'approved' AND g.status = 'active'
             ${groupId ? 'AND sg.group_id = ?' : ''}`
        )
        .bind(...(groupId ? [tenantId, tenantId, tenantId, groupId] : [tenantId, tenantId, tenantId]))
        .all<{student_id: number; group_id: number; sg_fee: number | null; student_fee: number | null; group_fee: number}>();

      let createdCount = 0;
      let skippedCount = 0;
      const insertStmts: D1PreparedStatement[] = [];
      for (const e of enrollmentsRes.results) {
        const exists = await db
          .prepare('SELECT id FROM monthly_fees WHERE tenant_id = ? AND student_id = ? AND group_id = ? AND billing_month = ?')
          .bind(tenantId, e.student_id, e.group_id, billingMonth)
          .first();
        if (exists) {
          skippedCount++;
          continue;
        }
        const baseAmount = e.sg_fee ?? e.student_fee ?? e.group_fee ?? defaultFee;
        const calc = recalculateMonthlyFeeStatus(baseAmount, 0, 0, 0);
        insertStmts.push(
          db
            .prepare(
              `INSERT INTO monthly_fees (tenant_id, student_id, group_id, billing_month, base_amount, discount_amount, final_amount, paid_amount, remaining_amount, is_exempt, status)
               VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?, 0, ?)`
            )
            .bind(tenantId, e.student_id, e.group_id, billingMonth, baseAmount, calc.final_amount, calc.remaining_amount, calc.status)
        );
        createdCount++;
      }
      if (insertStmts.length > 0) await db.batch(insertStmts);
      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: 'GENERATE_MONTHLY_FEES',
        entityType: 'monthly_fees',
        details: {billingMonth, groupId, createdCount, skippedCount},
        ipAddress: ip,
      });
      return json({
        createdCount,
        skippedCount,
        billingMonth,
        message: `تم إنشاء ${createdCount} اشتراك جديد لشهر ${billingMonth} (وتخطي ${skippedCount} موجودة مسبقاً).`,
      });
    }

    if ((m = path.match(/^\/subscriptions\/(\d+)$/)) && method === 'PUT') {
      if (!hasRole(user, ['admin', 'accountant'])) return json({error: 'غير مصرح.'}, 403);
      const feeId = Number(m[1]);
      const existing = await db
        .prepare('SELECT * FROM monthly_fees WHERE id = ? AND tenant_id = ?')
        .bind(feeId, tenantId)
        .first<{id: number; base_amount: number; discount_amount: number; paid_amount: number; is_exempt: number; notes: string}>();
      if (!existing) return json({error: 'سجل الاشتراك غير موجود.'}, 404);
      const body = await readJsonBody(request);
      const baseAmount = body.base_amount !== undefined ? parsePositiveNumber(body.base_amount) : existing.base_amount;
      const discountAmount = body.discount_amount !== undefined ? parsePositiveNumber(body.discount_amount) : existing.discount_amount;
      const isExempt = body.is_exempt !== undefined ? (body.is_exempt ? 1 : 0) : existing.is_exempt;
      const notes = body.notes !== undefined ? cleanText(body.notes, 300) : existing.notes;
      const calc = recalculateMonthlyFeeStatus(baseAmount, discountAmount, existing.paid_amount, isExempt);

      await db
        .prepare(
          `UPDATE monthly_fees SET base_amount = ?, discount_amount = ?, final_amount = ?, remaining_amount = ?,
            is_exempt = ?, status = ?, notes = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`
        )
        .bind(baseAmount, discountAmount, calc.final_amount, calc.remaining_amount, isExempt, calc.status, notes, feeId, tenantId)
        .run();
      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: 'UPDATE_MONTHLY_FEE',
        entityType: 'monthly_fees',
        entityId: feeId,
        details: {baseAmount, discountAmount, isExempt, status: calc.status},
        ipAddress: ip,
      });
      return json({success: true, message: 'تم تحديث الاشتراك الشهري وإعادة حساب المتبقي بنجاح.'});
    }

    // =======================================================================
    // 10. PAYMENTS & REVERSALS (TENANT-SCOPED)
    // =======================================================================
    if (path === '/payments' && method === 'GET') {
      if (!hasRole(user, ['admin', 'accountant', 'teacher'])) return json({error: 'غير مصرح.'}, 403);
      const qMonth = url.searchParams.get('billing_month');
      const qDate = url.searchParams.get('date');
      const billingMonth = isValidBillingMonth(qMonth) ? qMonth : '';
      const date = isValidIsoDate(qDate) ? qDate : '';
      const groupId = url.searchParams.get('group_id') ? Number(url.searchParams.get('group_id')) : null;
      const teacherId = url.searchParams.get('teacher_id') ? Number(url.searchParams.get('teacher_id')) : null;
      const qMethod = url.searchParams.get('payment_method') || '';
      const paymentMethod = ['cash', 'bank_transfer', 'other'].includes(qMethod) ? qMethod : '';
      const statusFilter = url.searchParams.get('status') || 'all';
      const search = cleanText(url.searchParams.get('search'), 100);
      const conditions: string[] = ['p.tenant_id = ?'];
      const params: unknown[] = [tenantId, tenantId, tenantId, tenantId, tenantId, tenantId];

      if (billingMonth) {
        conditions.push('p.billing_month = ?');
        params.push(billingMonth);
      }
      if (date) {
        conditions.push('p.payment_date = ?');
        params.push(date);
      }
      if (groupId) {
        conditions.push('p.group_id = ?');
        params.push(groupId);
      }
      if (teacherId) {
        conditions.push('p.teacher_id = ?');
        params.push(teacherId);
      }
      if (paymentMethod) {
        conditions.push('p.payment_method = ?');
        params.push(paymentMethod);
      }
      if (statusFilter === 'confirmed') {
        conditions.push('p.is_reversed = 0');
      } else if (statusFilter === 'reversed') {
        conditions.push('p.is_reversed = 1');
      }
      if (search) {
        conditions.push('(s.full_name LIKE ? OR s.student_code LIKE ? OR p.transaction_number LIKE ?)');
        params.push(`%${search}%`, `%${search.toUpperCase()}%`, `%${search.toUpperCase()}%`);
      }
      if (user.role === 'teacher' && user.teacher_id != null) {
        conditions.push('p.teacher_id = ?');
        params.push(user.teacher_id);
      }
      const whereSql = `WHERE ${conditions.join(' AND ')}`;
      const rows = await db
        .prepare(
          `SELECT p.*, s.student_code, s.full_name as student_name, s.phone as student_phone,
                  g.name as group_name, t.full_name as teacher_name, u.full_name as recorded_by_name,
                  pr.reversal_number, pr.reason as reversal_reason, pr.created_at as reversed_at,
                  mf.final_amount as fee_final_amount, mf.paid_amount as fee_paid_amount, mf.remaining_amount as fee_remaining_amount
           FROM payments p
           JOIN students s ON s.id = p.student_id AND s.tenant_id = ?
           JOIN groups g ON g.id = p.group_id AND g.tenant_id = ?
           JOIN teachers t ON t.id = p.teacher_id AND t.tenant_id = ?
           LEFT JOIN users u ON u.id = p.recorded_by
           LEFT JOIN payment_reversals pr ON pr.payment_id = p.id AND pr.tenant_id = ?
           LEFT JOIN monthly_fees mf ON mf.id = p.monthly_fee_id AND mf.tenant_id = ?
           ${whereSql}
           ORDER BY p.created_at DESC LIMIT 300`
        )
        .bind(...params)
        .all();
      return json({payments: rows.results});
    }

    if (path === '/payments' && method === 'POST') {
      if (!hasRole(user, ['admin', 'accountant'])) return json({error: 'غير مصرح.'}, 403);
      const body = await readJsonBody(request);
      const studentId = Number(body.student_id);
      const groupId = Number(body.group_id);
      const monthlyFeeIdParam = body.monthly_fee_id ? Number(body.monthly_fee_id) : null;
      const billingMonth = isValidBillingMonth(body.billing_month) ? body.billing_month : getCurrentBillingMonth();
      const rawAmount = Number(body.amount);
      const amount = Number.isFinite(rawAmount) ? Math.round(rawAmount * 100) / 100 : 0;
      const paymentMethod = ['cash', 'bank_transfer', 'other'].includes(String(body.payment_method))
        ? String(body.payment_method)
        : 'cash';
      const paymentDate = isValidIsoDate(body.payment_date) ? body.payment_date : getTodayIsoDate();
      const notes = cleanText(body.notes, 300);
      const rawIdemKey = cleanText(
        typeof body.idempotency_key === 'string' ? body.idempotency_key : request.headers.get('Idempotency-Key') || '',
        80
      );
      const idempotencyKey = /^[a-zA-Z0-9_-]{8,80}$/.test(rawIdemKey) ? rawIdemKey : '';

      if (!studentId || !groupId) return json({error: 'يرجى اختيار الطالب والمجموعة.'}, 400);
      if (amount <= 0) return json({error: 'يجب أن يكون المبلغ المدفوع أكبر من صفر.'}, 400);

      if (idempotencyKey) {
        const existingAudit = await db
          .prepare(
            `SELECT entity_id FROM audit_logs
             WHERE tenant_id = ? AND action = 'RECORD_PAYMENT' AND details_json LIKE ?
             ORDER BY id DESC LIMIT 1`
          )
          .bind(tenantId, `%"idempotency_key":"${idempotencyKey}"%`)
          .first<{entity_id: string}>();
        if (existingAudit?.entity_id) {
          const existingPayment = await db
            .prepare(
              `SELECT p.*, s.student_code, s.full_name as student_name,
                      g.name as group_name, t.full_name as teacher_name, u.full_name as recorded_by_name,
                      mf.final_amount as fee_final_amount, mf.paid_amount as fee_paid_amount, mf.remaining_amount as fee_remaining_amount
               FROM payments p
               JOIN students s ON s.id = p.student_id AND s.tenant_id = ?
               JOIN groups g ON g.id = p.group_id AND g.tenant_id = ?
               JOIN teachers t ON t.id = p.teacher_id AND t.tenant_id = ?
               LEFT JOIN users u ON u.id = p.recorded_by
               LEFT JOIN monthly_fees mf ON mf.id = p.monthly_fee_id AND mf.tenant_id = ?
               WHERE p.id = ? AND p.tenant_id = ?`
            )
            .bind(tenantId, tenantId, tenantId, tenantId, Number(existingAudit.entity_id), tenantId)
            .first();
          return json(
            {
              error: 'تم تنفيذ هذه الدفعة مسبقاً، تم منع التكرار تلقائياً.',
              duplicate: true,
              payment: existingPayment || null,
            },
            409
          );
        }
      }

      const [student, group] = await Promise.all([
        db
          .prepare('SELECT id, student_code, full_name, status, custom_monthly_fee FROM students WHERE id = ? AND tenant_id = ?')
          .bind(studentId, tenantId)
          .first<{id: number; student_code: string; full_name: string; status: string; custom_monthly_fee: number | null}>(),
        db
          .prepare(`SELECT g.id, g.name, g.teacher_id, g.monthly_fee, t.full_name as teacher_name FROM groups g JOIN teachers t ON t.id = g.teacher_id AND t.tenant_id = g.tenant_id WHERE g.id = ? AND g.tenant_id = ?`)
          .bind(groupId, tenantId)
          .first<{id: number; name: string; teacher_id: number; monthly_fee: number; teacher_name: string}>(),
      ]);
      if (!student || !group) return json({error: 'الطالب أو المجموعة غير موجودة.'}, 404);
      if (student.status === 'archived' || student.status === 'rejected') {
        return json({error: 'لا يمكن تسجيل دفعة لطالب مؤرشف أو مرفوض.'}, 400);
      }

      const defaultFee = parsePositiveNumber(await getSetting(db, 'default_monthly_fee', '300', tenantId), 300);
      type FeeRow = {
        id: number;
        billing_month: string;
        base_amount: number;
        discount_amount: number;
        final_amount: number;
        paid_amount: number;
        remaining_amount: number;
        is_exempt: number;
        status: string;
      };
      let feeRow = monthlyFeeIdParam
        ? await db
            .prepare('SELECT * FROM monthly_fees WHERE id = ? AND tenant_id = ? AND student_id = ? AND group_id = ?')
            .bind(monthlyFeeIdParam, tenantId, studentId, groupId)
            .first<FeeRow>()
        : await db
            .prepare('SELECT * FROM monthly_fees WHERE tenant_id = ? AND student_id = ? AND group_id = ? AND billing_month = ?')
            .bind(tenantId, studentId, groupId, billingMonth)
            .first<FeeRow>();

      if (monthlyFeeIdParam && !feeRow) {
        return json({error: 'الفاتورة المحددة غير مطابقة للطالب أو المجموعة.'}, 404);
      }

      if (!feeRow) {
        const sgRow = await db
          .prepare('SELECT custom_monthly_fee FROM student_groups WHERE tenant_id = ? AND student_id = ? AND group_id = ?')
          .bind(tenantId, studentId, groupId)
          .first<{custom_monthly_fee: number | null}>();
        if (!sgRow) {
          return json({error: 'الطالب غير مسجل في هذه المجموعة الدراسية.'}, 400);
        }
        const baseAmount = sgRow.custom_monthly_fee ?? student.custom_monthly_fee ?? group.monthly_fee ?? defaultFee;
        const initCalc = recalculateMonthlyFeeStatus(baseAmount, 0, 0, 0);
        const mfIns = await db
          .prepare(
            `INSERT INTO monthly_fees (tenant_id, student_id, group_id, billing_month, base_amount, discount_amount, final_amount, paid_amount, remaining_amount, is_exempt, status)
             VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?, 0, ?)`
          )
          .bind(tenantId, studentId, groupId, billingMonth, baseAmount, initCalc.final_amount, initCalc.remaining_amount, initCalc.status)
          .run();
        feeRow = await db.prepare('SELECT * FROM monthly_fees WHERE id = ? AND tenant_id = ?').bind(mfIns.meta.last_row_id, tenantId).first<FeeRow>();
      }

      if (!feeRow) return json({error: 'تعذر تجهيز سجل الاشتراك.'}, 500);
      const effectiveBillingMonth = feeRow.billing_month || billingMonth;
      if (feeRow.is_exempt === 1) return json({error: 'هذا الاشتراك معفى من الرسوم ولا يتطلب دفعاً.'}, 400);
      if (feeRow.status === 'paid' || feeRow.remaining_amount <= 0) {
        return json({error: 'تم سداد اشتراك هذا الشهر بالكامل مسبقاً.'}, 400);
      }
      if (amount > feeRow.remaining_amount) {
        return json({error: `المبلغ المدخل أكبر من الرصيد المتبقي للشهر (${feeRow.remaining_amount} ج.م).`}, 400);
      }

      const newPaid = Math.round((feeRow.paid_amount + amount) * 100) / 100;
      const calc = recalculateMonthlyFeeStatus(feeRow.base_amount, feeRow.discount_amount, newPaid, feeRow.is_exempt);
      const txnNumber = await nextD1Code(db, 'transaction');

      try {
        await db.batch([
          db
            .prepare(
              `INSERT INTO payments (tenant_id, transaction_number, monthly_fee_id, student_id, group_id, teacher_id, billing_month, amount, payment_method, payment_date, notes, recorded_by)
               VALUES (?, ?, ?, (SELECT student_id FROM monthly_fees WHERE id = ? AND tenant_id = ? AND is_exempt = 0 AND paid_amount = ? AND remaining_amount >= ?), ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .bind(
              tenantId,
              txnNumber,
              feeRow.id,
              feeRow.id,
              tenantId,
              feeRow.paid_amount,
              amount,
              groupId,
              group.teacher_id,
              effectiveBillingMonth,
              amount,
              paymentMethod,
              paymentDate,
              notes,
              user.id
            ),
          db
            .prepare(`UPDATE monthly_fees SET paid_amount = ?, remaining_amount = ?, status = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ? AND paid_amount = ?`)
            .bind(newPaid, calc.remaining_amount, calc.status, feeRow.id, tenantId, feeRow.paid_amount),
        ]);
      } catch {
        return json({error: 'تم تعديل رصيد الفاتورة في نفس اللحظة، يرجى التحديث وإعادة المحاولة.'}, 409);
      }

      const insertedPayment = await db
        .prepare('SELECT id, created_at FROM payments WHERE transaction_number = ? AND tenant_id = ?')
        .bind(txnNumber, tenantId)
        .first<{id: number; created_at: string}>();
      const paymentId = insertedPayment?.id || 0;
      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: 'RECORD_PAYMENT',
        entityType: 'payment',
        entityId: paymentId,
        details: {
          txnNumber,
          studentId,
          groupId,
          monthlyFeeId: feeRow.id,
          billingMonth: effectiveBillingMonth,
          amount,
          paymentMethod,
          remaining: calc.remaining_amount,
          ...(idempotencyKey ? {idempotency_key: idempotencyKey} : {}),
        },
        ipAddress: ip,
      });

      return json(
        {
          payment: {
            id: paymentId,
            transaction_number: txnNumber,
            monthly_fee_id: feeRow.id,
            student_id: studentId,
            group_id: groupId,
            teacher_id: group.teacher_id,
            student_code: student.student_code,
            student_name: student.full_name,
            group_name: group.name,
            teacher_name: group.teacher_name,
            billing_month: effectiveBillingMonth,
            amount,
            payment_method: paymentMethod,
            payment_date: paymentDate,
            created_at: insertedPayment?.created_at || new Date().toISOString(),
            is_reversed: 0,
            notes,
            fee_final_amount: calc.final_amount,
            fee_paid_amount: newPaid,
            fee_remaining_amount: calc.remaining_amount,
            fee_status: calc.status,
            recorded_by_name: user.full_name,
          },
          message: `تم تسجيل الدفعة بنجاح برقم عملية ${txnNumber}.`,
        },
        201
      );
    }

    if ((m = path.match(/^\/payments\/(\d+)\/reverse$/)) && method === 'POST') {
      if (!hasRole(user, ['admin', 'accountant'])) return json({error: 'غير مصرح.'}, 403);
      const paymentId = Number(m[1]);
      const body = await readJsonBody(request);
      const reason = cleanText(body.reason, 300);
      if (reason.length < 4) {
        return json({error: 'يرجى كتابة سبب واضح لإجراء قيد العكس المالي (4 أحرف على الأقل).'}, 400);
      }

      const payment = await db
        .prepare('SELECT * FROM payments WHERE id = ? AND tenant_id = ?')
        .bind(paymentId, tenantId)
        .first<{id: number; transaction_number: string; monthly_fee_id: number | null; amount: number; is_reversed: number}>();
      if (!payment) return json({error: 'المعاملة المالية غير موجودة.'}, 404);
      if (payment.is_reversed === 1) return json({error: 'تم عكس هذه المعاملة مسبقاً.'}, 400);

      const revNum = await nextD1Code(db, 'reversal');
      const stmts: D1PreparedStatement[] = [
        db
          .prepare(`INSERT INTO payment_reversals (tenant_id, payment_id, reversal_number, reason, reversed_amount, authorized_by) VALUES (?, ?, ?, ?, ?, ?)`)
          .bind(tenantId, payment.id, revNum, reason, payment.amount, user.id),
        db.prepare('UPDATE payments SET is_reversed = 1 WHERE id = ? AND tenant_id = ?').bind(payment.id, tenantId),
      ];

      if (payment.monthly_fee_id) {
        const feeRow = await db
          .prepare('SELECT * FROM monthly_fees WHERE id = ? AND tenant_id = ?')
          .bind(payment.monthly_fee_id, tenantId)
          .first<{id: number; base_amount: number; discount_amount: number; paid_amount: number; is_exempt: number}>();
        if (feeRow) {
          const newPaid = Math.max(0, Math.round((feeRow.paid_amount - payment.amount) * 100) / 100);
          const calc = recalculateMonthlyFeeStatus(feeRow.base_amount, feeRow.discount_amount, newPaid, feeRow.is_exempt);
          stmts.push(
            db
              .prepare(`UPDATE monthly_fees SET paid_amount = ?, remaining_amount = ?, status = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`)
              .bind(newPaid, calc.remaining_amount, calc.status, feeRow.id, tenantId)
          );
        }
      }

      await db.batch(stmts);
      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: 'REVERSE_PAYMENT',
        entityType: 'payment',
        entityId: payment.id,
        details: {transaction_number: payment.transaction_number, reversal_number: revNum, reason, amount: payment.amount},
        ipAddress: ip,
      });
      return json({
        success: true,
        reversal_number: revNum,
        message: `تم تنفيذ قيد العكس المالي بنجاح (${revNum}) دون حذف السجل الأصلي.`,
      });
    }

    // =======================================================================
    // 11. FINANCIAL REPORTS (TENANT-SCOPED)
    // =======================================================================
    if (path === '/reports/financial' && method === 'GET') {
      if (!hasRole(user, ['admin', 'accountant', 'teacher'])) return json({error: 'غير مصرح.'}, 403);
      const qMonth = url.searchParams.get('billing_month');
      const qDate = url.searchParams.get('date');
      const billingMonth = isValidBillingMonth(qMonth) ? qMonth : getCurrentBillingMonth();
      const date = isValidIsoDate(qDate) ? qDate : getTodayIsoDate();
      const isTeacher = user.role === 'teacher' && user.teacher_id != null;
      const teacherFilterSql = isTeacher ? 'AND p.teacher_id = ?' : '';
      const teacherParams = isTeacher ? [user.teacher_id] : [];

      const [daily, todayRow, monthlyTotalRow, totalOutRow, allTimeOutRow, monthly, tRev, gRev, outBal, subSum] = await Promise.all([
        db.prepare(`SELECT p.payment_date, COUNT(*) as tx_count, COALESCE(SUM(p.amount), 0) as total_amount FROM payments p WHERE p.tenant_id = ? AND p.is_reversed = 0 AND substr(p.payment_date, 1, 7) = ? ${teacherFilterSql} GROUP BY p.payment_date ORDER BY p.payment_date DESC`).bind(tenantId, billingMonth, ...teacherParams).all(),
        db.prepare(`SELECT COALESCE(SUM(p.amount), 0) as total FROM payments p WHERE p.tenant_id = ? AND p.is_reversed = 0 AND p.payment_date = ? ${teacherFilterSql}`).bind(tenantId, date, ...teacherParams).first<{total: number}>(),
        db.prepare(`SELECT COALESCE(SUM(p.amount), 0) as total FROM payments p WHERE p.tenant_id = ? AND p.is_reversed = 0 AND p.billing_month = ? ${teacherFilterSql}`).bind(tenantId, billingMonth, ...teacherParams).first<{total: number}>(),
        db.prepare(`SELECT COALESCE(SUM(mf.remaining_amount), 0) as total FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id AND g.tenant_id = ? WHERE mf.tenant_id = ? AND mf.billing_month = ? AND mf.status IN ('unpaid', 'partial') ${isTeacher ? 'AND g.teacher_id = ?' : ''}`).bind(tenantId, tenantId, billingMonth, ...teacherParams).first<{total: number}>(),
        db.prepare(`SELECT COALESCE(SUM(mf.remaining_amount), 0) as total FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id AND g.tenant_id = ? WHERE mf.tenant_id = ? AND mf.status IN ('unpaid', 'partial') ${isTeacher ? 'AND g.teacher_id = ?' : ''}`).bind(tenantId, tenantId, ...teacherParams).first<{total: number}>(),
        db.prepare(`SELECT p.billing_month, COUNT(*) as tx_count, COALESCE(SUM(p.amount), 0) as total_amount FROM payments p WHERE p.tenant_id = ? AND p.is_reversed = 0 ${teacherFilterSql} GROUP BY p.billing_month ORDER BY p.billing_month DESC LIMIT 12`).bind(tenantId, ...teacherParams).all(),
        db.prepare(`SELECT t.id, t.teacher_code, t.full_name as teacher_name, t.subject, COUNT(p.id) as tx_count, COALESCE(SUM(p.amount), 0) as collected_amount, (SELECT COALESCE(SUM(mf.remaining_amount), 0) FROM monthly_fees mf JOIN groups g2 ON g2.id = mf.group_id AND g2.tenant_id = t.tenant_id WHERE mf.tenant_id = t.tenant_id AND g2.teacher_id = t.id AND mf.billing_month = ? AND mf.status IN ('unpaid', 'partial')) as outstanding_amount FROM teachers t LEFT JOIN payments p ON p.teacher_id = t.id AND p.tenant_id = t.tenant_id AND p.billing_month = ? AND p.is_reversed = 0 WHERE t.tenant_id = ? AND t.status = 'active' ${isTeacher ? 'AND t.id = ?' : ''} GROUP BY t.id ORDER BY collected_amount DESC`).bind(billingMonth, billingMonth, tenantId, ...teacherParams).all(),
        db.prepare(`SELECT g.id, g.name as group_name, t.full_name as teacher_name, g.monthly_fee, (SELECT COUNT(*) FROM student_groups sg WHERE sg.group_id = g.id AND sg.tenant_id = g.tenant_id AND sg.status = 'active') as student_count, COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.group_id = g.id AND p.tenant_id = g.tenant_id AND p.billing_month = ? AND p.is_reversed = 0), 0) as collected_amount, COALESCE((SELECT SUM(mf.final_amount) FROM monthly_fees mf WHERE mf.group_id = g.id AND mf.tenant_id = g.tenant_id AND mf.billing_month = ?), 0) as billed_amount, COALESCE((SELECT SUM(mf.remaining_amount) FROM monthly_fees mf WHERE mf.group_id = g.id AND mf.tenant_id = g.tenant_id AND mf.billing_month = ? AND mf.status IN ('unpaid', 'partial')), 0) as outstanding_amount FROM groups g JOIN teachers t ON t.id = g.teacher_id AND t.tenant_id = g.tenant_id WHERE g.tenant_id = ? AND g.status != 'archived' ${isTeacher ? 'AND g.teacher_id = ?' : ''} ORDER BY collected_amount DESC`).bind(billingMonth, billingMonth, billingMonth, tenantId, ...teacherParams).all(),
        db.prepare(`SELECT mf.id, mf.billing_month, mf.final_amount, mf.paid_amount, mf.remaining_amount, mf.status, s.id as student_id, s.student_code, s.full_name as student_name, s.phone, s.parent_phone, g.name as group_name, t.full_name as teacher_name FROM monthly_fees mf JOIN students s ON s.id = mf.student_id AND s.tenant_id = ? JOIN groups g ON g.id = mf.group_id AND g.tenant_id = ? JOIN teachers t ON t.id = g.teacher_id AND t.tenant_id = ? WHERE mf.tenant_id = ? AND mf.remaining_amount > 0 AND mf.status IN ('unpaid', 'partial') ${isTeacher ? 'AND g.teacher_id = ?' : ''} ORDER BY mf.remaining_amount DESC, mf.billing_month DESC`).bind(tenantId, tenantId, tenantId, tenantId, ...teacherParams).all(),
        db.prepare(`SELECT mf.status, COUNT(*) as count, COUNT(DISTINCT mf.student_id) as student_count, COALESCE(SUM(mf.final_amount), 0) as total_billed, COALESCE(SUM(mf.paid_amount), 0) as total_paid, COALESCE(SUM(mf.remaining_amount), 0) as total_remaining FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id AND g.tenant_id = ? WHERE mf.tenant_id = ? AND mf.billing_month = ? ${isTeacher ? 'AND g.teacher_id = ?' : ''} GROUP BY mf.status`).bind(tenantId, tenantId, billingMonth, ...teacherParams).all<{status: string; count: number; student_count: number; total_billed: number; total_paid: number; total_remaining: number}>(),
      ]);

      const subRows = subSum.results;
      const studentPaymentCounts = {
        paid: subRows.find((s) => s.status === 'paid')?.student_count || 0,
        partial: subRows.find((s) => s.status === 'partial')?.student_count || 0,
        unpaid: subRows.find((s) => s.status === 'unpaid')?.student_count || 0,
        exempt: subRows.find((s) => s.status === 'exempt')?.student_count || 0,
      };

      return json({
        billingMonth,
        date,
        todayTotal: todayRow?.total || 0,
        monthlyTotal: monthlyTotalRow?.total || 0,
        totalOutstanding: totalOutRow?.total || 0,
        allTimeOutstanding: allTimeOutRow?.total || 0,
        studentPaymentCounts,
        dailyCollections: daily.results,
        monthlyCollections: monthly.results,
        teacherRevenue: tRev.results,
        groupRevenue: gRev.results,
        outstandingBalances: outBal.results,
        subscriptionSummary: subRows,
      });
    }

    if ((m = path.match(/^\/reports\/student-statement\/(\d+)$/)) && method === 'GET') {
      if (!hasRole(user, ['admin', 'accountant', 'teacher'])) return json({error: 'غير مصرح.'}, 403);
      const studentId = Number(m[1]);
      if (user.role === 'teacher' && user.teacher_id != null) {
        const ownsStudent = await db
          .prepare(
            `SELECT 1 as ok FROM student_groups sg
             JOIN groups g ON g.id = sg.group_id AND g.tenant_id = ?
             WHERE sg.tenant_id = ? AND sg.student_id = ? AND g.teacher_id = ? LIMIT 1`
          )
          .bind(tenantId, tenantId, studentId, user.teacher_id)
          .first();
        if (!ownsStudent) return json({error: 'غير مصرح لك بالاطلاع على كشف حساب هذا الطالب.'}, 403);
      }
      const detail = await getStudentFullDetails(db, studentId, tenantId);
      if (!detail) return json({error: 'الطالب غير موجود.'}, 404);
      return json(detail);
    }

    // =======================================================================
    // 12. USERS, AUDIT LOGS & SETTINGS (TENANT-SCOPED)
    // =======================================================================
    if (path === '/users' && method === 'GET') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const rows = await db
        .prepare(
          `SELECT u.id, u.username, u.full_name, u.phone, u.role, u.teacher_id, u.student_id, u.status, u.created_at, t.full_name as teacher_name
           FROM users u LEFT JOIN teachers t ON t.id = u.teacher_id AND t.tenant_id = u.tenant_id
           WHERE u.tenant_id = ? AND u.role != 'student' ORDER BY u.id ASC`
        )
        .bind(tenantId)
        .all();
      return json({users: rows.results});
    }

    if (path === '/users' && method === 'POST') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const body = await readJsonBody(request);
      const username = cleanText(body.username, 80).toLowerCase();
      const fullName = cleanText(body.full_name, 120);
      const phone = normalizePhone(body.phone || '');
      const password = typeof body.password === 'string' ? body.password : '';
      const role = String(body.role || '');
      const teacherId = body.teacher_id ? Number(body.teacher_id) : null;

      if (role === 'admin' && !user.is_super_admin) {
        return json({error: 'إنشاء حسابات مديري المؤسسات متاح لصاحب المنصة (Super Admin) فقط.'}, 403);
      }
      if (!['admin', 'teacher', 'accountant', 'attendance_operator'].includes(role)) {
        return json({error: 'دور المستخدم غير صالح.'}, 400);
      }
      if (!/^[a-z0-9._@-]{3,80}$/.test(username)) {
        return json({error: 'اسم المستخدم يجب أن يحتوي على أحرف إنجليزية أو أرقام (3 أحرف على الأقل).'}, 400);
      }
      if (fullName.length < 3 || password.length < 6) {
        return json({error: 'يرجى إدخال الاسم الكامل وكلمة مرور لا تقل عن 6 أحرف.'}, 400);
      }
      if (role === 'teacher' && teacherId) {
        const tOk = await db.prepare('SELECT id FROM teachers WHERE id = ? AND tenant_id = ?').bind(teacherId, tenantId).first();
        if (!tOk) return json({error: 'المعلم المحدد غير تابع لهذه المؤسسة.'}, 400);
      }
      if (await db.prepare('SELECT id FROM users WHERE LOWER(username) = ?').bind(username).first()) {
        return json({error: 'اسم المستخدم مستخدم بالفعل.'}, 409);
      }
      const passHash = await hashPasswordWeb(password);
      const ins = await db
        .prepare(`INSERT INTO users (tenant_id, username, full_name, phone, password_hash, role, teacher_id, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'active')`)
        .bind(tenantId, username, fullName, phone, passHash, role, role === 'teacher' ? teacherId : null)
        .run();
      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: 'CREATE_STAFF_USER',
        entityType: 'user',
        entityId: ins.meta.last_row_id,
        details: {username, role, teacherId},
        ipAddress: ip,
      });
      return json({id: ins.meta.last_row_id, message: 'تم إنشاء حساب المستخدم بنجاح.'}, 201);
    }

    if ((m = path.match(/^\/users\/(\d+)$/)) && method === 'PUT') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const userId = Number(m[1]);
      const targetUser = await db
        .prepare(`SELECT id, username, full_name, role, status FROM users WHERE id = ? AND tenant_id = ? AND role != 'student' LIMIT 1`)
        .bind(userId, tenantId)
        .first<{id: number; username: string; full_name: string; role: string; status: string}>();
      if (!targetUser) return json({error: 'المستخدم غير موجود.'}, 404);

      if (!user.is_super_admin) {
        const isTargetSuper = await checkIsSuperAdmin(db, userId, targetUser.role, tenantId, caps);
        if (isTargetSuper) return json({error: 'لا يمكنك تعديل حساب صاحب المنصة.'}, 403);
      }

      const body = await readJsonBody(request);
      const status =
        body.status === 'inactive'
          ? 'inactive'
          : body.status === 'active'
            ? 'active'
            : targetUser.status;
      const newPassword = typeof body.new_password === 'string' ? body.new_password.trim() : '';

      if (userId === user.id && status === 'inactive') {
        return json({error: 'لا يمكنك تعطيل حساب المدير الحالي.'}, 400);
      }
      if (newPassword.length > 0 && newPassword.length < 6) {
        return json({error: 'كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.'}, 400);
      }

      const stmts: D1PreparedStatement[] = [
        db.prepare(`UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`).bind(status, userId, tenantId),
      ];
      const passwordResetDone = newPassword.length >= 6;
      if (passwordResetDone) {
        const passHash = await hashPasswordWeb(newPassword);
        stmts.push(
          db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`).bind(passHash, userId, tenantId),
          db.prepare(`DELETE FROM sessions WHERE user_id = ? AND tenant_id = ?`).bind(userId, tenantId)
        );
      } else if (status === 'inactive') {
        stmts.push(db.prepare(`DELETE FROM sessions WHERE user_id = ? AND tenant_id = ?`).bind(userId, tenantId));
      }
      await db.batch(stmts);

      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: passwordResetDone ? 'ADMIN_RESET_USER_PASSWORD' : 'UPDATE_STAFF_USER',
        entityType: 'user',
        entityId: userId,
        details: {
          targetUsername: targetUser.username,
          targetRole: targetUser.role,
          status,
          passwordReset: passwordResetDone,
          sessionsInvalidated: passwordResetDone || status === 'inactive',
        },
        ipAddress: ip,
      });
      return json({
        success: true,
        selfReset: passwordResetDone && userId === user.id,
        message: passwordResetDone
          ? `تم إعادة تعيين كلمة مرور ${targetUser.full_name} بنجاح وإنهاء جميع جلساته السابقة.`
          : 'تم تحديث حالة المستخدم.',
      });
    }

    if ((m = path.match(/^\/users\/(\d+)\/reset-password$/)) && method === 'POST') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const userId = Number(m[1]);
      const body = await readJsonBody(request);
      const newPassword = typeof body.new_password === 'string' ? body.new_password.trim() : '';
      if (newPassword.length < 6) {
        return json({error: 'كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.'}, 400);
      }

      const targetUser = await db
        .prepare(`SELECT id, username, full_name, role, status FROM users WHERE id = ? AND tenant_id = ? AND role != 'student' LIMIT 1`)
        .bind(userId, tenantId)
        .first<{id: number; username: string; full_name: string; role: string; status: string}>();
      if (!targetUser) return json({error: 'المستخدم غير موجود.'}, 404);

      if (!user.is_super_admin) {
        const isTargetSuper = await checkIsSuperAdmin(db, userId, targetUser.role, tenantId, caps);
        if (isTargetSuper) return json({error: 'لا يمكنك إعادة تعيين كلمة مرور صاحب المنصة.'}, 403);
      }

      const passHash = await hashPasswordWeb(newPassword);
      await db.batch([
        db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`).bind(passHash, userId, tenantId),
        db.prepare(`DELETE FROM sessions WHERE user_id = ? AND tenant_id = ?`).bind(userId, tenantId),
      ]);

      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: 'ADMIN_RESET_USER_PASSWORD',
        entityType: 'user',
        entityId: userId,
        details: {
          targetUsername: targetUser.username,
          targetRole: targetUser.role,
          sessionsInvalidated: true,
        },
        ipAddress: ip,
      });

      return json({
        success: true,
        selfReset: userId === user.id,
        message: `تم إعادة تعيين كلمة مرور ${targetUser.full_name} بنجاح وإنهاء جميع جلساته السابقة.`,
      });
    }

    if (path === '/audit-logs' && method === 'GET') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const rows = await db
        .prepare(
          `SELECT a.*, u.full_name as user_name, u.username, u.role
           FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
           WHERE a.tenant_id = ?
           ORDER BY a.created_at DESC LIMIT 150`
        )
        .bind(tenantId)
        .all();
      return json({logs: rows.results});
    }

    if (path === '/settings' && method === 'GET') {
      if (!hasRole(user, ['admin', 'accountant'])) return json({error: 'غير مصرح.'}, 403);
      const settings: Record<string, string> = {};
      if (caps.hasTenantSettingsTable) {
        const rows = await db
          .prepare('SELECT key, value FROM tenant_settings WHERE tenant_id = ?')
          .bind(tenantId)
          .all<{key: string; value: string}>();
        for (const r of rows.results) settings[r.key] = r.value;
      }
      if (Object.keys(settings).length === 0 && caps.hasSettingsTable) {
        if (caps.settingsHasTenantId) {
          const scopedRows = await db
            .prepare('SELECT key, value FROM settings WHERE tenant_id = ?')
            .bind(tenantId)
            .all<{key: string; value: string}>();
          for (const r of scopedRows.results) settings[r.key] = r.value;
        }
        if (Object.keys(settings).length === 0 && (tenantId === caps.defaultTenantId || !caps.settingsHasTenantId)) {
          const allRows = await db
            .prepare('SELECT key, value FROM settings')
            .all<{key: string; value: string}>();
          for (const r of allRows.results) settings[r.key] = r.value;
        }
      }
      if (!settings.center_name) settings.center_name = user.tenant_name || 'Scan & Pay';
      if (!settings.currency_label) settings.currency_label = 'ج.م';
      if (!settings.default_monthly_fee) settings.default_monthly_fee = '300';
      if (!settings.registration_open) settings.registration_open = '1';
      return json({settings, tenantSlug: user.tenant_slug});
    }

    if (path === '/settings' && method === 'PUT') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const allowedKeys = [
        'center_name',
        'center_phone',
        'center_address',
        'currency',
        'currency_label',
        'default_monthly_fee',
        'receipt_footer',
        'registration_open',
      ];
      const rawBody = await readJsonBody(request);
      const body =
        rawBody.settings && typeof rawBody.settings === 'object'
          ? (rawBody.settings as Record<string, unknown>)
          : rawBody;
      for (const k of allowedKeys) {
        if (body[k] !== undefined) {
          const val =
            k === 'registration_open'
              ? String(body[k]) === '1' || body[k] === true
                ? '1'
                : '0'
              : cleanText(String(body[k]), 300);
          await setSetting(db, k, val, tenantId, caps);
        }
      }
      if (caps.hasTenantsTable && body.center_name !== undefined && cleanText(String(body.center_name), 140).length >= 2) {
        await db
          .prepare(
            caps.hasTenantUpdatedAt
              ? `UPDATE tenants SET name = ?, updated_at = datetime('now') WHERE id = ?`
              : `UPDATE tenants SET name = ? WHERE id = ?`
          )
          .bind(cleanText(String(body.center_name), 140), tenantId)
          .run();
      }
      await writeAuditLog(db, {
        tenantId,
        userId: user.id,
        action: 'UPDATE_SETTINGS',
        entityType: 'settings',
        details: {keys: Object.keys(body).filter((k) => allowedKeys.includes(k))},
        ipAddress: ip,
      });
      return json({success: true, message: 'تم حفظ إعدادات النظام بنجاح.'});
    }

    if (path === '/settings/backup' && method === 'GET') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const settingsPromise = caps.hasTenantSettingsTable
        ? db.prepare('SELECT * FROM tenant_settings WHERE tenant_id = ?').bind(tenantId).all()
        : caps.hasSettingsTable
          ? caps.settingsHasTenantId
            ? db.prepare('SELECT * FROM settings WHERE tenant_id = ?').bind(tenantId).all()
            : db.prepare('SELECT * FROM settings').all()
          : Promise.resolve({results: []});
      const [settings, teachers, groups, students, student_groups, student_registration_requests, attendance, monthly_fees, payments, payment_reversals] =
        await Promise.all([
          settingsPromise,
          db.prepare('SELECT * FROM teachers WHERE tenant_id = ?').bind(tenantId).all(),
          db.prepare('SELECT * FROM groups WHERE tenant_id = ?').bind(tenantId).all(),
          db.prepare('SELECT * FROM students WHERE tenant_id = ?').bind(tenantId).all(),
          db.prepare('SELECT * FROM student_groups WHERE tenant_id = ?').bind(tenantId).all(),
          db.prepare('SELECT * FROM student_registration_requests WHERE tenant_id = ?').bind(tenantId).all(),
          db.prepare('SELECT * FROM attendance WHERE tenant_id = ?').bind(tenantId).all(),
          db.prepare('SELECT * FROM monthly_fees WHERE tenant_id = ?').bind(tenantId).all(),
          db.prepare('SELECT * FROM payments WHERE tenant_id = ?').bind(tenantId).all(),
          db.prepare('SELECT * FROM payment_reversals WHERE tenant_id = ?').bind(tenantId).all(),
        ]);
      await writeAuditLog(db, {tenantId, userId: user.id, action: 'EXPORT_BACKUP', entityType: 'system', ipAddress: ip});
      return json({
        exported_at: new Date().toISOString(),
        tenant_id: tenantId,
        tenant_name: user.tenant_name,
        tables: {
          settings: settings.results,
          teachers: teachers.results,
          groups: groups.results,
          students: students.results,
          student_groups: student_groups.results,
          student_registration_requests: student_registration_requests.results,
          attendance: attendance.results,
          monthly_fees: monthly_fees.results,
          payments: payments.results,
          payment_reversals: payment_reversals.results,
        },
      });
    }

    return json({error: 'المسار المطلوب غير موجود.'}, 404);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'خطأ في الخادم.';
    if (/UNIQUE constraint failed/i.test(msg)) {
      return json({error: 'القيمة المدخلة مستخدمة مسبقاً (رقم هاتف أو اسم مستخدم مكرر).'}, 409);
    }
    return json({error: msg}, 500);
  }
};
