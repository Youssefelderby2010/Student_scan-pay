import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const dbPath = path.resolve(process.cwd(), process.env.DATABASE_PATH || 'data/student_scan_pay.sqlite');
fs.mkdirSync(path.dirname(dbPath), {recursive: true});

export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Apply Cloudflare D1-compatible initial migration
const migrationPath = path.resolve(process.cwd(), 'migrations/0001_initial_schema.sql');
const schemaSql = fs.readFileSync(migrationPath, 'utf-8');
db.exec(schemaSql);

export type SequenceEntity = 'student' | 'teacher' | 'transaction' | 'reversal';

/**
 * Generates a permanent, strictly monotonic ID that is never duplicated or reused.
 * Must be called inside a transaction or directly (SQLite serializes writes).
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

export function getSetting(key: string, defaultValue = ''): string {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | {value: string}
    | undefined;
  return row ? row.value : defaultValue;
}

export function setSetting(key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(key, value);
}

export function writeAuditLog(params: {
  userId?: number | null;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  details?: Record<string, unknown>;
  ipAddress?: string;
}): void {
  db.prepare(
    `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details_json, ip_address)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    params.userId ?? null,
    params.action,
    params.entityType,
    params.entityId != null ? String(params.entityId) : '',
    JSON.stringify(params.details ?? {}),
    params.ipAddress ?? ''
  );
}

export function createNotification(params: {
  recipientRole: string;
  recipientUserId?: number | null;
  title: string;
  message: string;
  type?: string;
  relatedEntity?: string;
  relatedId?: number | null;
}): void {
  db.prepare(
    `INSERT INTO notifications (recipient_role, recipient_user_id, title, message, type, related_entity, related_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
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
