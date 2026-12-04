import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const dbPath = path.resolve(process.cwd(), process.env.DATABASE_PATH || 'data/student_scan_pay.sqlite');
fs.mkdirSync(path.dirname(dbPath), {recursive: true});

export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Idempotent, ordered migration runner (matches Cloudflare D1 migrations/*.sql)
function runMigrations(database: Database.Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS _schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const migrationsDir = path.resolve(process.cwd(), 'migrations');
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const isAppliedStmt = database.prepare('SELECT 1 FROM _schema_migrations WHERE filename = ?');
  const markAppliedStmt = database.prepare(
    'INSERT OR IGNORE INTO _schema_migrations (filename) VALUES (?)'
  );

  // If upgrading an existing local SQLite DB that already ran 0001 before _schema_migrations existed
  const usersTableExists = database
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'")
    .get();
  if (usersTableExists && !isAppliedStmt.get('0001_initial_schema.sql')) {
    markAppliedStmt.run('0001_initial_schema.sql');
  }
  if (usersTableExists && !isAppliedStmt.get('0002_saas_multi_tenant.sql')) {
    // Never infer that the whole SaaS migration ran just because users.tenant_id exists.
    // A partially-applied migration can otherwise be silently marked complete and later
    // fail at runtime (for example: "no such column: students.tenant_id").
    const tenantScopedTables = [
      'users',
      'teachers',
      'students',
      'groups',
      'student_groups',
      'student_registration_requests',
      'attendance',
      'monthly_fees',
      'payments',
      'payment_reversals',
      'notifications',
      'audit_logs',
      'sessions',
      'settings',
    ];
    const existingTables = new Set(
      (database
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{name: string}>).map((row) => row.name)
    );
    const hasSaasArtifacts =
      existingTables.has('tenants') ||
      tenantScopedTables.some((table) => {
        if (!existingTables.has(table)) return false;
        const columns = database.prepare(`PRAGMA table_info("${table}")`).all() as Array<{name: string}>;
        return columns.some((column) => column.name === 'tenant_id');
      });

    const missingTenantColumns = tenantScopedTables.filter((table) => {
      if (!existingTables.has(table)) return true;
      const columns = database.prepare(`PRAGMA table_info("${table}")`).all() as Array<{name: string}>;
      return !columns.some((column) => column.name === 'tenant_id');
    });
    const requiredSaasTables = [
      'tenants',
      'platform_settings',
      'platform_admins',
      'tenant_settings',
      'subscriptions',
      'subscription_payments',
    ];
    const missingSaasTables = requiredSaasTables.filter((table) => !existingTables.has(table));

    if (hasSaasArtifacts && (missingTenantColumns.length > 0 || missingSaasTables.length > 0)) {
      throw new Error(
        'Detected an incomplete Scan & Pay SaaS migration. The database was not changed. ' +
        'Create a clean database and apply migrations/0001_initial_schema.sql followed by ' +
        'migrations/0002_saas_multi_tenant.sql, or repair the existing database with a reviewed migration. ' +
        `Missing tenant columns: ${missingTenantColumns.join(', ') || 'none'}; ` +
        `missing SaaS tables: ${missingSaasTables.join(', ') || 'none'}.`
      );
    }

    if (missingTenantColumns.length === 0 && missingSaasTables.length === 0) {
      markAppliedStmt.run('0002_saas_multi_tenant.sql');
    }
  }

  for (const filename of files) {
    if (isAppliedStmt.get(filename)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, filename), 'utf-8');
    const apply = database.transaction(() => {
      database.exec(sql);
      markAppliedStmt.run(filename);
    });
    apply();
  }
}

runMigrations(db);

export type SequenceEntity = 'student' | 'teacher' | 'transaction' | 'reversal';

/**
 * Generates a permanent, strictly monotonic ID that is never duplicated or reused.
 */
export function generateNextCode(entity: SequenceEntity): string {
  db.prepare('INSERT OR IGNORE INTO id_sequences (entity, last_value) VALUES (?, 0)').run(entity);
  db.prepare('UPDATE id_sequences SET last_value = last_value + 1 WHERE entity = ?').run(entity);
  const row = db
    .prepare('SELECT last_value FROM id_sequences WHERE entity = ?')
    .get(entity) as {last_value: number};

  const val = row.last_value;
  switch (entity) {
    case 'student':
      return `ST-${String(val).padStart(6, '0')}`;
    case 'teacher':
      return `TC-${String(val).padStart(4, '0')}`;
    case 'transaction':
      return `TXN-${String(val).padStart(6, '0')}`;
    case 'reversal':
      return `REV-${String(val).padStart(6, '0')}`;
  }
}

export function getSetting(key: string, defaultValue = '', tenantId = 1): string {
  const row = db
    .prepare('SELECT value FROM tenant_settings WHERE tenant_id = ? AND key = ?')
    .get(tenantId, key) as {value: string} | undefined;
  if (row) return row.value;
  if (tenantId === 1) {
    const fallback = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | {value: string}
      | undefined;
    if (fallback) return fallback.value;
  }
  return defaultValue;
}

export function setSetting(key: string, value: string, tenantId = 1): void {
  db.prepare(
    `INSERT INTO tenant_settings (tenant_id, key, value, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(tenantId, key, value);
  if (tenantId === 1) {
    db.prepare(
      `INSERT INTO settings (key, value, updated_at, tenant_id)
       VALUES (?, ?, datetime('now'), 1)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).run(key, value);
  }
}

