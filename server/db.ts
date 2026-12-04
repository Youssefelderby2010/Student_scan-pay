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
  if (usersTableExists) {
    const userCols = database.prepare('PRAGMA table_info(users)').all() as Array<{name: string}>;
    if (userCols.some((c) => c.name === 'tenant_id') && !isAppliedStmt.get('0002_saas_multi_tenant.sql')) {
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

function tableExists(name: string): boolean {
  const row = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?")
    .get(name);
  return Boolean(row);
}

export function getSetting(key: string, defaultValue = '', tenantId = 'main_tenant'): string {
  const tid = String(tenantId || 'main_tenant');
  if (tableExists('tenant_settings')) {
    const row = db
      .prepare('SELECT value FROM tenant_settings WHERE tenant_id = ? AND key = ?')
      .get(tid, key) as {value: string} | undefined;
    if (row) return row.value;
  }
  if (tableExists('settings')) {
    const cols = db.prepare('PRAGMA table_info(settings)').all() as Array<{name: string}>;
    if (cols.some((c) => c.name === 'tenant_id')) {
      const scoped = db
        .prepare('SELECT value FROM settings WHERE key = ? AND tenant_id = ? LIMIT 1')
        .get(key, tid) as {value: string} | undefined;
      if (scoped) return scoped.value;
    }
    const fallback = db.prepare('SELECT value FROM settings WHERE key = ? LIMIT 1').get(key) as
      | {value: string}
      | undefined;
    if (fallback) return fallback.value;
  }
  return defaultValue;
}

export function setSetting(key: string, value: string, tenantId = 'main_tenant'): void {
  const tid = String(tenantId || 'main_tenant');
  const hasTenantSettings = tableExists('tenant_settings');
  if (hasTenantSettings) {
    db.prepare(
      `INSERT INTO tenant_settings (tenant_id, key, value, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).run(tid, key, value);
  }
  if (tableExists('settings') && (!hasTenantSettings || tid === 'main_tenant' || tid === '1')) {
    const cols = db.prepare('PRAGMA table_info(settings)').all() as Array<{name: string}>;
    const hasTid = cols.some((c) => c.name === 'tenant_id');
    const hasUpdated = cols.some((c) => c.name === 'updated_at');
    if (hasTid) {
      const upd = db
        .prepare(
          hasUpdated
            ? `UPDATE settings SET value = ?, updated_at = datetime('now') WHERE key = ? AND tenant_id = ?`
            : `UPDATE settings SET value = ? WHERE key = ? AND tenant_id = ?`
        )
        .run(value, key, tid);
      if (upd.changes === 0) {
        db.prepare(
          hasUpdated
            ? `INSERT OR REPLACE INTO settings (key, value, updated_at, tenant_id) VALUES (?, ?, datetime('now'), ?)`
            : `INSERT OR REPLACE INTO settings (key, value, tenant_id) VALUES (?, ?, ?)`
        ).run(key, value, tid);
      }
    } else if (hasUpdated) {
      db.prepare(
        `INSERT INTO settings (key, value, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
      ).run(key, value);
    } else {
      db.prepare(
        `INSERT INTO settings (key, value)
         VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      ).run(key, value);
    }
  }
}

export function getPlatformSetting(key: string, defaultValue = ''): string {
  if (!tableExists('platform_settings')) return defaultValue;
  const row = db.prepare('SELECT value FROM platform_settings WHERE key = ?').get(key) as
    | {value: string}
    | undefined;
  return row ? row.value : defaultValue;
}

export function setPlatformSetting(key: string, value: string): void {
  if (!tableExists('platform_settings')) return;
  db.prepare(
    `INSERT INTO platform_settings (key, value, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(key, value);
}

export function seedDefaultTenantSettings(
  tenantId: string,
  tenantName: string,
  phone = '',
  address = ''
): void {
  if (!tableExists('tenant_settings')) return;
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
    stmt.run(String(tenantId), k, v);
  }
}

export function writeAuditLog(params: {
  tenantId?: string;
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
    String(params.tenantId ?? 'main_tenant'),
    params.userId ?? null,
    params.action,
    params.entityType,
    params.entityId != null ? String(params.entityId) : '',
    JSON.stringify(params.details ?? {}),
    params.ipAddress ?? ''
  );
}

export function createNotification(params: {
  tenantId?: string;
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
    String(params.tenantId ?? 'main_tenant'),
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
