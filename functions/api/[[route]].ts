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

interface AuthUser {
  id: number;
  username: string;
  full_name: string;
  phone: string;
  role: Role;
  teacher_id: number | null;
  student_id: number | null;
  status: string;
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
// D1 Database Helpers
// ============================================================================
async function getSetting(db: D1Database, key: string, defaultValue = ''): Promise<string> {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{value: string}>();
  return row ? row.value : defaultValue;
}

async function setSetting(db: D1Database, key: string, value: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    )
    .bind(key, value)
    .run();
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
    userId?: number | null;
    action: string;
    entityType: string;
    entityId?: string | number | null;
    details?: Record<string, unknown>;
    ipAddress?: string;
  }
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details_json, ip_address)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(
      params.userId ?? null,
      params.action,
      params.entityType,
      params.entityId != null ? String(params.entityId) : '',
      JSON.stringify(params.details ?? {}),
      params.ipAddress ?? ''
    )
    .run();
}

async function createSession(db: D1Database, userId: number): Promise<string> {
  const rawToken = randomHex(32);
  const tokenHash = await sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + 7 * 86400 * 1000).toISOString();
  await db
    .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(tokenHash, userId, expiresAt)
    .run();
  return rawToken;
}

async function authenticate(
  request: Request,
  db: D1Database
): Promise<{user: AuthUser; tokenHash: string} | null> {
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT u.id, u.username, u.full_name, u.phone, u.role, u.teacher_id, u.student_id, u.status, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .bind(tokenHash)
    .first<AuthUser & {expires_at: string}>();

  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    return null;
  }
  if (row.status !== 'active') return null;
  const {expires_at: _exp, ...user} = row;
  return {user, tokenHash};
}

function hasRole(user: AuthUser, roles: Role[]): boolean {
  return roles.includes(user.role);
}