export function getPlatformSetting(key: string, defaultValue = ''): string {
  const row = db.prepare('SELECT value FROM platform_settings WHERE key = ?').get(key) as
    | {value: string}
    | undefined;
  return row ? row.value : defaultValue;
}

export function setPlatformSetting(key: string, value: string): void {
  db.prepare(
    `INSERT INTO platform_settings (key, value, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(key, value);
}

export function seedDefaultTenantSettings(
  tenantId: number,
  tenantName: string,
  phone = '',
  address = ''
): void {
  const defaults: Array<[string, string]> = [
    ['center_name', tenantName],
    ['center_phone', phone],
    ['center_address', address],
    ['currency', getPlatformSetting('currency', 'EGP')],
    ['default_monthly_fee', '300'],
    ['allow_partial_payment', 'true'],
    ['allow_self_registration', 'true'],
  ];
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO tenant_settings (tenant_id, key, value, updated_at)
     VALUES (?, ?, ?, datetime('now'))`
  );
  for (const [k, v] of defaults) {
    stmt.run(tenantId, k, v);
  }
}

export function writeAuditLog(params: {
  tenantId?: number;
  userId?: number | null;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  details?: Record<string, unknown>;
  ipAddress?: string;
}): void {
  db.prepare(
    `INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, details_json, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.tenantId ?? 1,
    params.userId ?? null,
    params.action,
    params.entityType,
    params.entityId != null ? String(params.entityId) : '',
    JSON.stringify(params.details ?? {}),
    params.ipAddress ?? ''
  );
}

export function createNotification(params: {
  tenantId?: number;
  recipientRole: string;
  recipientUserId?: number | null;
  title: string;
  message: string;
  type?: string;
  relatedEntity?: string;
  relatedId?: number | null;
}): void {
  db.prepare(
    `INSERT INTO notifications (tenant_id, recipient_role, recipient_user_id, title, message, type, related_entity, related_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.tenantId ?? 1,
    params.recipientRole,
    params.recipientUserId ?? null,
    params.title,
    params.message,
    params.type ?? 'info',
    params.relatedEntity ?? '',
    params.relatedId ?? null
  );
}

export function recalculateMonthlyFeeStatus(
  baseAmount: number,
  discountAmount: number,
  paidAmount: number,
  isExempt: number
): {final_amount: number; remaining_amount: number; status: 'unpaid' | 'partial' | 'paid' | 'exempt'} {
  if (isExempt === 1) {
    return {
      final_amount: 0,
      remaining_amount: 0,
      status: 'exempt',
    };
  }
  const finalAmount = Math.max(0, Math.round((baseAmount - discountAmount) * 100) / 100);
  const safePaid = Math.max(0, Math.round(paidAmount * 100) / 100);
  const remaining = Math.max(0, Math.round((finalAmount - safePaid) * 100) / 100);

  let status: 'unpaid' | 'partial' | 'paid' | 'exempt' = 'unpaid';
  if (finalAmount === 0 || remaining === 0) {
    status = 'paid';
  } else if (safePaid > 0) {
    status = 'partial';
  }
  return {final_amount: finalAmount, remaining_amount: remaining, status};
}