async function getStudentFullDetails(db: D1Database, studentId: number) {
  const student = await db
    .prepare(
      `SELECT id, student_code, qr_token, full_name, phone, parent_phone,
              stage, grade, school_name, address, photo_data, status,
              custom_monthly_fee, notes, created_at, approved_at
       FROM students WHERE id = ?`
    )
    .bind(studentId)
    .first<Record<string, unknown>>();
  if (!student) return null;

  const [groupsRes, attendanceRes, subscriptionsRes, paymentsRes, totals] = await Promise.all([
    db
      .prepare(
        `SELECT sg.id as enrollment_id, sg.group_id, sg.custom_monthly_fee, sg.enrolled_at,
                g.name as group_name, g.days_of_week, g.start_time, g.end_time, g.monthly_fee,
                t.id as teacher_id, t.full_name as teacher_name, t.subject
         FROM student_groups sg
         JOIN groups g ON g.id = sg.group_id
         JOIN teachers t ON t.id = g.teacher_id
         WHERE sg.student_id = ? AND sg.status = 'active'`
      )
      .bind(studentId)
      .all(),
    db
      .prepare(
        `SELECT a.id, a.session_date, a.scanned_at, a.method, g.name as group_name, t.full_name as teacher_name
         FROM attendance a
         JOIN groups g ON g.id = a.group_id
         JOIN teachers t ON t.id = g.teacher_id
         WHERE a.student_id = ?
         ORDER BY a.session_date DESC, a.scanned_at DESC
         LIMIT 100`
      )
      .bind(studentId)
      .all(),
    db
      .prepare(
        `SELECT mf.*, g.name as group_name, t.full_name as teacher_name
         FROM monthly_fees mf
         JOIN groups g ON g.id = mf.group_id
         JOIN teachers t ON t.id = g.teacher_id
         WHERE mf.student_id = ?
         ORDER BY mf.billing_month DESC`
      )
      .bind(studentId)
      .all(),
    db
      .prepare(
        `SELECT p.*, g.name as group_name, t.full_name as teacher_name,
                pr.reversal_number, pr.reason as reversal_reason
         FROM payments p
         JOIN groups g ON g.id = p.group_id
         JOIN teachers t ON t.id = p.teacher_id
         LEFT JOIN payment_reversals pr ON pr.payment_id = p.id
         WHERE p.student_id = ?
         ORDER BY p.created_at DESC`
      )
      .bind(studentId)
      .all(),
    db
      .prepare(
        `SELECT
          COALESCE((SELECT SUM(amount) FROM payments WHERE student_id = ? AND is_reversed = 0), 0) as total_paid,
          COALESCE((SELECT SUM(remaining_amount) FROM monthly_fees WHERE student_id = ? AND status IN ('unpaid', 'partial')), 0) as outstanding_balance`
      )
      .bind(studentId, studentId)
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
    // =======================================================================
    // 1. AUTHENTICATION & FIRST-RUN SETUP
    // =======================================================================
    if (path === '/auth/status' && method === 'GET') {
      const adminRow = await db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin'`).first<{c: number}>();
      const [rawCenterName, currencyLabel, regOpen] = await Promise.all([
        getSetting(db, 'center_name', 'Scan & Pay'),
        getSetting(db, 'currency_label', 'ج.م'),
        getSetting(db, 'registration_open', '1'),
      ]);
      const centerName =
        !rawCenterName || /^(student\s+scan\s*&\s*pay|arqam|arqm|أرقام)$/i.test(rawCenterName.trim())
          ? 'Scan & Pay'
          : rawCenterName;
      const hasEnv = Boolean(env.ADMIN_INITIAL_PASSWORD?.trim());
      return json({
        needsInitialSetup: (adminRow?.c || 0) === 0,
        hasEnvAdminPassword: hasEnv,
        centerName,
        currencyLabel,
        registrationOpen: regOpen === '1',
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
          `INSERT INTO users (username, full_name, phone, password_hash, role, status)
           VALUES (?, ?, ?, ?, 'admin', 'active')`
        )
        .bind(username, fullName, phone, hashed)
        .run();
      const adminId = ins.meta.last_row_id;
      if (centerName) {
        await setSetting(db, 'center_name', centerName);
      }
      await writeAuditLog(db, {
        userId: adminId,
        action: 'ADMIN_INITIAL_SETUP',
        entityType: 'user',
        entityId: adminId,
        details: {username},
        ipAddress: ip,
      });

      const token = await createSession(db, adminId);
      const user = await db
        .prepare('SELECT id, username, full_name, phone, role, teacher_id, student_id, status FROM users WHERE id = ?')
        .bind(adminId)
        .first<AuthUser>();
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
        let adminRow = await db
          .prepare(`SELECT id, username, full_name, phone, role, teacher_id, student_id, status FROM users WHERE role = 'admin' LIMIT 1`)
          .first<AuthUser>();
        if (!adminRow) {
          const hashed = await hashPasswordWeb(envAdminPass);
          const ins = await db
            .prepare(`INSERT INTO users (username, full_name, phone, password_hash, role, status) VALUES ('admin', 'مدير النظام', '', ?, 'admin', 'active')`)
            .bind(hashed)
            .run();
          adminRow = await db
            .prepare('SELECT id, username, full_name, phone, role, teacher_id, student_id, status FROM users WHERE id = ?')
            .bind(ins.meta.last_row_id)
            .first<AuthUser>();
        }
        if (adminRow) {
          const token = await createSession(db, adminRow.id);
          return json({token, user: adminRow});
        }
      }

      const candidates = await db
        .prepare(
          `SELECT u.*, s.status as student_status
           FROM users u
           LEFT JOIN students s ON s.id = u.student_id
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
      const token = await createSession(db, userId);
      await writeAuditLog(db, {
        userId,
        action: 'USER_LOGIN',
        entityType: 'user',
        entityId: userId,
        details: {role: matchedRow.role},
        ipAddress: ip,
      });

      return json({
        token,
        user: {
          id: userId,
          username: matchedRow.username,
          full_name: matchedRow.full_name,
          phone: matchedRow.phone,
          role: matchedRow.role,
          teacher_id: matchedRow.teacher_id,
          student_id: matchedRow.student_id,
          status: matchedRow.status,
        },
      });
    }

    // Public Password Reset Request (Students & Staff — zero enumeration, rate limited)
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
            `SELECT s.id as student_id, s.student_code, s.full_name, u.id as user_id
             FROM students s
             JOIN users u ON u.student_id = s.id AND u.role = 'student'
             WHERE s.status = 'approved' AND u.status = 'active'
               AND (UPPER(s.student_code) = ? OR (s.phone != '' AND s.phone = ?))
             LIMIT 1`
          )
          .bind(upperCode, phone || '__no_phone__')
          .first<{student_id: number; student_code: string; full_name: string; user_id: number}>();

        if (studentRow) {
          const notifMsg = note
            ? `الطالب ${studentRow.full_name} (${studentRow.student_code}) طلب إعادة تعيين كلمة المرور. ملاحظة: ${note}`
            : `الطالب ${studentRow.full_name} (${studentRow.student_code}) طلب إعادة تعيين كلمة المرور.`;
          await db
            .prepare(
              `INSERT INTO notifications (recipient_role, title, message, type, related_entity, related_id)
               VALUES ('admin', 'طلب إعادة تعيين كلمة مرور طالب', ?, 'password_reset', 'student', ?)`
            )
            .bind(notifMsg, studentRow.student_id)
            .run();
          await writeAuditLog(db, {
            userId: null,
            action: 'PASSWORD_RESET_REQUESTED',
            entityType: 'student',
            entityId: studentRow.student_id,
            details: {accountType: 'student', studentCode: studentRow.student_code},
            ipAddress: safeIp,
          });
        } else {
          await writeAuditLog(db, {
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
          `SELECT id, username, full_name, role
           FROM users
           WHERE LOWER(username) = ?
             AND role IN ('teacher', 'accountant', 'attendance_operator')
             AND status = 'active'
           LIMIT 1`
        )
        .bind(lowerUsername)
        .first<{id: number; username: string; full_name: string; role: string}>();

      if (staffRow) {
        const notifMsg = note
          ? `المستخدم ${staffRow.full_name} (${staffRow.username}) طلب إعادة تعيين كلمة المرور. ملاحظة: ${note}`
          : `المستخدم ${staffRow.full_name} (${staffRow.username}) طلب إعادة تعيين كلمة المرور.`;
        await db
          .prepare(
            `INSERT INTO notifications (recipient_role, title, message, type, related_entity, related_id)
             VALUES ('admin', 'طلب إعادة تعيين كلمة مرور موظف/معلم', ?, 'password_reset', 'user', ?)`
          )
          .bind(notifMsg, staffRow.id)
          .run();
        await writeAuditLog(db, {
          userId: null,
          action: 'PASSWORD_RESET_REQUESTED',
          entityType: 'user',
          entityId: staffRow.id,
          details: {accountType: 'staff', username: staffRow.username, role: staffRow.role},
          ipAddress: safeIp,
        });
      } else {
        await writeAuditLog(db, {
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
          .prepare(`SELECT id, username, status FROM users WHERE LOWER(username) = ? AND role = 'admin' LIMIT 1`)
          .bind(username)
          .first<{id: number; username: string; status: string}>(),
      ]);

      if (!keyValid || !adminUser || adminUser.status !== 'active') {
        await writeAuditLog(db, {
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
    // 2. PUBLIC STUDENT SELF-REGISTRATION
    // =======================================================================
    if (path === '/public/registration-options' && method === 'GET') {
      const [regOpen, centerName, currencyLabel, teachersRes, groupsRes] = await Promise.all([
        getSetting(db, 'registration_open', '1'),
        getSetting(db, 'center_name', 'Scan & Pay'),
        getSetting(db, 'currency_label', 'ج.م'),
        db.prepare(`SELECT id, teacher_code, full_name, subject FROM teachers WHERE status = 'active' ORDER BY full_name ASC`).all(),
        db
          .prepare(
            `SELECT g.id, g.name, g.teacher_id, t.full_name as teacher_name, g.stage, g.grade,
                    g.days_of_week, g.start_time, g.end_time, g.monthly_fee, g.max_capacity,
                    (SELECT COUNT(*) FROM student_groups sg WHERE sg.group_id = g.id AND sg.status = 'active') as enrolled_count
             FROM groups g
             JOIN teachers t ON t.id = g.teacher_id
             WHERE g.status = 'active' AND t.status = 'active'
             ORDER BY g.stage ASC, g.grade ASC, g.name ASC`
          )
          .all(),
      ]);
      return json({
        registrationOpen: regOpen === '1',
        centerName,
        currencyLabel,
        teachers: teachersRes.results,
        groups: groupsRes.results,
      });
    }

    if (path === '/public/register' && method === 'POST') {
      if ((await getSetting(db, 'registration_open', '1')) !== '1') {
        return json({error: 'التسجيل الذاتي مغلق حالياً من قبل الإدارة.'}, 403);
      }
      const body = await readJsonBody(request);
      const fullName = cleanText(body.full_name, 140);
      const phone = normalizePhone(body.phone);
      const parentPhone = normalizePhone(body.parent_phone);
      const stage = cleanText(body.stage, 80);
      const grade = cleanText(body.grade, 80);
      const schoolName = cleanText(body.school_name, 140);
      const address = cleanText(body.address, 200);
      const preferredTeacherId = body.preferred_teacher_id ? Number(body.preferred_teacher_id) : null;
      const preferredGroupId = body.preferred_group_id ? Number(body.preferred_group_id) : null;
      const consentAccepted = Boolean(body.consent_accepted);
      const password = typeof body.password === 'string' ? body.password : '';

      if (fullName.length < 4) return json({error: 'يرجى إدخال الاسم العربي الثلاثي أو الرباعي بشكل صحيح.'}, 400);
      if (!isValidPhone(phone)) return json({error: 'رقم هاتف الطالب غير صحيح. يرجى إدخال رقم موبايل صحيح.'}, 400);
      if (!isValidPhone(parentPhone)) return json({error: 'رقم هاتف ولي الأمر غير صحيح. يرجى إدخال رقم موبايل صحيح.'}, 400);
      if (!stage || !grade) return json({error: 'يرجى اختيار المرحلة الدراسية والصف الدراسي.'}, 400);
      if (!consentAccepted) return json({error: 'يجب الموافقة على إقرار صحة البيانات قبل تأكيد التسجيل.'}, 400);
      if (password.length < 6) return json({error: 'يرجى اختيار كلمة مرور لحساب الطالب (6 أحرف على الأقل).'}, 400);

      let photoData = '';
      try {
        photoData = validatePhotoDataUrl(body.photo_data);
      } catch (e: unknown) {
        return json({error: e instanceof Error ? e.message : 'صورة غير صالحة.'}, 400);
      }

      const existingPhone = await db
        .prepare('SELECT id, student_code, status FROM students WHERE phone = ?')
        .bind(phone)
        .first<{id: number; student_code: string; status: string}>();
      if (existingPhone) {
        const msg =
          existingPhone.status === 'pending'
            ? `لديك طلب تسجيل سابق قيد المراجعة بكود ${existingPhone.student_code}.`
            : `رقم الهاتف مسجل بالفعل في النظام بكود ${existingPhone.student_code}.`;
        return json({error: msg}, 409);
      }

      const existingSame = await db
        .prepare('SELECT id, student_code FROM students WHERE full_name = ? AND parent_phone = ?')
        .bind(fullName, parentPhone)
        .first<{id: number; student_code: string}>();
      if (existingSame) {
        return json({error: `يوجد تسجيل مطابق بالفعل لهذا الطالب ورقم ولي الأمر (${existingSame.student_code}).`}, 409);
      }

      const studentCode = await nextD1Code(db, 'student');
      const qrToken = generateQrToken();
      const passHash = await hashPasswordWeb(password);

      const ins = await db
        .prepare(
          `INSERT INTO students (
            student_code, qr_token, full_name, phone, parent_phone,
            stage, grade, school_name, address, photo_data, status, consent_accepted
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1)`
        )
        .bind(studentCode, qrToken, fullName, phone, parentPhone, stage, grade, schoolName, address, photoData)
        .run();
      const studentId = ins.meta.last_row_id;

      await db.batch([
        db
          .prepare(`INSERT INTO users (username, full_name, phone, password_hash, role, student_id, status) VALUES (?, ?, ?, ?, 'student', ?, 'pending')`)
          .bind(studentCode, fullName, phone, passHash, studentId),
        db
          .prepare(`INSERT INTO student_registration_requests (student_id, preferred_teacher_id, preferred_group_id, status) VALUES (?, ?, ?, 'pending')`)
          .bind(studentId, preferredTeacherId, preferredGroupId),
        db
          .prepare(`INSERT INTO notifications (recipient_role, title, message, type, related_entity, related_id) VALUES ('admin', 'طلب تسجيل طالب جديد', ?, 'registration', 'student', ?)`)
          .bind(`قام الطالب ${fullName} بالتسجيل (${studentCode}) وبانتظار موافقة الإدارة.`, studentId),
      ]);

      await writeAuditLog(db, {
        action: 'STUDENT_SELF_REGISTERED',
        entityType: 'student',
        entityId: studentId,
        details: {studentCode, fullName, phone},
        ipAddress: ip,
      });

      return json(
        {
          student_id: studentId,
          student_code: studentCode,
          status: 'pending',
          message:
            'تم استلام طلب التسجيل بنجاح وتوليد رقمك التعريفي الدائم. لا يتم إرسال رسائل SMS، وحسابك الآن قيد المراجعة وسيتم تفعيله فور موافقة الإدارة.',
        },
        201
      );
    }

    // =======================================================================
    // AUTHENTICATED ENDPOINTS GUARD
    // =======================================================================
    const auth = await authenticate(request, db);
    if (!auth) {
      return json({error: 'يرجى تسجيل الدخول أولاً.'}, 401);
    }
    const {user, tokenHash} = auth;

    if (path === '/auth/logout' && method === 'POST') {
      await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
      return json({success: true});
    }

    if (path === '/auth/me' && method === 'GET') {
      const [centerName, currencyLabel] = await Promise.all([
        getSetting(db, 'center_name', 'Scan & Pay'),
        getSetting(db, 'currency_label', 'ج.م'),
      ]);
      return json({user, centerName, currencyLabel});
    }

    // =======================================================================
    // 3. DASHBOARD & NOTIFICATIONS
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
          db.prepare(`SELECT COUNT(*) as c FROM groups WHERE teacher_id = ? AND status != 'archived'`).bind(tid).first<{c: number}>(),
          db.prepare(`SELECT COUNT(DISTINCT sg.student_id) as c FROM student_groups sg JOIN groups g ON g.id = sg.group_id JOIN students s ON s.id = sg.student_id WHERE g.teacher_id = ? AND sg.status = 'active' AND s.status = 'approved'`).bind(tid).first<{c: number}>(),
          db.prepare(`SELECT COUNT(*) as c FROM attendance a JOIN groups g ON g.id = a.group_id WHERE g.teacher_id = ? AND a.session_date = ?`).bind(tid, today).first<{c: number}>(),
          db.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM payments WHERE teacher_id = ? AND billing_month = ? AND is_reversed = 0`).bind(tid, currentMonth).first<{total: number}>(),
          db.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM payments WHERE teacher_id = ? AND is_reversed = 0`).bind(tid).first<{total: number}>(),
          db.prepare(`SELECT COALESCE(SUM(mf.final_amount), 0) as total FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id WHERE g.teacher_id = ? AND mf.billing_month = ?`).bind(tid, currentMonth).first<{total: number}>(),
          db.prepare(`SELECT COALESCE(SUM(mf.remaining_amount), 0) as total FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id WHERE g.teacher_id = ? AND mf.status IN ('unpaid', 'partial')`).bind(tid).first<{total: number}>(),
          db.prepare(`SELECT p.id, p.transaction_number, p.amount, p.payment_method, p.payment_date, p.billing_month, p.is_reversed, s.full_name as student_name, s.student_code, g.name as group_name FROM payments p JOIN students s ON s.id = p.student_id JOIN groups g ON g.id = p.group_id WHERE p.teacher_id = ? ORDER BY p.created_at DESC LIMIT 6`).bind(tid).all(),
          db.prepare(`SELECT DISTINCT s.id as student_id, s.student_code, s.full_name, s.phone, s.stage, s.grade, s.status, s.created_at, g.name as preferred_group_name FROM student_groups sg JOIN groups g ON g.id = sg.group_id JOIN students s ON s.id = sg.student_id WHERE g.teacher_id = ? AND sg.status = 'active' AND s.status != 'archived' ORDER BY s.created_at DESC LIMIT 6`).bind(tid).all(),
          db.prepare(`SELECT billing_month, COUNT(*) as tx_count, COALESCE(SUM(amount), 0) as collected FROM payments WHERE teacher_id = ? AND is_reversed = 0 GROUP BY billing_month ORDER BY billing_month DESC LIMIT 6`).bind(tid).all<{billing_month: string; tx_count: number; collected: number}>(),
          db.prepare(`SELECT mf.billing_month, COALESCE(SUM(mf.final_amount), 0) as billed, COALESCE(SUM(mf.remaining_amount), 0) as remaining FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id WHERE g.teacher_id = ? GROUP BY mf.billing_month ORDER BY mf.billing_month DESC LIMIT 6`).bind(tid).all<{billing_month: string; billed: number; remaining: number}>(),
          db.prepare(`SELECT mf.status, COUNT(*) as count, COALESCE(SUM(mf.final_amount), 0) as total_billed, COALESCE(SUM(mf.paid_amount), 0) as total_paid, COALESCE(SUM(mf.remaining_amount), 0) as total_remaining FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id WHERE g.teacher_id = ? AND mf.billing_month = ? GROUP BY mf.status`).bind(tid, currentMonth).all(),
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
        db.prepare(`SELECT COUNT(*) as c FROM students WHERE status != 'archived'`).first<{c: number}>(),
        db.prepare(`SELECT COUNT(*) as c FROM student_registration_requests WHERE status = 'pending'`).first<{c: number}>(),
        db.prepare(`SELECT COUNT(*) as c FROM students WHERE status = 'approved'`).first<{c: number}>(),
        db.prepare(`SELECT COUNT(*) as c FROM teachers WHERE status = 'active'`).first<{c: number}>(),
        db.prepare(`SELECT COUNT(*) as c FROM groups WHERE status = 'active'`).first<{c: number}>(),
        db.prepare(`SELECT COUNT(*) as c FROM attendance WHERE session_date = ?`).bind(today).first<{c: number}>(),
        db.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM payments WHERE billing_month = ? AND is_reversed = 0`).bind(currentMonth).first<{total: number}>(),
        db.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM payments WHERE is_reversed = 0`).first<{total: number}>(),
        db.prepare(`SELECT COALESCE(SUM(final_amount), 0) as total FROM monthly_fees WHERE billing_month = ?`).bind(currentMonth).first<{total: number}>(),
        db.prepare(`SELECT COALESCE(SUM(remaining_amount), 0) as total FROM monthly_fees WHERE status IN ('unpaid', 'partial')`).first<{total: number}>(),
        db.prepare(`SELECT r.id as request_id, r.status, r.created_at, s.id as student_id, s.student_code, s.full_name, s.phone, s.stage, s.grade, t.full_name as preferred_teacher_name, g.name as preferred_group_name FROM student_registration_requests r JOIN students s ON s.id = r.student_id LEFT JOIN teachers t ON t.id = r.preferred_teacher_id LEFT JOIN groups g ON g.id = r.preferred_group_id ORDER BY r.created_at DESC LIMIT 6`).all(),
        db.prepare(`SELECT s.id as student_id, s.student_code, s.full_name, s.phone, s.stage, s.grade, s.status, s.created_at, (SELECT g.name FROM student_groups sg JOIN groups g ON g.id = sg.group_id WHERE sg.student_id = s.id AND sg.status = 'active' LIMIT 1) as preferred_group_name FROM students s WHERE s.status != 'archived' ORDER BY s.created_at DESC LIMIT 6`).all(),
        db.prepare(`SELECT p.id, p.transaction_number, p.amount, p.payment_method, p.payment_date, p.billing_month, p.is_reversed, s.full_name as student_name, s.student_code, g.name as group_name, t.full_name as teacher_name FROM payments p JOIN students s ON s.id = p.student_id JOIN groups g ON g.id = p.group_id JOIN teachers t ON t.id = p.teacher_id ORDER BY p.created_at DESC LIMIT 6`).all(),
        db.prepare(`SELECT billing_month, COUNT(*) as tx_count, COALESCE(SUM(amount), 0) as collected FROM payments WHERE is_reversed = 0 GROUP BY billing_month ORDER BY billing_month DESC LIMIT 6`).all<{billing_month: string; tx_count: number; collected: number}>(),
        db.prepare(`SELECT billing_month, COALESCE(SUM(final_amount), 0) as billed, COALESCE(SUM(remaining_amount), 0) as remaining FROM monthly_fees GROUP BY billing_month ORDER BY billing_month DESC LIMIT 6`).all<{billing_month: string; billed: number; remaining: number}>(),
        db.prepare(`SELECT status, COUNT(*) as count, COALESCE(SUM(final_amount), 0) as total_billed, COALESCE(SUM(paid_amount), 0) as total_paid, COALESCE(SUM(remaining_amount), 0) as total_remaining FROM monthly_fees WHERE billing_month = ? GROUP BY status`).bind(currentMonth).all(),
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

    if (path === '/notifications' && method === 'GET') {
      const rows = await db
        .prepare(`SELECT * FROM notifications WHERE recipient_user_id = ? OR (recipient_user_id IS NULL AND recipient_role = ?) ORDER BY created_at DESC LIMIT 30`)
        .bind(user.id, user.role)
        .all();
      return json({notifications: rows.results});
    }

    let m: RegExpMatchArray | null;
    if ((m = path.match(/^\/notifications\/(\d+)\/read$/)) && method === 'PATCH') {
      await db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').bind(Number(m[1])).run();
      return json({success: true});
    }

    if (path === '/notifications/read-all' && method === 'POST') {
      await db
        .prepare(`UPDATE notifications SET is_read = 1 WHERE recipient_user_id = ? OR (recipient_user_id IS NULL AND recipient_role = ?)`)
        .bind(user.id, user.role)
        .run();
      return json({success: true});
    }

    // =======================================================================
    // 4. REGISTRATIONS
    // =======================================================================
    if (path === '/registrations' && method === 'GET') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const status = url.searchParams.get('status') || 'all';
      const params: unknown[] = [];
      let where = '';
      if (status !== 'all' && ['pending', 'approved', 'rejected'].includes(status)) {
        where = 'WHERE r.status = ?';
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
           JOIN students s ON s.id = r.student_id
           LEFT JOIN teachers t ON t.id = r.preferred_teacher_id
           LEFT JOIN groups g ON g.id = r.preferred_group_id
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
        .prepare('SELECT * FROM student_registration_requests WHERE id = ?')
        .bind(reqId)
        .first<{id: number; student_id: number; preferred_group_id: number | null; status: string}>();
      if (!regRow) return json({error: 'طلب التسجيل غير موجود.'}, 404);
      if (regRow.status === 'approved') return json({error: 'تمت الموافقة على هذا الطلب مسبقاً.'}, 400);

      const targetGroups = groupIds.length > 0 ? groupIds : regRow.preferred_group_id ? [regRow.preferred_group_id] : [];
      const currentMonth = getCurrentBillingMonth();
      const defaultFee = parsePositiveNumber(await getSetting(db, 'default_monthly_fee', '300'), 300);

      const stmts: D1PreparedStatement[] = [
        db
          .prepare(`UPDATE student_registration_requests SET status = 'approved', review_notes = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?`)
          .bind(reviewNotes, user.id, reqId),
        db
          .prepare(`UPDATE students SET status = 'approved', approved_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`)
          .bind(regRow.student_id),
        db
          .prepare(`UPDATE users SET status = 'active', updated_at = datetime('now') WHERE student_id = ? AND role = 'student'`)
          .bind(regRow.student_id),
        db
          .prepare(`UPDATE notifications SET is_read = 1 WHERE related_entity = 'student' AND related_id = ?`)
          .bind(regRow.student_id),
      ];

      for (const gid of targetGroups) {
        const groupRow = await db.prepare('SELECT id, monthly_fee FROM groups WHERE id = ?').bind(gid).first<{id: number; monthly_fee: number}>();
        if (!groupRow) continue;
        stmts.push(
          db
            .prepare(`INSERT INTO student_groups (student_id, group_id, status) VALUES (?, ?, 'active') ON CONFLICT(student_id, group_id) DO UPDATE SET status = 'active'`)
            .bind(regRow.student_id, gid)
        );
        if (generateCurrentFee) {
          const baseAmount = groupRow.monthly_fee ?? defaultFee;
          const calc = recalculateMonthlyFeeStatus(baseAmount, 0, 0, 0);
          stmts.push(
            db
              .prepare(
                `INSERT OR IGNORE INTO monthly_fees (student_id, group_id, billing_month, base_amount, discount_amount, final_amount, paid_amount, remaining_amount, is_exempt, status)
                 VALUES (?, ?, ?, ?, 0, ?, 0, ?, 0, ?)`
              )
              .bind(regRow.student_id, gid, currentMonth, baseAmount, calc.final_amount, calc.remaining_amount, calc.status)
          );
        }
      }
      await db.batch(stmts);
      await writeAuditLog(db, {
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
        .prepare('SELECT * FROM student_registration_requests WHERE id = ?')
        .bind(reqId)
        .first<{id: number; student_id: number; status: string}>();
      if (!regRow) return json({error: 'طلب التسجيل غير موجود.'}, 404);

      await db.batch([
        db
          .prepare(`UPDATE student_registration_requests SET status = 'rejected', review_notes = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?`)
          .bind(reviewNotes, user.id, reqId),
        db.prepare(`UPDATE students SET status = 'rejected', updated_at = datetime('now') WHERE id = ?`).bind(regRow.student_id),
        db.prepare(`UPDATE users SET status = 'inactive', updated_at = datetime('now') WHERE student_id = ? AND role = 'student'`).bind(regRow.student_id),
        db.prepare(`UPDATE notifications SET is_read = 1 WHERE related_entity = 'student' AND related_id = ?`).bind(regRow.student_id),
      ]);
      await writeAuditLog(db, {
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
    // 5. STUDENT PORTAL & STUDENTS MANAGEMENT
    // =======================================================================
    if (path === '/student/me' && method === 'GET') {
      if (!hasRole(user, ['student'])) return json({error: 'غير مصرح.'}, 403);
      if (!user.student_id) return json({error: 'ملف الطالب غير مرتبط بهذا الحساب.'}, 404);
      const detail = await getStudentFullDetails(db, user.student_id);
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

      const conditions: string[] = [];
      const params: unknown[] = [];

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
        conditions.push(`EXISTS (SELECT 1 FROM student_groups sg WHERE sg.student_id = s.id AND sg.group_id = ? AND sg.status = 'active')`);
        params.push(groupId);
      }
      if (user.role === 'teacher' && user.teacher_id != null) {
        conditions.push(`EXISTS (SELECT 1 FROM student_groups sg JOIN groups g ON g.id = sg.group_id WHERE sg.student_id = s.id AND g.teacher_id = ? AND sg.status = 'active')`);
        params.push(user.teacher_id);
      }

      const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const [studentsRes, allLinksRes] = await Promise.all([
        db
          .prepare(
            `SELECT s.id, s.student_code, s.qr_token, s.full_name, s.phone, s.parent_phone,
                    s.stage, s.grade, s.school_name, s.address, s.photo_data, s.status,
                    s.custom_monthly_fee, s.notes, s.created_at, s.approved_at,
                    (SELECT COALESCE(SUM(mf.remaining_amount), 0) FROM monthly_fees mf WHERE mf.student_id = s.id AND mf.status IN ('unpaid', 'partial')) as outstanding_balance,
                    (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.student_id = s.id AND p.is_reversed = 0) as total_paid
             FROM students s ${whereSql} ORDER BY s.id DESC`
          )
          .bind(...params)
          .all<Record<string, unknown>>(),
        db
          .prepare(
            `SELECT sg.student_id, sg.group_id, sg.custom_monthly_fee, g.name as group_name, g.monthly_fee,
                    t.id as teacher_id, t.full_name as teacher_name
             FROM student_groups sg
             JOIN groups g ON g.id = sg.group_id
             JOIN teachers t ON t.id = g.teacher_id
             WHERE sg.status = 'active'`
          )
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

      const dup = await db.prepare('SELECT student_code FROM students WHERE phone = ?').bind(phone).first<{student_code: string}>();
      if (dup) return json({error: `رقم الهاتف مسجل بالفعل للطالب ${dup.student_code}.`}, 409);

      const currentMonth = getCurrentBillingMonth();
      const defaultFee = parsePositiveNumber(await getSetting(db, 'default_monthly_fee', '300'), 300);
      const studentCode = await nextD1Code(db, 'student');
      const qrToken = generateQrToken();
      const passHash = await hashPasswordWeb(password);

      const ins = await db
        .prepare(
          `INSERT INTO students (
            student_code, qr_token, full_name, phone, parent_phone,
            stage, grade, school_name, address, photo_data,
            status, custom_monthly_fee, consent_accepted, notes, approved_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, 1, ?, datetime('now'))`
        )
        .bind(studentCode, qrToken, fullName, phone, parentPhone, stage, grade, schoolName, address, photoData, customFee, notes)
        .run();
      const studentId = ins.meta.last_row_id;

      const stmts: D1PreparedStatement[] = [
        db
          .prepare(`INSERT INTO users (username, full_name, phone, password_hash, role, student_id, status) VALUES (?, ?, ?, ?, 'student', ?, 'active')`)
          .bind(studentCode, fullName, phone, passHash, studentId),
      ];
      for (const gid of groupIds) {
        const groupRow = await db.prepare('SELECT id, monthly_fee FROM groups WHERE id = ?').bind(gid).first<{id: number; monthly_fee: number}>();
        if (!groupRow) continue;
        stmts.push(db.prepare(`INSERT OR IGNORE INTO student_groups (student_id, group_id, status) VALUES (?, ?, 'active')`).bind(studentId, gid));
        const baseAmount = customFee ?? groupRow.monthly_fee ?? defaultFee;
        const calc = recalculateMonthlyFeeStatus(baseAmount, 0, 0, 0);
        stmts.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO monthly_fees (student_id, group_id, billing_month, base_amount, discount_amount, final_amount, paid_amount, remaining_amount, is_exempt, status)
               VALUES (?, ?, ?, ?, 0, ?, 0, ?, 0, ?)`
            )
            .bind(studentId, gid, currentMonth, baseAmount, calc.final_amount, calc.remaining_amount, calc.status)
        );
      }
      await db.batch(stmts);
      await writeAuditLog(db, {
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

      const allGroupsRes = await db.prepare(`SELECT id, name FROM groups WHERE status = 'active'`).all<{id: number; name: string}>();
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
            `INSERT INTO students (student_code, qr_token, full_name, phone, parent_phone, stage, grade, school_name, address, status, consent_accepted, approved_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', 1, datetime('now'))`
          )
          .bind(studentCode, qrToken, fullName, phone, safeParent, stage, grade, schoolName, address)
          .run();
        const studentId = ins.meta.last_row_id;

        const batchStmts: D1PreparedStatement[] = [
          db
            .prepare(`INSERT INTO users (username, full_name, phone, password_hash, role, student_id, status) VALUES (?, ?, ?, ?, 'student', ?, 'active')`)
            .bind(studentCode, fullName, phone, passHash, studentId),
        ];
        if (groupName) {
          const matchedGid = groupNameMap.get(groupName.toLowerCase());
          if (matchedGid) {
            batchStmts.push(db.prepare(`INSERT OR IGNORE INTO student_groups (student_id, group_id, status) VALUES (?, ?, 'active')`).bind(studentId, matchedGid));
          }
        }
        await db.batch(batchStmts);
        imported++;
      }

      await writeAuditLog(db, {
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
          .prepare(`SELECT 1 FROM student_groups sg JOIN groups g ON g.id = sg.group_id WHERE sg.student_id = ? AND g.teacher_id = ? LIMIT 1`)
          .bind(studentId, user.teacher_id)
          .first();
        if (!assigned) return json({error: 'هذا الطالب غير مسجل في مجموعاتك.'}, 403);
      }
      const detail = await getStudentFullDetails(db, studentId);
      if (!detail) return json({error: 'الطالب غير موجود.'}, 404);
      return json(detail);
    }

    if ((m = path.match(/^\/students\/(\d+)$/)) && method === 'PUT') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const studentId = Number(m[1]);
      const existing = await db.prepare('SELECT * FROM students WHERE id = ?').bind(studentId).first<Record<string, unknown>>();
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
        .prepare('SELECT student_code FROM students WHERE phone = ? AND id != ?')
        .bind(phone, studentId)
        .first<{student_code: string}>();
      if (dup) return json({error: `رقم الهاتف مستخدم بالفعل للطالب ${dup.student_code}.`}, 409);

      const stmts: D1PreparedStatement[] = [
        db
          .prepare(
            `UPDATE students SET full_name = ?, phone = ?, parent_phone = ?, stage = ?, grade = ?,
              school_name = ?, address = ?, photo_data = ?, custom_monthly_fee = ?, notes = ?, updated_at = datetime('now')
             WHERE id = ?`
          )
          .bind(fullName, phone, parentPhone, stage, grade, schoolName, address, photoData, customFee, notes, studentId),
        db
          .prepare(`UPDATE users SET full_name = ?, phone = ?, updated_at = datetime('now') WHERE student_id = ? AND role = 'student'`)
          .bind(fullName, phone, studentId),
      ];
      if (newPassword.length > 0 && newPassword.length < 6) {
        return json({error: 'كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.'}, 400);
      }
      let passwordResetDone = false;
      if (newPassword.length >= 6) {
        const passHash = await hashPasswordWeb(newPassword);
        stmts.push(
          db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE student_id = ? AND role = 'student'`).bind(passHash, studentId),
          db.prepare(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE student_id = ? AND role = 'student')`).bind(studentId)
        );
        passwordResetDone = true;
      }
      if (Array.isArray(body.group_ids)) {
        const desiredIds = new Set<number>(body.group_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0));
        const currentRows = await db.prepare('SELECT group_id FROM student_groups WHERE student_id = ?').bind(studentId).all<{group_id: number}>();
        for (const r of currentRows.results) {
          if (!desiredIds.has(r.group_id)) {
            stmts.push(db.prepare(`UPDATE student_groups SET status = 'inactive' WHERE student_id = ? AND group_id = ?`).bind(studentId, r.group_id));
          }
        }
        for (const gid of desiredIds) {
          stmts.push(
            db
              .prepare(`INSERT INTO student_groups (student_id, group_id, status) VALUES (?, ?, 'active') ON CONFLICT(student_id, group_id) DO UPDATE SET status = 'active'`)
              .bind(studentId, gid)
          );
        }
      }
      await db.batch(stmts);
      await writeAuditLog(db, {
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
        .prepare('SELECT id, student_code, full_name, phone, status FROM students WHERE id = ?')
        .bind(studentId)
        .first<{id: number; student_code: string; full_name: string; phone: string; status: string}>();
      if (!student) return json({error: 'الطالب غير موجود.'}, 404);
      if (student.status === 'rejected' || student.status === 'archived') {
        return json({error: 'لا يمكن إعادة تعيين كلمة مرور لطالب مرفوض أو مؤرشف.'}, 400);
      }

      const passHash = await hashPasswordWeb(newPassword);
      const linkedUser = await db
        .prepare(`SELECT id FROM users WHERE student_id = ? AND role = 'student' LIMIT 1`)
        .bind(studentId)
        .first<{id: number}>();

      let targetUserId: number;
      if (linkedUser) {
        targetUserId = linkedUser.id;
        await db.batch([
          db
            .prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`)
            .bind(passHash, targetUserId),
          db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(targetUserId),
        ]);
      } else if (student.status === 'approved') {
        const ins = await db
          .prepare(
            `INSERT INTO users (username, full_name, phone, password_hash, role, student_id, status)
             VALUES (?, ?, ?, ?, 'student', ?, 'active')`
          )
          .bind(student.student_code.toLowerCase(), student.full_name, student.phone, passHash, student.id)
          .run();
        targetUserId = Number(ins.meta.last_row_id);
      } else {
        return json({error: 'حساب الطالب ما زال قيد المراجعة ولم يُعتمد بعد.'}, 400);
      }

      await writeAuditLog(db, {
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
      await db.batch([
        db.prepare(`UPDATE students SET status = 'archived', updated_at = datetime('now') WHERE id = ?`).bind(studentId),
        db.prepare(`UPDATE users SET status = 'inactive', updated_at = datetime('now') WHERE student_id = ? AND role = 'student'`).bind(studentId),
      ]);
      await writeAuditLog(db, {userId: user.id, action: 'ARCHIVE_STUDENT', entityType: 'student', entityId: studentId, ipAddress: ip});
      return json({success: true, message: 'تم أرشفة الطالب مع الحفاظ على رقمه التعريفي وسجلاته التاريخية.'});
    }

    if ((m = path.match(/^\/students\/(\d+)\/restore$/)) && method === 'POST') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const studentId = Number(m[1]);
      await db.batch([
        db.prepare(`UPDATE students SET status = 'approved', updated_at = datetime('now') WHERE id = ?`).bind(studentId),
        db.prepare(`UPDATE users SET status = 'active', updated_at = datetime('now') WHERE student_id = ? AND role = 'student'`).bind(studentId),
      ]);
      await writeAuditLog(db, {userId: user.id, action: 'RESTORE_STUDENT', entityType: 'student', entityId: studentId, ipAddress: ip});
      return json({success: true, message: 'تم استعادة حساب الطالب وتفعيله بنجاح.'});
    }

    // =======================================================================
    // 6. TEACHERS MANAGEMENT
    // =======================================================================
    if (path === '/teachers' && method === 'GET') {
      if (!hasRole(user, ['admin', 'teacher', 'accountant', 'attendance_operator'])) return json({error: 'غير مصرح.'}, 403);
      const currentMonth = getCurrentBillingMonth();
      const includeArchived = url.searchParams.get('include_archived') === '1';
      let where = includeArchived ? 'WHERE 1=1' : "WHERE t.status = 'active'";
      const params: unknown[] = [currentMonth, currentMonth];
      if (user.role === 'teacher' && user.teacher_id != null) {
        where += ' AND t.id = ?';
        params.push(user.teacher_id);
      }
      const rows = await db
        .prepare(
          `SELECT t.*,
                  (SELECT COUNT(*) FROM groups g WHERE g.teacher_id = t.id AND g.status = 'active') as group_count,
                  (SELECT COUNT(DISTINCT sg.student_id) FROM student_groups sg JOIN groups g ON g.id = sg.group_id JOIN students s ON s.id = sg.student_id WHERE g.teacher_id = t.id AND sg.status = 'active' AND s.status = 'approved') as student_count,
                  (SELECT COUNT(*) FROM attendance a JOIN groups g ON g.id = a.group_id WHERE g.teacher_id = t.id AND substr(a.session_date, 1, 7) = ?) as monthly_attendance,
                  (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.teacher_id = t.id AND p.billing_month = ? AND p.is_reversed = 0) as monthly_revenue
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
        .prepare(`INSERT INTO teachers (teacher_code, full_name, phone, subject, status, notes) VALUES (?, ?, ?, ?, 'active', ?)`)
        .bind(code, fullName, phone, subject, notes)
        .run();
      const teacherId = ins.meta.last_row_id;
      if (createAccount) {
        const passHash = await hashPasswordWeb(password);
        await db
          .prepare(`INSERT INTO users (username, full_name, phone, password_hash, role, teacher_id, status) VALUES (?, ?, ?, ?, 'teacher', ?, 'active')`)
          .bind(username, fullName, phone, passHash, teacherId)
          .run();
      }
      await writeAuditLog(db, {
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
      const existing = await db.prepare('SELECT * FROM teachers WHERE id = ?').bind(teacherId).first<Record<string, unknown>>();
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
        .prepare(`UPDATE teachers SET full_name = ?, phone = ?, subject = ?, notes = ?, updated_at = datetime('now') WHERE id = ?`)
        .bind(fullName, phone, subject, notes, teacherId)
        .run();
      await writeAuditLog(db, {userId: user.id, action: 'UPDATE_TEACHER', entityType: 'teacher', entityId: teacherId, details: {fullName, phone, subject}, ipAddress: ip});
      return json({success: true, message: 'تم تحديث بيانات المعلم.'});
    }

    if ((m = path.match(/^\/teachers\/(\d+)\/archive$/)) && method === 'POST') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const teacherId = Number(m[1]);
      const body = await readJsonBody(request);
      const targetStatus = body.status === 'active' ? 'active' : 'archived';
      await db.prepare(`UPDATE teachers SET status = ?, updated_at = datetime('now') WHERE id = ?`).bind(targetStatus, teacherId).run();
      await writeAuditLog(db, {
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
      const teacher = await db.prepare('SELECT * FROM teachers WHERE id = ?').bind(teacherId).first();
      if (!teacher) return json({error: 'المعلم غير موجود.'}, 404);

      const [groupsRes, studentsRes] = await Promise.all([
        db
          .prepare(
            `SELECT g.*,
                    (SELECT COUNT(*) FROM student_groups sg WHERE sg.group_id = g.id AND sg.status = 'active') as student_count,
                    (SELECT COUNT(*) FROM attendance a WHERE a.group_id = g.id AND substr(a.session_date, 1, 7) = ?) as attendance_count,
                    (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.group_id = g.id AND p.billing_month = ? AND p.is_reversed = 0) as collected_amount,
                    (SELECT COALESCE(SUM(mf.remaining_amount), 0) FROM monthly_fees mf WHERE mf.group_id = g.id AND mf.billing_month = ? AND mf.status IN ('unpaid', 'partial')) as remaining_amount
             FROM groups g WHERE g.teacher_id = ?`
          )
          .bind(billingMonth, billingMonth, billingMonth, teacherId)
          .all(),
        db
          .prepare(
            `SELECT DISTINCT s.id, s.student_code, s.full_name, s.phone, s.stage, s.grade, g.name as group_name
             FROM student_groups sg JOIN groups g ON g.id = sg.group_id JOIN students s ON s.id = sg.student_id
             WHERE g.teacher_id = ? AND sg.status = 'active' AND s.status = 'approved' ORDER BY s.full_name ASC`
          )
          .bind(teacherId)
          .all(),
      ]);
      return json({teacher, billingMonth, groups: groupsRes.results, students: studentsRes.results});
    }

    // =======================================================================
    // 7. GROUPS MANAGEMENT
    // =======================================================================
    if (path === '/groups' && method === 'GET') {
      if (!hasRole(user, ['admin', 'teacher', 'accountant', 'attendance_operator'])) return json({error: 'غير مصرح.'}, 403);
      const includeArchived = url.searchParams.get('include_archived') === '1';
      let where = includeArchived ? 'WHERE 1=1' : "WHERE g.status != 'archived'";
      const params: unknown[] = [];
      if (user.role === 'teacher' && user.teacher_id != null) {
        where += ' AND g.teacher_id = ?';
        params.push(user.teacher_id);
      }
      const rows = await db
        .prepare(
          `SELECT g.*, t.full_name as teacher_name, t.teacher_code,
                  (SELECT COUNT(*) FROM student_groups sg JOIN students s ON s.id = sg.student_id
                   WHERE sg.group_id = g.id AND sg.status = 'active' AND s.status = 'approved') as enrolled_count
           FROM groups g JOIN teachers t ON t.id = g.teacher_id ${where} ORDER BY g.id DESC`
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
      if (!(await db.prepare('SELECT id FROM teachers WHERE id = ?').bind(teacherId).first())) {
        return json({error: 'المعلم المحدد غير موجود.'}, 404);
      }
      const ins = await db
        .prepare(
          `INSERT INTO groups (name, teacher_id, stage, grade, days_of_week, start_time, end_time, monthly_fee, max_capacity, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`
        )
        .bind(name, teacherId, stage, grade, daysOfWeek, startTime, endTime, monthlyFee, maxCapacity)
        .run();
      await writeAuditLog(db, {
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
      const existing = await db.prepare('SELECT * FROM groups WHERE id = ?').bind(groupId).first<Record<string, unknown>>();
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

      await db
        .prepare(
          `UPDATE groups SET name = ?, teacher_id = ?, stage = ?, grade = ?, days_of_week = ?,
            start_time = ?, end_time = ?, monthly_fee = ?, max_capacity = ?, status = ?, updated_at = datetime('now')
           WHERE id = ?`
        )
        .bind(name, teacherId, stage, grade, daysOfWeek, startTime, endTime, monthlyFee, maxCapacity, status, groupId)
        .run();
      await writeAuditLog(db, {userId: user.id, action: 'UPDATE_GROUP', entityType: 'group', entityId: groupId, details: {name, monthlyFee, status}, ipAddress: ip});
      return json({success: true, message: 'تم تحديث بيانات المجموعة.'});
    }

    if ((m = path.match(/^\/groups\/(\d+)\/students$/)) && method === 'GET') {
      if (!hasRole(user, ['admin', 'teacher', 'accountant', 'attendance_operator'])) return json({error: 'غير مصرح.'}, 403);
      const groupId = Number(m[1]);
      const group = await db.prepare('SELECT id, teacher_id FROM groups WHERE id = ?').bind(groupId).first<{id: number; teacher_id: number}>();
      if (!group) return json({error: 'المجموعة غير موجودة.'}, 404);
      if (user.role === 'teacher' && user.teacher_id !== group.teacher_id) {
        return json({error: 'لا يمكنك الوصول لطلاب مجموعة معلم آخر.'}, 403);
      }
      const rows = await db
        .prepare(
          `SELECT s.id, s.student_code, s.full_name, s.phone, s.stage, s.grade, sg.custom_monthly_fee, sg.enrolled_at
           FROM student_groups sg JOIN students s ON s.id = sg.student_id
           WHERE sg.group_id = ? AND sg.status = 'active' AND s.status = 'approved' ORDER BY s.full_name ASC`
        )
        .bind(groupId)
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
      const group = await db.prepare('SELECT id, max_capacity FROM groups WHERE id = ?').bind(groupId).first<{id: number; max_capacity: number}>();
      if (!group) return json({error: 'المجموعة غير موجودة.'}, 404);
      const enrolledRow = await db.prepare(`SELECT COUNT(*) as c FROM student_groups WHERE group_id = ? AND status = 'active'`).bind(groupId).first<{c: number}>();
      const alreadyIn = await db.prepare(`SELECT id FROM student_groups WHERE group_id = ? AND student_id = ? AND status = 'active'`).bind(groupId, studentId).first();
      if (!alreadyIn && (enrolledRow?.c || 0) >= group.max_capacity) {
        return json({error: 'المجموعة وصلت للحد الأقصى للسعة الاستيعابية.'}, 400);
      }
      await db
        .prepare(
          `INSERT INTO student_groups (student_id, group_id, custom_monthly_fee, status)
           VALUES (?, ?, ?, 'active')
           ON CONFLICT(student_id, group_id) DO UPDATE SET status = 'active', custom_monthly_fee = excluded.custom_monthly_fee`
        )
        .bind(studentId, groupId, customFee)
        .run();
      return json({success: true, message: 'تم تسكين الطالب في المجموعة بنجاح.'});
    }

    if ((m = path.match(/^\/groups\/(\d+)\/students\/(\d+)$/)) && method === 'DELETE') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      await db
        .prepare(`UPDATE student_groups SET status = 'inactive' WHERE group_id = ? AND student_id = ?`)
        .bind(Number(m[1]), Number(m[2]))
        .run();
      return json({success: true, message: 'تم إلغاء تسجيل الطالب من المجموعة مع الحفاظ على السجلات التاريخية.'});
    }

    // =======================================================================
    // 8. QR ATTENDANCE SCANNER & LOGS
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
        .prepare(`SELECT g.*, t.full_name as teacher_name FROM groups g JOIN teachers t ON t.id = g.teacher_id WHERE g.id = ?`)
        .bind(groupId)
        .first<{id: number; name: string; teacher_id: number; teacher_name: string}>();
      if (!group) return json({error: 'المجموعة المختارة غير موجودة.'}, 404);
      if (user.role === 'teacher' && user.teacher_id !== group.teacher_id) {
        return json({error: 'لا يمكنك تسجيل حضور لمجموعة معلم آخر.'}, 403);
      }

      let student: Record<string, unknown> | null = null;
      if (qrToken) {
        student = await db.prepare('SELECT * FROM students WHERE qr_token = ? OR UPPER(student_code) = ?').bind(qrToken, qrToken.toUpperCase()).first();
      } else if (studentCode) {
        student = await db.prepare('SELECT * FROM students WHERE UPPER(student_code) = ?').bind(studentCode).first();
      } else if (studentIdParam) {
        student = await db.prepare('SELECT * FROM students WHERE id = ?').bind(studentIdParam).first();
      }
      if (!student) return json({error: 'رمز الـ QR غير مطابق لأي طالب مسجل في قاعدة البيانات.'}, 404);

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
        .prepare(`SELECT id FROM student_groups WHERE student_id = ? AND group_id = ? AND status = 'active'`)
        .bind(sId, groupId)
        .first();
      if (!enrollment) {
        return json({error: `الطالب ${student.full_name} (${student.student_code}) غير مسجل في مجموعة "${group.name}".`}, 400);
      }

      const currentMonth = sessionDate.slice(0, 7);
      const [feeRow, outRow, existingAtt] = await Promise.all([
        db.prepare(`SELECT status, final_amount, paid_amount, remaining_amount FROM monthly_fees WHERE student_id = ? AND group_id = ? AND billing_month = ?`).bind(sId, groupId, currentMonth).first<{status: string; remaining_amount: number}>(),
        db.prepare(`SELECT COALESCE(SUM(remaining_amount), 0) as total FROM monthly_fees WHERE student_id = ? AND status IN ('unpaid', 'partial')`).bind(sId).first<{total: number}>(),
        db.prepare('SELECT id, scanned_at FROM attendance WHERE student_id = ? AND group_id = ? AND session_date = ?').bind(sId, groupId, sessionDate).first<{id: number; scanned_at: string}>(),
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
        .prepare(`INSERT INTO attendance (student_id, group_id, session_date, scanned_at, method, recorded_by) VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(sId, groupId, sessionDate, scannedAt, scanMethod, user.id)
        .run();

      await writeAuditLog(db, {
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
      const conditions: string[] = [];
      const params: unknown[] = [];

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
      const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const rows = await db
        .prepare(
          `SELECT a.id, a.session_date, a.scanned_at, a.method, a.notes,
                  s.id as student_id, s.student_code, s.full_name as student_name,
                  g.id as group_id, g.name as group_name, t.full_name as teacher_name, u.full_name as recorded_by_name
           FROM attendance a
           JOIN students s ON s.id = a.student_id
           JOIN groups g ON g.id = a.group_id
           JOIN teachers t ON t.id = g.teacher_id
           LEFT JOIN users u ON u.id = a.recorded_by
           ${whereSql}
           ORDER BY a.session_date DESC, a.scanned_at DESC LIMIT 300`
        )
        .bind(...params)
        .all();
      return json({records: rows.results});
    }

    // =======================================================================
    // 9. MONTHLY SUBSCRIPTIONS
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
             FROM students WHERE id = ?`
          )
          .bind(studentIdParam)
          .first<LookupStudent>();
      } else if (qrToken) {
        studentRow = await db
          .prepare(
            `SELECT id, student_code, full_name, phone, parent_phone, stage, grade, school_name, address,
                    photo_data, status, custom_monthly_fee, notes, created_at, approved_at
             FROM students WHERE qr_token = ? OR UPPER(student_code) = ?`
          )
          .bind(qrToken, qrToken.toUpperCase())
          .first<LookupStudent>();
      } else if (studentCode) {
        studentRow = await db
          .prepare(
            `SELECT id, student_code, full_name, phone, parent_phone, stage, grade, school_name, address,
                    photo_data, status, custom_monthly_fee, notes, created_at, approved_at
             FROM students WHERE UPPER(student_code) = ?`
          )
          .bind(studentCode)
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
           JOIN groups g ON g.id = sg.group_id
           JOIN teachers t ON t.id = g.teacher_id
           WHERE sg.student_id = ? AND sg.status = 'active' AND g.status != 'archived'
           ORDER BY g.name ASC`
        )
        .bind(studentRow.id)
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
        const defaultFee = parsePositiveNumber(await getSetting(db, 'default_monthly_fee', '300'), 300);
        const stmts: D1PreparedStatement[] = [];
        for (const g of groupsRes.results) {
          if (g.group_status !== 'active') continue;
          const baseAmount = g.custom_monthly_fee ?? studentRow.custom_monthly_fee ?? g.monthly_fee ?? defaultFee;
          const calc = recalculateMonthlyFeeStatus(baseAmount, 0, 0, 0);
          stmts.push(
            db
              .prepare(
                `INSERT OR IGNORE INTO monthly_fees (
                  student_id, group_id, billing_month, base_amount, discount_amount,
                  final_amount, paid_amount, remaining_amount, is_exempt, status
                ) VALUES (?, ?, ?, ?, 0, ?, 0, ?, 0, ?)`
              )
              .bind(studentRow.id, g.group_id, currentMonth, baseAmount, calc.final_amount, calc.remaining_amount, calc.status)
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
             JOIN students s ON s.id = mf.student_id
             JOIN groups g ON g.id = mf.group_id
             JOIN teachers t ON t.id = g.teacher_id
             WHERE mf.student_id = ?
             ORDER BY
               CASE WHEN mf.status IN ('unpaid', 'partial') THEN 0 ELSE 1 END ASC,
               mf.billing_month DESC,
               g.name ASC`
          )
          .bind(studentRow.id)
          .all(),
        db
          .prepare(
            `SELECT p.*, s.student_code, s.full_name as student_name,
                    g.name as group_name, t.full_name as teacher_name, u.full_name as recorded_by_name,
                    pr.reversal_number, pr.reason as reversal_reason, pr.created_at as reversed_at,
                    mf.final_amount as fee_final_amount, mf.paid_amount as fee_paid_amount, mf.remaining_amount as fee_remaining_amount
             FROM payments p
             JOIN students s ON s.id = p.student_id
             JOIN groups g ON g.id = p.group_id
             JOIN teachers t ON t.id = p.teacher_id
             LEFT JOIN users u ON u.id = p.recorded_by
             LEFT JOIN payment_reversals pr ON pr.payment_id = p.id
             LEFT JOIN monthly_fees mf ON mf.id = p.monthly_fee_id
             WHERE p.student_id = ?
             ORDER BY p.created_at DESC LIMIT 30`
          )
          .bind(studentRow.id)
          .all(),
        db
          .prepare(
            `SELECT
              COALESCE((SELECT SUM(final_amount) FROM monthly_fees WHERE student_id = ? AND is_exempt = 0), 0) as total_billed,
              COALESCE((SELECT SUM(amount) FROM payments WHERE student_id = ? AND is_reversed = 0), 0) as total_paid,
              COALESCE((SELECT SUM(remaining_amount) FROM monthly_fees WHERE student_id = ? AND status IN ('unpaid', 'partial')), 0) as outstanding_balance`
          )
          .bind(studentRow.id, studentRow.id, studentRow.id)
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
      const conditions: string[] = [];
      const params: unknown[] = [];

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
      const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const [subsRes, monthsRes] = await Promise.all([
        db
          .prepare(
            `SELECT mf.*, s.student_code, s.full_name as student_name, s.phone as student_phone,
                    g.name as group_name, g.teacher_id, t.full_name as teacher_name
             FROM monthly_fees mf
             JOIN students s ON s.id = mf.student_id
             JOIN groups g ON g.id = mf.group_id
             JOIN teachers t ON t.id = g.teacher_id
             ${whereSql}
             ORDER BY mf.billing_month DESC, s.full_name ASC`
          )
          .bind(...params)
          .all(),
        db.prepare('SELECT DISTINCT billing_month FROM monthly_fees ORDER BY billing_month DESC').all<{billing_month: string}>(),
      ]);
      return json({subscriptions: subsRes.results, months: monthsRes.results.map((r) => r.billing_month)});
    }

    if (path === '/subscriptions/generate' && method === 'POST') {
      if (!hasRole(user, ['admin', 'accountant'])) return json({error: 'غير مصرح.'}, 403);
      const body = await readJsonBody(request);
      const billingMonth = isValidBillingMonth(body.billing_month) ? body.billing_month : getCurrentBillingMonth();
      const groupId = body.group_id ? Number(body.group_id) : null;
      const defaultFee = parsePositiveNumber(await getSetting(db, 'default_monthly_fee', '300'), 300);

      const enrollmentsRes = await db
        .prepare(
          `SELECT sg.student_id, sg.group_id, sg.custom_monthly_fee as sg_fee,
                  s.custom_monthly_fee as student_fee, g.monthly_fee as group_fee
           FROM student_groups sg
           JOIN students s ON s.id = sg.student_id
           JOIN groups g ON g.id = sg.group_id
           WHERE sg.status = 'active' AND s.status = 'approved' AND g.status = 'active'
             ${groupId ? 'AND sg.group_id = ?' : ''}`
        )
        .bind(...(groupId ? [groupId] : []))
        .all<{student_id: number; group_id: number; sg_fee: number | null; student_fee: number | null; group_fee: number}>();

      let createdCount = 0;
      let skippedCount = 0;
      const insertStmts: D1PreparedStatement[] = [];
      for (const e of enrollmentsRes.results) {
        const exists = await db
          .prepare('SELECT id FROM monthly_fees WHERE student_id = ? AND group_id = ? AND billing_month = ?')
          .bind(e.student_id, e.group_id, billingMonth)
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
              `INSERT INTO monthly_fees (student_id, group_id, billing_month, base_amount, discount_amount, final_amount, paid_amount, remaining_amount, is_exempt, status)
               VALUES (?, ?, ?, ?, 0, ?, 0, ?, 0, ?)`
            )
            .bind(e.student_id, e.group_id, billingMonth, baseAmount, calc.final_amount, calc.remaining_amount, calc.status)
        );
        createdCount++;
      }
      if (insertStmts.length > 0) await db.batch(insertStmts);
      await writeAuditLog(db, {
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
        .prepare('SELECT * FROM monthly_fees WHERE id = ?')
        .bind(feeId)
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
            is_exempt = ?, status = ?, notes = ?, updated_at = datetime('now') WHERE id = ?`
        )
        .bind(baseAmount, discountAmount, calc.final_amount, calc.remaining_amount, isExempt, calc.status, notes, feeId)
        .run();
      await writeAuditLog(db, {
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
    // 10. PAYMENTS & REVERSALS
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
      const conditions: string[] = [];
      const params: unknown[] = [];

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
      const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const rows = await db
        .prepare(
          `SELECT p.*, s.student_code, s.full_name as student_name, s.phone as student_phone,
                  g.name as group_name, t.full_name as teacher_name, u.full_name as recorded_by_name,
                  pr.reversal_number, pr.reason as reversal_reason, pr.created_at as reversed_at,
                  mf.final_amount as fee_final_amount, mf.paid_amount as fee_paid_amount, mf.remaining_amount as fee_remaining_amount
           FROM payments p
           JOIN students s ON s.id = p.student_id
           JOIN groups g ON g.id = p.group_id
           JOIN teachers t ON t.id = p.teacher_id
           LEFT JOIN users u ON u.id = p.recorded_by
           LEFT JOIN payment_reversals pr ON pr.payment_id = p.id
           LEFT JOIN monthly_fees mf ON mf.id = p.monthly_fee_id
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

      // Idempotency guard: prevent duplicate execution on double-click or network retry
      if (idempotencyKey) {
        const existingAudit = await db
          .prepare(
            `SELECT entity_id FROM audit_logs
             WHERE action = 'RECORD_PAYMENT' AND details_json LIKE ?
             ORDER BY id DESC LIMIT 1`
          )
          .bind(`%"idempotency_key":"${idempotencyKey}"%`)
          .first<{entity_id: string}>();
        if (existingAudit?.entity_id) {
          const existingPayment = await db
            .prepare(
              `SELECT p.*, s.student_code, s.full_name as student_name,
                      g.name as group_name, t.full_name as teacher_name, u.full_name as recorded_by_name,
                      mf.final_amount as fee_final_amount, mf.paid_amount as fee_paid_amount, mf.remaining_amount as fee_remaining_amount
               FROM payments p
               JOIN students s ON s.id = p.student_id
               JOIN groups g ON g.id = p.group_id
               JOIN teachers t ON t.id = p.teacher_id
               LEFT JOIN users u ON u.id = p.recorded_by
               LEFT JOIN monthly_fees mf ON mf.id = p.monthly_fee_id
               WHERE p.id = ?`
            )
            .bind(Number(existingAudit.entity_id))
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
          .prepare('SELECT id, student_code, full_name, status, custom_monthly_fee FROM students WHERE id = ?')
          .bind(studentId)
          .first<{id: number; student_code: string; full_name: string; status: string; custom_monthly_fee: number | null}>(),
        db
          .prepare(`SELECT g.id, g.name, g.teacher_id, g.monthly_fee, t.full_name as teacher_name FROM groups g JOIN teachers t ON t.id = g.teacher_id WHERE g.id = ?`)
          .bind(groupId)
          .first<{id: number; name: string; teacher_id: number; monthly_fee: number; teacher_name: string}>(),
      ]);
      if (!student || !group) return json({error: 'الطالب أو المجموعة غير موجودة.'}, 404);
      if (student.status === 'archived' || student.status === 'rejected') {
        return json({error: 'لا يمكن تسجيل دفعة لطالب مؤرشف أو مرفوض.'}, 400);
      }

      const defaultFee = parsePositiveNumber(await getSetting(db, 'default_monthly_fee', '300'), 300);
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
            .prepare('SELECT * FROM monthly_fees WHERE id = ? AND student_id = ? AND group_id = ?')
            .bind(monthlyFeeIdParam, studentId, groupId)
            .first<FeeRow>()
        : await db
            .prepare('SELECT * FROM monthly_fees WHERE student_id = ? AND group_id = ? AND billing_month = ?')
            .bind(studentId, groupId, billingMonth)
            .first<FeeRow>();

      if (monthlyFeeIdParam && !feeRow) {
        return json({error: 'الفاتورة المحددة غير مطابقة للطالب أو المجموعة.'}, 404);
      }

      if (!feeRow) {
        const sgRow = await db
          .prepare('SELECT custom_monthly_fee FROM student_groups WHERE student_id = ? AND group_id = ?')
          .bind(studentId, groupId)
          .first<{custom_monthly_fee: number | null}>();
        if (!sgRow) {
          return json({error: 'الطالب غير مسجل في هذه المجموعة الدراسية.'}, 400);
        }
        const baseAmount = sgRow.custom_monthly_fee ?? student.custom_monthly_fee ?? group.monthly_fee ?? defaultFee;
        const initCalc = recalculateMonthlyFeeStatus(baseAmount, 0, 0, 0);
        const mfIns = await db
          .prepare(
            `INSERT INTO monthly_fees (student_id, group_id, billing_month, base_amount, discount_amount, final_amount, paid_amount, remaining_amount, is_exempt, status)
             VALUES (?, ?, ?, ?, 0, ?, 0, ?, 0, ?)`
          )
          .bind(studentId, groupId, billingMonth, baseAmount, initCalc.final_amount, initCalc.remaining_amount, initCalc.status)
          .run();
        feeRow = await db.prepare('SELECT * FROM monthly_fees WHERE id = ?').bind(mfIns.meta.last_row_id).first<FeeRow>();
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

      // Atomic D1 batch with optimistic concurrency guard:
      // If monthly_fees changed concurrently, the student_id subquery yields NULL and rolls back the entire batch.
      try {
        await db.batch([
          db
            .prepare(
              `INSERT INTO payments (transaction_number, monthly_fee_id, student_id, group_id, teacher_id, billing_month, amount, payment_method, payment_date, notes, recorded_by)
               VALUES (?, ?, (SELECT student_id FROM monthly_fees WHERE id = ? AND is_exempt = 0 AND paid_amount = ? AND remaining_amount >= ?), ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .bind(
              txnNumber,
              feeRow.id,
              feeRow.id,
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
            .prepare(`UPDATE monthly_fees SET paid_amount = ?, remaining_amount = ?, status = ?, updated_at = datetime('now') WHERE id = ? AND paid_amount = ?`)
            .bind(newPaid, calc.remaining_amount, calc.status, feeRow.id, feeRow.paid_amount),
        ]);
      } catch {
        return json({error: 'تم تعديل رصيد الفاتورة في نفس اللحظة، يرجى التحديث وإعادة المحاولة.'}, 409);
      }

      const insertedPayment = await db
        .prepare('SELECT id, created_at FROM payments WHERE transaction_number = ?')
        .bind(txnNumber)
        .first<{id: number; created_at: string}>();
      const paymentId = insertedPayment?.id || 0;
      await writeAuditLog(db, {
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
        .prepare('SELECT * FROM payments WHERE id = ?')
        .bind(paymentId)
        .first<{id: number; transaction_number: string; monthly_fee_id: number | null; amount: number; is_reversed: number}>();
      if (!payment) return json({error: 'المعاملة المالية غير موجودة.'}, 404);
      if (payment.is_reversed === 1) return json({error: 'تم عكس هذه المعاملة مسبقاً.'}, 400);

      const revNum = await nextD1Code(db, 'reversal');
      const stmts: D1PreparedStatement[] = [
        db
          .prepare(`INSERT INTO payment_reversals (payment_id, reversal_number, reason, reversed_amount, authorized_by) VALUES (?, ?, ?, ?, ?)`)
          .bind(payment.id, revNum, reason, payment.amount, user.id),
        db.prepare('UPDATE payments SET is_reversed = 1 WHERE id = ?').bind(payment.id),
      ];

      if (payment.monthly_fee_id) {
        const feeRow = await db
          .prepare('SELECT * FROM monthly_fees WHERE id = ?')
          .bind(payment.monthly_fee_id)
          .first<{id: number; base_amount: number; discount_amount: number; paid_amount: number; is_exempt: number}>();
        if (feeRow) {
          const newPaid = Math.max(0, Math.round((feeRow.paid_amount - payment.amount) * 100) / 100);
          const calc = recalculateMonthlyFeeStatus(feeRow.base_amount, feeRow.discount_amount, newPaid, feeRow.is_exempt);
          stmts.push(
            db
              .prepare(`UPDATE monthly_fees SET paid_amount = ?, remaining_amount = ?, status = ?, updated_at = datetime('now') WHERE id = ?`)
              .bind(newPaid, calc.remaining_amount, calc.status, feeRow.id)
          );
        }
      }

      await db.batch(stmts);
      await writeAuditLog(db, {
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
    // 11. FINANCIAL REPORTS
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
        db.prepare(`SELECT p.payment_date, COUNT(*) as tx_count, COALESCE(SUM(p.amount), 0) as total_amount FROM payments p WHERE p.is_reversed = 0 AND substr(p.payment_date, 1, 7) = ? ${teacherFilterSql} GROUP BY p.payment_date ORDER BY p.payment_date DESC`).bind(billingMonth, ...teacherParams).all(),
        db.prepare(`SELECT COALESCE(SUM(p.amount), 0) as total FROM payments p WHERE p.is_reversed = 0 AND p.payment_date = ? ${teacherFilterSql}`).bind(date, ...teacherParams).first<{total: number}>(),
        db.prepare(`SELECT COALESCE(SUM(p.amount), 0) as total FROM payments p WHERE p.is_reversed = 0 AND p.billing_month = ? ${teacherFilterSql}`).bind(billingMonth, ...teacherParams).first<{total: number}>(),
        db.prepare(`SELECT COALESCE(SUM(mf.remaining_amount), 0) as total FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id WHERE mf.billing_month = ? AND mf.status IN ('unpaid', 'partial') ${isTeacher ? 'AND g.teacher_id = ?' : ''}`).bind(billingMonth, ...teacherParams).first<{total: number}>(),
        db.prepare(`SELECT COALESCE(SUM(mf.remaining_amount), 0) as total FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id WHERE mf.status IN ('unpaid', 'partial') ${isTeacher ? 'AND g.teacher_id = ?' : ''}`).bind(...teacherParams).first<{total: number}>(),
        db.prepare(`SELECT p.billing_month, COUNT(*) as tx_count, COALESCE(SUM(p.amount), 0) as total_amount FROM payments p WHERE p.is_reversed = 0 ${teacherFilterSql} GROUP BY p.billing_month ORDER BY p.billing_month DESC LIMIT 12`).bind(...teacherParams).all(),
        db.prepare(`SELECT t.id, t.teacher_code, t.full_name as teacher_name, t.subject, COUNT(p.id) as tx_count, COALESCE(SUM(p.amount), 0) as collected_amount, (SELECT COALESCE(SUM(mf.remaining_amount), 0) FROM monthly_fees mf JOIN groups g2 ON g2.id = mf.group_id WHERE g2.teacher_id = t.id AND mf.billing_month = ? AND mf.status IN ('unpaid', 'partial')) as outstanding_amount FROM teachers t LEFT JOIN payments p ON p.teacher_id = t.id AND p.billing_month = ? AND p.is_reversed = 0 WHERE t.status = 'active' ${isTeacher ? 'AND t.id = ?' : ''} GROUP BY t.id ORDER BY collected_amount DESC`).bind(billingMonth, billingMonth, ...teacherParams).all(),
        db.prepare(`SELECT g.id, g.name as group_name, t.full_name as teacher_name, g.monthly_fee, (SELECT COUNT(*) FROM student_groups sg WHERE sg.group_id = g.id AND sg.status = 'active') as student_count, COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.group_id = g.id AND p.billing_month = ? AND p.is_reversed = 0), 0) as collected_amount, COALESCE((SELECT SUM(mf.final_amount) FROM monthly_fees mf WHERE mf.group_id = g.id AND mf.billing_month = ?), 0) as billed_amount, COALESCE((SELECT SUM(mf.remaining_amount) FROM monthly_fees mf WHERE mf.group_id = g.id AND mf.billing_month = ? AND mf.status IN ('unpaid', 'partial')), 0) as outstanding_amount FROM groups g JOIN teachers t ON t.id = g.teacher_id WHERE g.status != 'archived' ${isTeacher ? 'AND g.teacher_id = ?' : ''} ORDER BY collected_amount DESC`).bind(billingMonth, billingMonth, billingMonth, ...teacherParams).all(),
        db.prepare(`SELECT mf.id, mf.billing_month, mf.final_amount, mf.paid_amount, mf.remaining_amount, mf.status, s.id as student_id, s.student_code, s.full_name as student_name, s.phone, s.parent_phone, g.name as group_name, t.full_name as teacher_name FROM monthly_fees mf JOIN students s ON s.id = mf.student_id JOIN groups g ON g.id = mf.group_id JOIN teachers t ON t.id = g.teacher_id WHERE mf.remaining_amount > 0 AND mf.status IN ('unpaid', 'partial') ${isTeacher ? 'AND g.teacher_id = ?' : ''} ORDER BY mf.remaining_amount DESC, mf.billing_month DESC`).bind(...teacherParams).all(),
        db.prepare(`SELECT mf.status, COUNT(*) as count, COUNT(DISTINCT mf.student_id) as student_count, COALESCE(SUM(mf.final_amount), 0) as total_billed, COALESCE(SUM(mf.paid_amount), 0) as total_paid, COALESCE(SUM(mf.remaining_amount), 0) as total_remaining FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id WHERE mf.billing_month = ? ${isTeacher ? 'AND g.teacher_id = ?' : ''} GROUP BY mf.status`).bind(billingMonth, ...teacherParams).all<{status: string; count: number; student_count: number; total_billed: number; total_paid: number; total_remaining: number}>(),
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
             JOIN groups g ON g.id = sg.group_id
             WHERE sg.student_id = ? AND g.teacher_id = ? LIMIT 1`
          )
          .bind(studentId, user.teacher_id)
          .first();
        if (!ownsStudent) return json({error: 'غير مصرح لك بالاطلاع على كشف حساب هذا الطالب.'}, 403);
      }
      const detail = await getStudentFullDetails(db, studentId);
      if (!detail) return json({error: 'الطالب غير موجود.'}, 404);
      return json(detail);
    }

    // =======================================================================
    // 12. USERS, AUDIT LOGS & SETTINGS
    // =======================================================================
    if (path === '/users' && method === 'GET') {
      if (!hasRole(user, ['admin'])) return json({error: 'غير مصرح.'}, 403);
      const rows = await db
        .prepare(
          `SELECT u.id, u.username, u.full_name, u.phone, u.role, u.teacher_id, u.student_id, u.status, u.created_at, t.full_name as teacher_name
           FROM users u LEFT JOIN teachers t ON t.id = u.teacher_id WHERE u.role != 'student' ORDER BY u.id ASC`
        )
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

      if (!['admin', 'teacher', 'accountant', 'attendance_operator'].includes(role)) {
        return json({error: 'دور المستخدم غير صالح.'}, 400);
      }
      if (!/^[a-z0-9._@-]{3,80}$/.test(username)) {
        return json({error: 'اسم المستخدم يجب أن يحتوي على أحرف إنجليزية أو أرقام (3 أحرف على الأقل).'}, 400);
      }
      if (fullName.length < 3 || password.length < 6) {
        return json({error: 'يرجى إدخال الاسم الكامل وكلمة مرور لا تقل عن 6 أحرف.'}, 400);
      }
      if (await db.prepare('SELECT id FROM users WHERE LOWER(username) = ?').bind(username).first()) {
        return json({error: 'اسم المستخدم مستخدم بالفعل.'}, 409);
      }
      const passHash = await hashPasswordWeb(password);
      const ins = await db
        .prepare(`INSERT INTO users (username, full_name, phone, password_hash, role, teacher_id, status) VALUES (?, ?, ?, ?, ?, ?, 'active')`)
        .bind(username, fullName, phone, passHash, role, role === 'teacher' ? teacherId : null)
        .run();
      await writeAuditLog(db, {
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
        .prepare(`SELECT id, username, full_name, role, status FROM users WHERE id = ? AND role != 'student' LIMIT 1`)
        .bind(userId)
        .first<{id: number; username: string; full_name: string; role: string; status: string}>();
      if (!targetUser) return json({error: 'المستخدم غير موجود.'}, 404);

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
        db.prepare(`UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ?`).bind(status, userId),
      ];
      const passwordResetDone = newPassword.length >= 6;
      if (passwordResetDone) {
        const passHash = await hashPasswordWeb(newPassword);
        stmts.push(
          db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).bind(passHash, userId),
          db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId)
        );
      } else if (status === 'inactive') {
        stmts.push(db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId));
      }
      await db.batch(stmts);

      await writeAuditLog(db, {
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
        .prepare(`SELECT id, username, full_name, role, status FROM users WHERE id = ? AND role != 'student' LIMIT 1`)
        .bind(userId)
        .first<{id: number; username: string; full_name: string; role: string; status: string}>();
      if (!targetUser) return json({error: 'المستخدم غير موجود.'}, 404);

      const passHash = await hashPasswordWeb(newPassword);
      await db.batch([
        db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).bind(passHash, userId),
        db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId),
      ]);

      await writeAuditLog(db, {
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
           FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.created_at DESC LIMIT 150`
        )
        .all();
      return json({logs: rows.results});
    }

    if (path === '/settings' && method === 'GET') {
      if (!hasRole(user, ['admin', 'accountant'])) return json({error: 'غير مصرح.'}, 403);
      const rows = await db.prepare('SELECT key, value FROM settings').all<{key: string; value: string}>();
      const settings: Record<string, string> = {};
      for (const r of rows.results) settings[r.key] = r.value;
      return json({settings});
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
          await setSetting(db, k, cleanText(String(body[k]), 300));
        }
      }
      await writeAuditLog(db, {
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
      const [settings, teachers, groups, students, student_groups, student_registration_requests, attendance, monthly_fees, payments, payment_reversals] =
        await Promise.all([
          db.prepare('SELECT * FROM settings').all(),
          db.prepare('SELECT * FROM teachers').all(),
          db.prepare('SELECT * FROM groups').all(),
          db.prepare('SELECT * FROM students').all(),
          db.prepare('SELECT * FROM student_groups').all(),
          db.prepare('SELECT * FROM student_registration_requests').all(),
          db.prepare('SELECT * FROM attendance').all(),
          db.prepare('SELECT * FROM monthly_fees').all(),
          db.prepare('SELECT * FROM payments').all(),
          db.prepare('SELECT * FROM payment_reversals').all(),
        ]);
      await writeAuditLog(db, {userId: user.id, action: 'EXPORT_BACKUP', entityType: 'system', ipAddress: ip});
      return json({
        exported_at: new Date().toISOString(),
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
    return json({error: err instanceof Error ? err.message : 'خطأ في الخادم.'}, 500);
  }
};
