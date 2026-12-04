import type {NextFunction, Request, Response} from 'express';
import {Router} from 'express';
import {
  generateQrToken,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
  verifySecretConstantTime,
} from './crypto.ts';
import {
  createNotification,
  db,
  generateNextCode,
  getSetting,
  recalculateMonthlyFeeStatus,
  setSetting,
  writeAuditLog,
} from './db.ts';
import {
  cleanText,
  getCurrentBillingMonth,
  getTodayIsoDate,
  isValidBillingMonth,
  isValidIsoDate,
  isValidPhone,
  normalizePhone,
  parsePositiveNumber,
  validatePhotoDataUrl,
} from './validation.ts';

export type UserRole = 'admin' | 'teacher' | 'accountant' | 'attendance_operator' | 'student';

export interface AuthUser {
  id: number;
  username: string;
  full_name: string;
  phone: string;
  role: UserRole;
  teacher_id: number | null;
  student_id: number | null;
  status: string;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser;
      sessionTokenHash?: string;
    }
  }
}

const SESSION_DAYS = 7;

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string') return forwarded.split(',')[0].trim();
  return req.socket?.remoteAddress || '';
}

function countRecentAuditAttempts(actions: string[], ipAddress: string, windowMinutes: number): number {
  const safeIp = ipAddress || 'unknown';
  const placeholders = actions.map(() => '?').join(', ');
  const row = db
    .prepare(
      `SELECT COUNT(*) as c FROM audit_logs
       WHERE action IN (${placeholders})
         AND ip_address = ?
         AND created_at >= datetime('now', '-' || ? || ' minutes')`
    )
    .get(...actions, safeIp, windowMinutes) as {c: number} | undefined;
  return Number(row?.c || 0);
}

function createUserSession(userId: number): string {
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000).toISOString();

  // Prune expired sessions periodically
  db.prepare(`DELETE FROM sessions WHERE expires_at < datetime('now')`).run();
  db.prepare(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)`).run(
    tokenHash,
    userId,
    expiresAt
  );
  return rawToken;
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({error: 'يرجى تسجيل الدخول أولاً للوصول إلى هذه الصفحة.'});
    return;
  }
  const token = header.slice(7).trim();
  if (!token) {
    res.status(401).json({error: 'جلسة غير صالحة.'});
    return;
  }

  const tokenHash = hashSessionToken(token);
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.full_name, u.phone, u.role, u.teacher_id, u.student_id, u.status, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as (AuthUser & {expires_at: string}) | undefined;

  if (!row) {
    res.status(401).json({error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً.'});
    return;
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    res.status(401).json({error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً.'});
    return;
  }
  if (row.status !== 'active') {
    res.status(403).json({error: 'هذا الحساب غير مفعل حالياً.'});
    return;
  }

  req.authUser = {
    id: row.id,
    username: row.username,
    full_name: row.full_name,
    phone: row.phone,
    role: row.role,
    teacher_id: row.teacher_id,
    student_id: row.student_id,
    status: row.status,
  };
  req.sessionTokenHash = tokenHash;
  next();
}

function requireRoles(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({error: 'غير مصرح.'});
      return;
    }
    if (!roles.includes(req.authUser.role)) {
      res.status(403).json({error: 'ليس لديك صلاحية تنفيذ هذا الإجراء.'});
      return;
    }
    next();
  };
}

function getAdminCount(): number {
  const row = db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin'`).get() as {c: number};
  return row.c;
}

export function createApiRouter(): Router {
  const router = Router();

  // =========================================================================
  // 1. AUTH & FIRST-RUN ADMIN SETUP
  // =========================================================================
  router.get('/auth/status', (_req, res) => {
    const adminCount = getAdminCount();
    const hasEnvAdminPass = Boolean(process.env.ADMIN_INITIAL_PASSWORD?.trim());
    const rawCenterName = getSetting('center_name', 'Scan & Pay');
    const centerName =
      !rawCenterName || /^(student\s+scan\s*&\s*pay|arqam|arqm|أرقام)$/i.test(rawCenterName.trim())
        ? 'Scan & Pay'
        : rawCenterName;
    res.json({
      needsInitialSetup: adminCount === 0,
      hasEnvAdminPassword: hasEnvAdminPass,
      centerName,
      currencyLabel: getSetting('currency_label', 'ج.م'),
      registrationOpen: getSetting('registration_open', '1') === '1',
    });
  });

  router.post('/auth/setup-admin', (req, res) => {
    if (getAdminCount() > 0) {
      res.status(403).json({error: 'تم إعداد حساب المدير مسبقاً.'});
      return;
    }

    const fullName = cleanText(req.body?.full_name, 120);
    const username = cleanText(req.body?.username, 80).toLowerCase();
    const phone = normalizePhone(req.body?.phone || '');
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const centerName = cleanText(req.body?.center_name, 120);

    if (fullName.length < 3) {
      res.status(400).json({error: 'يرجى إدخال اسم المدير الكامل (3 أحرف على الأقل).'});
      return;
    }
    if (!/^[a-z0-9._@-]{3,80}$/.test(username)) {
      res.status(400).json({error: 'اسم المستخدم يجب أن يكون بالأحرف الإنجليزية أو الأرقام (3 أحرف على الأقل).'});
      return;
    }
    if (password.length < 6) {
      res.status(400).json({error: 'كلمة المرور يجب أن لا تقل عن 6 أحرف.'});
      return;
    }

    try {
      const result = db.transaction(() => {
        if (getAdminCount() > 0) {
          throw new Error('ALREADY_CLAIMED');
        }
        const hashed = hashPassword(password);
        const info = db
          .prepare(
            `INSERT INTO users (username, full_name, phone, password_hash, role, status)
             VALUES (?, ?, ?, ?, 'admin', 'active')`
          )
          .run(username, fullName, phone, hashed);

        const adminId = Number(info.lastInsertRowid);
        if (centerName) {
          setSetting('center_name', centerName);
        }
        writeAuditLog({
          userId: adminId,
          action: 'ADMIN_INITIAL_SETUP',
          entityType: 'user',
          entityId: adminId,
          details: {username},
          ipAddress: getClientIp(req),
        });
        return adminId;
      })();

      const token = createUserSession(result);
      const user = db
        .prepare('SELECT id, username, full_name, phone, role, teacher_id, student_id, status FROM users WHERE id = ?')
        .get(result) as AuthUser;

      res.status(201).json({token, user});
    } catch (err: unknown) {
      if (err instanceof Error && err.message === 'ALREADY_CLAIMED') {
        res.status(403).json({error: 'تم إعداد حساب المدير مسبقاً.'});
        return;
      }
      res.status(500).json({error: 'تعذر إتمام إعداد المدير.'});
    }
  });

  router.post('/auth/login', (req, res) => {
    const identifierRaw = cleanText(req.body?.identifier, 120);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!identifierRaw || !password) {
      res.status(400).json({error: 'يرجى إدخال اسم المستخدم أو كود الطالب أو رقم الهاتف وكلمة المرور.'});
      return;
    }

    const normalizedIdentifier = identifierRaw.replace(/[٠-٩]/g, (d) =>
      String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))
    );
    const normalizedPhone = normalizePhone(normalizedIdentifier);
    const lowerId = normalizedIdentifier.toLowerCase();
    const upperId = normalizedIdentifier.toUpperCase();

    // Support server-configured ADMIN_INITIAL_PASSWORD override when set
    const envAdminPassword = process.env.ADMIN_INITIAL_PASSWORD?.trim();
    if (envAdminPassword && (lowerId === 'admin' || lowerId === 'administrator')) {
      if (password === envAdminPassword) {
        let adminUser = db
          .prepare(`SELECT * FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1`)
          .get() as (AuthUser & {password_hash: string}) | undefined;
        if (!adminUser) {
          const info = db
            .prepare(
              `INSERT INTO users (username, full_name, phone, password_hash, role, status)
               VALUES ('admin', 'مدير النظام', '', ?, 'admin', 'active')`
            )
            .run(hashPassword(envAdminPassword));
          adminUser = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid) as AuthUser & {
            password_hash: string;
          };
        }
        const token = createUserSession(adminUser.id);
        writeAuditLog({
          userId: adminUser.id,
          action: 'LOGIN',
          entityType: 'auth',
          entityId: adminUser.id,
          ipAddress: getClientIp(req),
        });
        res.json({
          token,
          user: {
            id: adminUser.id,
            username: adminUser.username,
            full_name: adminUser.full_name,
            phone: adminUser.phone,
            role: adminUser.role,
            teacher_id: adminUser.teacher_id,
            student_id: adminUser.student_id,
            status: adminUser.status,
          },
        });
        return;
      }
    }

    // Lookup candidate users by username, Student ID (ST-000001), normalized phone, or exact full name
    const candidates = db
      .prepare(
        `SELECT u.*, s.status as student_status, s.student_code
         FROM users u
         LEFT JOIN students s ON s.id = u.student_id
         WHERE LOWER(u.username) = ?
            OR UPPER(u.username) = ?
            OR (u.phone != '' AND u.phone = ?)
            OR UPPER(s.student_code) = ?
            OR LOWER(TRIM(u.full_name)) = ?
         LIMIT 5`
      )
      .all(lowerId, upperId, normalizedPhone, upperId, lowerId) as Array<
      AuthUser & {password_hash: string; student_status?: string; student_code?: string}
    >;

    const userRow = candidates.find((c) => verifyPassword(password, c.password_hash));

    if (!userRow) {
      res.status(401).json({error: 'بيانات الدخول غير صحيحة. تأكد من المعرف وكلمة المرور.'});
      return;
    }

    if (userRow.role === 'student') {
      if (userRow.student_status === 'pending' || userRow.status === 'pending') {
        res.status(403).json({
          error:
            'طلب تسجيلك ما زال قيد المراجعة من قبل الإدارة. سيتم تفعيل حسابك فور الموافقة عليه.',
          code: 'PENDING_APPROVAL',
        });
        return;
      }
      if (userRow.student_status === 'rejected') {
        res.status(403).json({
          error: 'نعتذر، تم رفض طلب التسجيل الخاص بك. يرجى التواصل مع الإدارة.',
          code: 'REJECTED',
        });
        return;
      }
      if (userRow.student_status === 'archived') {
        res.status(403).json({
          error: 'هذا الحساب مؤرشف حالياً. يرجى مراجعة الإدارة.',
          code: 'ARCHIVED',
        });
        return;
      }
    }

    if (userRow.status !== 'active') {
      res.status(403).json({error: 'هذا الحساب موقوف حالياً. يرجى مراجعة الإدارة.'});
      return;
    }

    const token = createUserSession(userRow.id);
    writeAuditLog({
      userId: userRow.id,
      action: 'LOGIN',
      entityType: 'auth',
      entityId: userRow.id,
      details: {role: userRow.role},
      ipAddress: getClientIp(req),
    });

    res.json({
      token,
      user: {
        id: userRow.id,
        username: userRow.username,
        full_name: userRow.full_name,
        phone: userRow.phone,
        role: userRow.role,
        teacher_id: userRow.teacher_id,
        student_id: userRow.student_id,
        status: userRow.status,
      },
    });
  });

  router.post('/auth/logout', requireAuth, (req, res) => {
    if (req.sessionTokenHash) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.sessionTokenHash);
    }
    res.json({success: true});
  });

  router.get('/auth/me', requireAuth, (req, res) => {
    res.json({
      user: req.authUser,
      centerName: getSetting('center_name', 'Scan & Pay'),
      currencyLabel: getSetting('currency_label', 'ج.م'),
    });
  });

  // Public Password Reset Request (Students & Staff — zero enumeration, rate limited)
  router.post('/auth/request-password-reset', (req, res) => {
    const safeIp = getClientIp(req) || 'unknown';
    const recentAttempts = countRecentAuditAttempts(
      ['PASSWORD_RESET_REQUESTED', 'PASSWORD_RESET_REQUEST_IGNORED'],
      safeIp,
      15
    );
    if (recentAttempts >= 5) {
      res.status(429).json({
        error: 'تم تجاوز الحد المسموح من طلبات الاستعادة. يرجى الانتظار 15 دقيقة والمحاولة مرة أخرى.',
      });
      return;
    }

    const accountType = req.body?.account_type === 'staff' ? 'staff' : 'student';
    const identifierRaw = cleanText(req.body?.identifier, 120);
    const note = cleanText(req.body?.note || '', 200);

    if (identifierRaw.length < 2) {
      res.status(400).json({error: 'يرجى إدخال كود الطالب أو اسم المستخدم.'});
      return;
    }

    const normalized = identifierRaw.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).trim();
    const genericResponse = {
      success: true,
      message:
        'تم استلام طلبك. إذا كانت البيانات مطابقة لحساب نشط، فستقوم إدارة المركز بمراجعته وإعادة تعيين كلمة المرور وإبلاغك.',
    };

    if (accountType === 'student') {
      const upperCode = normalized.toUpperCase();
      const phone = normalizePhone(normalized);
      const studentRow = db
        .prepare(
          `SELECT s.id as student_id, s.student_code, s.full_name, u.id as user_id
           FROM students s
           JOIN users u ON u.student_id = s.id AND u.role = 'student'
           WHERE s.status = 'approved' AND u.status = 'active'
             AND (UPPER(s.student_code) = ? OR (s.phone != '' AND s.phone = ?))
           LIMIT 1`
        )
        .get(upperCode, phone || '__no_phone__') as
        | {student_id: number; student_code: string; full_name: string; user_id: number}
        | undefined;

      if (studentRow) {
        const notifMsg = note
          ? `الطالب ${studentRow.full_name} (${studentRow.student_code}) طلب إعادة تعيين كلمة المرور. ملاحظة: ${note}`
          : `الطالب ${studentRow.full_name} (${studentRow.student_code}) طلب إعادة تعيين كلمة المرور.`;
        createNotification({
          recipientRole: 'admin',
          title: 'طلب إعادة تعيين كلمة مرور طالب',
          message: notifMsg,
          type: 'password_reset',
          relatedEntity: 'student',
          relatedId: studentRow.student_id,
        });
        writeAuditLog({
          userId: null,
          action: 'PASSWORD_RESET_REQUESTED',
          entityType: 'student',
          entityId: studentRow.student_id,
          details: {accountType: 'student', studentCode: studentRow.student_code},
          ipAddress: safeIp,
        });
      } else {
        writeAuditLog({
          userId: null,
          action: 'PASSWORD_RESET_REQUEST_IGNORED',
          entityType: 'auth',
          entityId: '',
          details: {accountType: 'student'},
          ipAddress: safeIp,
        });
      }
      res.json(genericResponse);
      return;
    }

    const lowerUsername = normalized.toLowerCase();
    const staffRow = db
      .prepare(
        `SELECT id, username, full_name, role
         FROM users
         WHERE LOWER(username) = ?
           AND role IN ('teacher', 'accountant', 'attendance_operator')
           AND status = 'active'
         LIMIT 1`
      )
      .get(lowerUsername) as {id: number; username: string; full_name: string; role: string} | undefined;

    if (staffRow) {
      const notifMsg = note
        ? `المستخدم ${staffRow.full_name} (${staffRow.username}) طلب إعادة تعيين كلمة المرور. ملاحظة: ${note}`
        : `المستخدم ${staffRow.full_name} (${staffRow.username}) طلب إعادة تعيين كلمة المرور.`;
      createNotification({
        recipientRole: 'admin',
        title: 'طلب إعادة تعيين كلمة مرور موظف/معلم',
        message: notifMsg,
        type: 'password_reset',
        relatedEntity: 'user',
        relatedId: staffRow.id,
      });
      writeAuditLog({
        userId: null,
        action: 'PASSWORD_RESET_REQUESTED',
        entityType: 'user',
        entityId: staffRow.id,
        details: {accountType: 'staff', username: staffRow.username, role: staffRow.role},
        ipAddress: safeIp,
      });
    } else {
      writeAuditLog({
        userId: null,
        action: 'PASSWORD_RESET_REQUEST_IGNORED',
        entityType: 'auth',
        entityId: '',
        details: {accountType: 'staff'},
        ipAddress: safeIp,
      });
    }
    res.json(genericResponse);
  });

  // Emergency Admin Recovery (Requires Server Secret ADMIN_RECOVERY_KEY)
  router.post('/auth/admin-recovery', (req, res) => {
    const safeIp = getClientIp(req) || 'unknown';
    const failedAttempts = countRecentAuditAttempts(['ADMIN_RECOVERY_FAILED'], safeIp, 15);
    if (failedAttempts >= 5) {
      res.status(429).json({
        error: 'تم حظر محاولات استرداد المدير مؤقتاً بسبب تكرار المحاولات الفاشلة. يرجى الانتظار 15 دقيقة.',
      });
      return;
    }

    const configuredKey = (process.env.ADMIN_RECOVERY_KEY || '').trim();
    if (!configuredKey || configuredKey.length < 16) {
      res.status(503).json({
        error:
          'آلية استرداد المدير غير مفعلة على الخادم. يرجى ضبط متغير البيئة السري ADMIN_RECOVERY_KEY (بطول 16 حرفاً على الأقل) في إعدادات الخادم.',
      });
      return;
    }

    const username = cleanText(req.body?.username, 80).toLowerCase();
    const recoveryKey = typeof req.body?.recovery_key === 'string' ? req.body.recovery_key.trim() : '';
    const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';

    if (!username || !recoveryKey) {
      res.status(400).json({error: 'يرجى إدخال اسم مستخدم المدير ومفتاح الاسترداد السري.'});
      return;
    }
    if (newPassword.length < 8) {
      res.status(400).json({error: 'يجب أن لا تقل كلمة مرور المدير الجديدة عن 8 أحرف.'});
      return;
    }

    const keyValid = verifySecretConstantTime(recoveryKey, configuredKey);
    const adminUser = db
      .prepare(`SELECT id, username, status FROM users WHERE LOWER(username) = ? AND role = 'admin' LIMIT 1`)
      .get(username) as {id: number; username: string; status: string} | undefined;

    if (!keyValid || !adminUser || adminUser.status !== 'active') {
      writeAuditLog({
        userId: null,
        action: 'ADMIN_RECOVERY_FAILED',
        entityType: 'auth',
        entityId: '',
        details: {reason: keyValid ? 'invalid_admin_account' : 'invalid_recovery_key'},
        ipAddress: safeIp,
      });
      res.status(403).json({error: 'تعذر التحقق من بيانات استرداد المدير.'});
      return;
    }

    db.transaction(() => {
      db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).run(
        hashPassword(newPassword),
        adminUser.id
      );
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(adminUser.id);
      writeAuditLog({
        userId: adminUser.id,
        action: 'ADMIN_PASSWORD_RECOVERED',
        entityType: 'user',
        entityId: adminUser.id,
        details: {username: adminUser.username, sessionsInvalidated: true},
        ipAddress: safeIp,
      });
    })();

    res.json({
      success: true,
      message: 'تم إعادة تعيين كلمة مرور المدير بنجاح وإنهاء جميع الجلسات السابقة. يمكنك الآن تسجيل الدخول بكلمة المرور الجديدة.',
    });
  });

  // =========================================================================
  // 2. PUBLIC STUDENT SELF-REGISTRATION (No SMS / Admin Approval Workflow)
  // =========================================================================
  router.get('/public/registration-options', (_req, res) => {
    const registrationOpen = getSetting('registration_open', '1') === '1';
    const centerName = getSetting('center_name', 'Scan & Pay');
    const currencyLabel = getSetting('currency_label', 'ج.م');

    const teachers = db
      .prepare(
        `SELECT id, teacher_code, full_name, subject
         FROM teachers
         WHERE status = 'active'
         ORDER BY full_name ASC`
      )
      .all();

    const groups = db
      .prepare(
        `SELECT g.id, g.name, g.teacher_id, t.full_name as teacher_name, g.stage, g.grade,
                g.days_of_week, g.start_time, g.end_time, g.monthly_fee, g.max_capacity,
                (SELECT COUNT(*) FROM student_groups sg WHERE sg.group_id = g.id AND sg.status = 'active') as enrolled_count
         FROM groups g
         JOIN teachers t ON t.id = g.teacher_id
         WHERE g.status = 'active' AND t.status = 'active'
         ORDER BY g.stage ASC, g.grade ASC, g.name ASC`
      )
      .all();

    res.json({registrationOpen, centerName, currencyLabel, teachers, groups});
  });

  router.post('/public/register', (req, res) => {
    if (getSetting('registration_open', '1') !== '1') {
      res.status(403).json({error: 'التسجيل الذاتي مغلق حالياً من قبل الإدارة.'});
      return;
    }

    const fullName = cleanText(req.body?.full_name, 140);
    const phone = normalizePhone(req.body?.phone);
    const parentPhone = normalizePhone(req.body?.parent_phone);
    const stage = cleanText(req.body?.stage, 80);
    const grade = cleanText(req.body?.grade, 80);
    const schoolName = cleanText(req.body?.school_name, 140);
    const address = cleanText(req.body?.address, 200);
    const preferredTeacherId = req.body?.preferred_teacher_id ? Number(req.body.preferred_teacher_id) : null;
    const preferredGroupId = req.body?.preferred_group_id ? Number(req.body.preferred_group_id) : null;
    const consentAccepted = Boolean(req.body?.consent_accepted);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (fullName.length < 4) {
      res.status(400).json({error: 'يرجى إدخال الاسم العربي الثلاثي أو الرباعي بشكل صحيح.'});
      return;
    }
    if (!isValidPhone(phone)) {
      res.status(400).json({error: 'رقم هاتف الطالب غير صحيح. يرجى إدخال رقم موبايل صحيح.'});
      return;
    }
    if (!isValidPhone(parentPhone)) {
      res.status(400).json({error: 'رقم هاتف ولي الأمر غير صحيح. يرجى إدخال رقم موبايل صحيح.'});
      return;
    }
    if (!stage || !grade) {
      res.status(400).json({error: 'يرجى اختيار المرحلة الدراسية والصف الدراسي.'});
      return;
    }
    if (!consentAccepted) {
      res.status(400).json({error: 'يجب الموافقة على إقرار صحة البيانات قبل تأكيد التسجيل.'});
      return;
    }
    if (password.length < 6) {
      res.status(400).json({error: 'يرجى اختيار كلمة مرور لحساب الطالب (6 أحرف على الأقل).'});
      return;
    }

    let photoData = '';
    try {
      photoData = validatePhotoDataUrl(req.body?.photo_data);
    } catch (e: unknown) {
      res.status(400).json({error: e instanceof Error ? e.message : 'صورة غير صالحة.'});
      return;
    }

    // Check duplicate phone / duplicate registration
    const existingPhone = db
      .prepare('SELECT id, student_code, status FROM students WHERE phone = ?')
      .get(phone) as {id: number; student_code: string; status: string} | undefined;
    if (existingPhone) {
      const statusText =
        existingPhone.status === 'pending'
          ? `لديك طلب تسجيل سابق قيد المراجعة بكود ${existingPhone.student_code}.`
          : `رقم الهاتف مسجل بالفعل في النظام بكود ${existingPhone.student_code}.`;
      res.status(409).json({error: statusText});
      return;
    }

    const existingSameNameParent = db
      .prepare('SELECT id, student_code FROM students WHERE full_name = ? AND parent_phone = ?')
      .get(fullName, parentPhone) as {id: number; student_code: string} | undefined;
    if (existingSameNameParent) {
      res.status(409).json({
        error: `يوجد تسجيل مطابق بالفعل لهذا الطالب ورقم ولي الأمر (${existingSameNameParent.student_code}).`,
      });
      return;
    }

    try {
      const created = db.transaction(() => {
        const studentCode = generateNextCode('student');
        const qrToken = generateQrToken();

        const studentRes = db
          .prepare(
            `INSERT INTO students (
              student_code, qr_token, full_name, phone, parent_phone,
              stage, grade, school_name, address, photo_data,
              status, consent_accepted
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1)`
          )
          .run(
            studentCode,
            qrToken,
            fullName,
            phone,
            parentPhone,
            stage,
            grade,
            schoolName,
            address,
            photoData
          );

        const studentId = Number(studentRes.lastInsertRowid);

        // Create pending student login account (activates ONLY on admin approval)
        db.prepare(
          `INSERT INTO users (username, full_name, phone, password_hash, role, student_id, status)
           VALUES (?, ?, ?, ?, 'student', ?, 'pending')`
        ).run(studentCode, fullName, phone, hashPassword(password), studentId);

        db.prepare(
          `INSERT INTO student_registration_requests (
            student_id, preferred_teacher_id, preferred_group_id, status
          ) VALUES (?, ?, ?, 'pending')`
        ).run(studentId, preferredTeacherId, preferredGroupId);

        createNotification({
          recipientRole: 'admin',
          title: 'طلب تسجيل طالب جديد',
          message: `قام الطالب ${fullName} بالتسجيل (${studentCode}) وبانتظار موافقة الإدارة.`,
          type: 'registration',
          relatedEntity: 'student',
          relatedId: studentId,
        });

        writeAuditLog({
          action: 'STUDENT_SELF_REGISTERED',
          entityType: 'student',
          entityId: studentId,
          details: {studentCode, fullName, phone},
          ipAddress: getClientIp(req),
        });

        return {studentId, studentCode};
      })();

      res.status(201).json({
        student_id: created.studentId,
        student_code: created.studentCode,
        status: 'pending',
        message:
          'تم استلام طلب التسجيل بنجاح وتوليد رقمك التعريفي الدائم. لا يتم إرسال رسائل SMS، وحسابك الآن قيد المراجعة وسيتم تفعيله فور موافقة الإدارة.',
      });
    } catch (err: unknown) {
      res.status(500).json({error: 'حدث خطأ أثناء حفظ طلب التسجيل. يرجى المحاولة مرة أخرى.'});
    }
  });

  // =========================================================================
  // 3. DASHBOARD & NOTIFICATIONS
  // =========================================================================
  router.get('/dashboard', requireAuth, requireRoles('admin', 'teacher', 'accountant', 'attendance_operator'), (req, res) => {
    const user = req.authUser!;
    const currentMonth = getCurrentBillingMonth();
    const today = getTodayIsoDate();
    const isTeacher = user.role === 'teacher' && user.teacher_id != null;

    if (isTeacher) {
      const tid = user.teacher_id!;
      const totalGroups = (
        db.prepare(`SELECT COUNT(*) as c FROM groups WHERE teacher_id = ? AND status != 'archived'`).get(tid) as {c: number}
      ).c;
      const approvedStudents = (
        db
          .prepare(
            `SELECT COUNT(DISTINCT sg.student_id) as c
             FROM student_groups sg
             JOIN groups g ON g.id = sg.group_id
             JOIN students s ON s.id = sg.student_id
             WHERE g.teacher_id = ? AND sg.status = 'active' AND s.status = 'approved'`
          )
          .get(tid) as {c: number}
      ).c;
      const todayAttendance = (
        db
          .prepare(
            `SELECT COUNT(*) as c FROM attendance a
             JOIN groups g ON g.id = a.group_id
             WHERE g.teacher_id = ? AND a.session_date = ?`
          )
          .get(tid, today) as {c: number}
      ).c;
      const monthlyCollected = (
        db
          .prepare(
            `SELECT COALESCE(SUM(amount), 0) as total FROM payments
             WHERE teacher_id = ? AND billing_month = ? AND is_reversed = 0`
          )
          .get(tid, currentMonth) as {total: number}
      ).total;
      const totalCollected = (
        db
          .prepare(
            `SELECT COALESCE(SUM(amount), 0) as total FROM payments
             WHERE teacher_id = ? AND is_reversed = 0`
          )
          .get(tid) as {total: number}
      ).total;
      const monthlyBilled = (
        db
          .prepare(
            `SELECT COALESCE(SUM(mf.final_amount), 0) as total
             FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id
             WHERE g.teacher_id = ? AND mf.billing_month = ?`
          )
          .get(tid, currentMonth) as {total: number}
      ).total;
      const outstandingBalance = (
        db
          .prepare(
            `SELECT COALESCE(SUM(mf.remaining_amount), 0) as total
             FROM monthly_fees mf
             JOIN groups g ON g.id = mf.group_id
             WHERE g.teacher_id = ? AND mf.status IN ('unpaid', 'partial')`
          )
          .get(tid) as {total: number}
      ).total;
      const recentPayments = db
        .prepare(
          `SELECT p.id, p.transaction_number, p.amount, p.payment_method, p.payment_date, p.billing_month, p.is_reversed,
                  s.full_name as student_name, s.student_code, g.name as group_name
           FROM payments p
           JOIN students s ON s.id = p.student_id
           JOIN groups g ON g.id = p.group_id
           WHERE p.teacher_id = ?
           ORDER BY p.created_at DESC LIMIT 6`
        )
        .all(tid);
      const recentStudents = db
        .prepare(
          `SELECT DISTINCT s.id as student_id, s.student_code, s.full_name, s.phone, s.stage, s.grade, s.status, s.created_at,
                  g.name as preferred_group_name
           FROM student_groups sg
           JOIN groups g ON g.id = sg.group_id
           JOIN students s ON s.id = sg.student_id
           WHERE g.teacher_id = ? AND sg.status = 'active' AND s.status != 'archived'
           ORDER BY s.created_at DESC LIMIT 6`
        )
        .all(tid);

      const payMonths = db
        .prepare(
          `SELECT billing_month, COUNT(*) as tx_count, COALESCE(SUM(amount), 0) as collected
           FROM payments WHERE teacher_id = ? AND is_reversed = 0
           GROUP BY billing_month ORDER BY billing_month DESC LIMIT 6`
        )
        .all(tid) as Array<{billing_month: string; tx_count: number; collected: number}>;
      const feeMonths = db
        .prepare(
          `SELECT mf.billing_month, COALESCE(SUM(mf.final_amount), 0) as billed, COALESCE(SUM(mf.remaining_amount), 0) as remaining
           FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id
           WHERE g.teacher_id = ?
           GROUP BY mf.billing_month ORDER BY mf.billing_month DESC LIMIT 6`
        )
        .all(tid) as Array<{billing_month: string; billed: number; remaining: number}>;

      const trendMap = new Map<string, {billing_month: string; collected: number; billed: number; remaining: number; tx_count: number}>();
      for (const f of feeMonths) {
        trendMap.set(f.billing_month, {billing_month: f.billing_month, collected: 0, billed: f.billed, remaining: f.remaining, tx_count: 0});
      }
      for (const p of payMonths) {
        const cur = trendMap.get(p.billing_month) || {billing_month: p.billing_month, collected: 0, billed: 0, remaining: 0, tx_count: 0};
        cur.collected = p.collected;
        cur.tx_count = p.tx_count;
        trendMap.set(p.billing_month, cur);
      }
      const monthlyTrend = Array.from(trendMap.values())
        .sort((a, b) => a.billing_month.localeCompare(b.billing_month))
        .slice(-6);

      const subscriptionSummary = db
        .prepare(
          `SELECT mf.status, COUNT(*) as count, COALESCE(SUM(mf.final_amount), 0) as total_billed,
                  COALESCE(SUM(mf.paid_amount), 0) as total_paid, COALESCE(SUM(mf.remaining_amount), 0) as total_remaining
           FROM monthly_fees mf JOIN groups g ON g.id = mf.group_id
           WHERE g.teacher_id = ? AND mf.billing_month = ?
           GROUP BY mf.status`
        )
        .all(tid, currentMonth);

      res.json({
        kpis: {
          totalStudents: approvedStudents,
          pendingRequests: 0,
          approvedStudents,
          totalTeachers: 1,
          totalGroups,
          todayAttendance,
          monthlyCollected,
          totalCollected,
          monthlyBilled,
          outstandingBalance,
        },
        currentMonth,
        today,
        recentRegistrations: [],
        recentStudents,
        recentPayments,
        monthlyTrend,
        subscriptionSummary,
      });
      return;
    }

    const totalStudents = (db.prepare(`SELECT COUNT(*) as c FROM students WHERE status != 'archived'`).get() as {c: number}).c;
    const pendingRequests = (
      db.prepare(`SELECT COUNT(*) as c FROM student_registration_requests WHERE status = 'pending'`).get() as {c: number}
    ).c;
    const approvedStudents = (db.prepare(`SELECT COUNT(*) as c FROM students WHERE status = 'approved'`).get() as {c: number}).c;
    const totalTeachers = (db.prepare(`SELECT COUNT(*) as c FROM teachers WHERE status = 'active'`).get() as {c: number}).c;
    const totalGroups = (db.prepare(`SELECT COUNT(*) as c FROM groups WHERE status = 'active'`).get() as {c: number}).c;
    const todayAttendance = (
      db.prepare(`SELECT COUNT(*) as c FROM attendance WHERE session_date = ?`).get(today) as {c: number}
    ).c;
    const monthlyCollected = (
      db
        .prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM payments WHERE billing_month = ? AND is_reversed = 0`)
        .get(currentMonth) as {total: number}
    ).total;
    const totalCollected = (
      db
        .prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM payments WHERE is_reversed = 0`)
        .get() as {total: number}
    ).total;
    const monthlyBilled = (
      db
        .prepare(`SELECT COALESCE(SUM(final_amount), 0) as total FROM monthly_fees WHERE billing_month = ?`)
        .get(currentMonth) as {total: number}
    ).total;
    const outstandingBalance = (
      db
        .prepare(`SELECT COALESCE(SUM(remaining_amount), 0) as total FROM monthly_fees WHERE status IN ('unpaid', 'partial')`)
        .get() as {total: number}
    ).total;

    const recentRegistrations = db
      .prepare(
        `SELECT r.id as request_id, r.status, r.created_at,
                s.id as student_id, s.student_code, s.full_name, s.phone, s.stage, s.grade,
                t.full_name as preferred_teacher_name, g.name as preferred_group_name
         FROM student_registration_requests r
         JOIN students s ON s.id = r.student_id
         LEFT JOIN teachers t ON t.id = r.preferred_teacher_id
         LEFT JOIN groups g ON g.id = r.preferred_group_id
         ORDER BY r.created_at DESC LIMIT 6`
      )
      .all();

    const recentStudents = db
      .prepare(
        `SELECT s.id as student_id, s.student_code, s.full_name, s.phone, s.stage, s.grade, s.status, s.created_at,
                (SELECT g.name FROM student_groups sg JOIN groups g ON g.id = sg.group_id WHERE sg.student_id = s.id AND sg.status = 'active' LIMIT 1) as preferred_group_name
         FROM students s
         WHERE s.status != 'archived'
         ORDER BY s.created_at DESC LIMIT 6`
      )
      .all();

    const recentPayments = db
      .prepare(
        `SELECT p.id, p.transaction_number, p.amount, p.payment_method, p.payment_date, p.billing_month, p.is_reversed,
                s.full_name as student_name, s.student_code, g.name as group_name, t.full_name as teacher_name
         FROM payments p
         JOIN students s ON s.id = p.student_id
         JOIN groups g ON g.id = p.group_id
         JOIN teachers t ON t.id = p.teacher_id
         ORDER BY p.created_at DESC LIMIT 6`
      )
      .all();

    const payMonths = db
      .prepare(
        `SELECT billing_month, COUNT(*) as tx_count, COALESCE(SUM(amount), 0) as collected
         FROM payments WHERE is_reversed = 0
         GROUP BY billing_month ORDER BY billing_month DESC LIMIT 6`
      )
      .all() as Array<{billing_month: string; tx_count: number; collected: number}>;
    const feeMonths = db
      .prepare(
        `SELECT billing_month, COALESCE(SUM(final_amount), 0) as billed, COALESCE(SUM(remaining_amount), 0) as remaining
         FROM monthly_fees
         GROUP BY billing_month ORDER BY billing_month DESC LIMIT 6`
      )
      .all() as Array<{billing_month: string; billed: number; remaining: number}>;

    const trendMap = new Map<string, {billing_month: string; collected: number; billed: number; remaining: number; tx_count: number}>();
    for (const f of feeMonths) {
      trendMap.set(f.billing_month, {billing_month: f.billing_month, collected: 0, billed: f.billed, remaining: f.remaining, tx_count: 0});
    }
    for (const p of payMonths) {
      const cur = trendMap.get(p.billing_month) || {billing_month: p.billing_month, collected: 0, billed: 0, remaining: 0, tx_count: 0};
      cur.collected = p.collected;
      cur.tx_count = p.tx_count;
      trendMap.set(p.billing_month, cur);
    }
    const monthlyTrend = Array.from(trendMap.values())
      .sort((a, b) => a.billing_month.localeCompare(b.billing_month))
      .slice(-6);

    const subscriptionSummary = db
      .prepare(
        `SELECT status, COUNT(*) as count, COALESCE(SUM(final_amount), 0) as total_billed,
                COALESCE(SUM(paid_amount), 0) as total_paid, COALESCE(SUM(remaining_amount), 0) as total_remaining
         FROM monthly_fees WHERE billing_month = ?
         GROUP BY status`
      )
      .all(currentMonth);

    res.json({
      kpis: {
        totalStudents,
        pendingRequests,
        approvedStudents,
        totalTeachers,
        totalGroups,
        todayAttendance,
        monthlyCollected,
        totalCollected,
        monthlyBilled,
        outstandingBalance,
      },
      currentMonth,
      today,
      recentRegistrations,
      recentStudents,
      recentPayments,
      monthlyTrend,
      subscriptionSummary,
    });
  });

  router.get('/notifications', requireAuth, (req, res) => {
    const user = req.authUser!;
    const rows = db
      .prepare(
        `SELECT * FROM notifications
         WHERE recipient_user_id = ? OR (recipient_user_id IS NULL AND recipient_role = ?)
         ORDER BY created_at DESC LIMIT 30`
      )
      .all(user.id, user.role);
    res.json({notifications: rows});
  });

  router.patch('/notifications/:id/read', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(id);
    res.json({success: true});
  });

  router.post('/notifications/read-all', requireAuth, (req, res) => {
    const user = req.authUser!;
    db.prepare(
      `UPDATE notifications SET is_read = 1
       WHERE recipient_user_id = ? OR (recipient_user_id IS NULL AND recipient_role = ?)`
    ).run(user.id, user.role);
    res.json({success: true});
  });

  // =========================================================================
  // 4. REGISTRATION REQUESTS (ADMIN APPROVAL WORKFLOW)
  // =========================================================================
  router.get('/registrations', requireAuth, requireRoles('admin'), (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : 'all';
    const params: unknown[] = [];
    let where = '';
    if (status !== 'all' && ['pending', 'approved', 'rejected'].includes(status)) {
      where = 'WHERE r.status = ?';
      params.push(status);
    }

    const rows = db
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
      .all(...params);

    res.json({requests: rows});
  });

  router.post('/registrations/:id/approve', requireAuth, requireRoles('admin'), (req, res) => {
    const reqId = Number(req.params.id);
    const groupIds: number[] = Array.isArray(req.body?.group_ids)
      ? req.body.group_ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0)
      : [];
    const generateCurrentFee = req.body?.generate_current_fee !== false;
    const reviewNotes = cleanText(req.body?.review_notes, 300);

    const regRow = db
      .prepare('SELECT * FROM student_registration_requests WHERE id = ?')
      .get(reqId) as
      | {id: number; student_id: number; preferred_group_id: number | null; status: string}
      | undefined;

    if (!regRow) {
      res.status(404).json({error: 'طلب التسجيل غير موجود.'});
      return;
    }
    if (regRow.status === 'approved') {
      res.status(400).json({error: 'تمت الموافقة على هذا الطلب مسبقاً.'});
      return;
    }

    const targetGroups = groupIds.length > 0 ? groupIds : regRow.preferred_group_id ? [regRow.preferred_group_id] : [];
    const currentMonth = getCurrentBillingMonth();
    const defaultFee = parsePositiveNumber(getSetting('default_monthly_fee', '300'), 300);

    db.transaction(() => {
      db.prepare(
        `UPDATE student_registration_requests
         SET status = 'approved', review_notes = ?, reviewed_by = ?, reviewed_at = datetime('now')
         WHERE id = ?`
      ).run(reviewNotes, req.authUser!.id, reqId);

      db.prepare(
        `UPDATE students
         SET status = 'approved', approved_at = datetime('now'), updated_at = datetime('now')
         WHERE id = ?`
      ).run(regRow.student_id);

      db.prepare(
        `UPDATE users SET status = 'active', updated_at = datetime('now')
         WHERE student_id = ? AND role = 'student'`
      ).run(regRow.student_id);

      for (const gid of targetGroups) {
        const groupRow = db.prepare('SELECT id, monthly_fee FROM groups WHERE id = ?').get(gid) as
          | {id: number; monthly_fee: number}
          | undefined;
        if (!groupRow) continue;

        db.prepare(
          `INSERT INTO student_groups (student_id, group_id, status)
           VALUES (?, ?, 'active')
           ON CONFLICT(student_id, group_id) DO UPDATE SET status = 'active'`
        ).run(regRow.student_id, gid);

        if (generateCurrentFee) {
          const baseAmount = groupRow.monthly_fee ?? defaultFee;
          const calc = recalculateMonthlyFeeStatus(baseAmount, 0, 0, 0);
          db.prepare(
            `INSERT OR IGNORE INTO monthly_fees (
              student_id, group_id, billing_month, base_amount, discount_amount,
              final_amount, paid_amount, remaining_amount, is_exempt, status
            ) VALUES (?, ?, ?, ?, 0, ?, 0, ?, 0, ?)`
          ).run(
            regRow.student_id,
            gid,
            currentMonth,
            baseAmount,
            calc.final_amount,
            calc.remaining_amount,
            calc.status
          );
        }
      }

      db.prepare(
        `UPDATE notifications SET is_read = 1 WHERE related_entity = 'student' AND related_id = ?`
      ).run(regRow.student_id);

      writeAuditLog({
        userId: req.authUser!.id,
        action: 'APPROVE_REGISTRATION',
        entityType: 'student',
        entityId: regRow.student_id,
        details: {requestId: reqId, targetGroups, reviewNotes},
        ipAddress: getClientIp(req),
      });
    })();

    res.json({success: true, message: 'تمت الموافقة على الطالب وتفعيل حسابه وبطاقة الـ QR بنجاح.'});
  });

  router.post('/registrations/:id/reject', requireAuth, requireRoles('admin'), (req, res) => {
    const reqId = Number(req.params.id);
    const reviewNotes = cleanText(req.body?.review_notes, 300);

    const regRow = db
      .prepare('SELECT * FROM student_registration_requests WHERE id = ?')
      .get(reqId) as {id: number; student_id: number; status: string} | undefined;

    if (!regRow) {
      res.status(404).json({error: 'طلب التسجيل غير موجود.'});
      return;
    }

    db.transaction(() => {
      db.prepare(
        `UPDATE student_registration_requests
         SET status = 'rejected', review_notes = ?, reviewed_by = ?, reviewed_at = datetime('now')
         WHERE id = ?`
      ).run(reviewNotes, req.authUser!.id, reqId);

      db.prepare(
        `UPDATE students SET status = 'rejected', updated_at = datetime('now') WHERE id = ?`
      ).run(regRow.student_id);

      db.prepare(
        `UPDATE users SET status = 'inactive', updated_at = datetime('now')
         WHERE student_id = ? AND role = 'student'`
      ).run(regRow.student_id);

      db.prepare(
        `UPDATE notifications SET is_read = 1 WHERE related_entity = 'student' AND related_id = ?`
      ).run(regRow.student_id);

      writeAuditLog({
        userId: req.authUser!.id,
        action: 'REJECT_REGISTRATION',
        entityType: 'student',
        entityId: regRow.student_id,
        details: {requestId: reqId, reviewNotes},
        ipAddress: getClientIp(req),
      });
    })();

    res.json({success: true, message: 'تم رفض طلب التسجيل مع الاحتفاظ بسجل الكود وعدم إعادة استخدامه.'});
  });

  // =========================================================================
  // 5. STUDENTS MANAGEMENT & STUDENT PORTAL
  // =========================================================================
  router.get('/student/me', requireAuth, requireRoles('student'), (req, res) => {
    const studentId = req.authUser!.student_id;
    if (!studentId) {
      res.status(404).json({error: 'ملف الطالب غير مرتبط بهذا الحساب.'});
      return;
    }
    const detail = getStudentFullDetails(studentId);
    if (!detail) {
      res.status(404).json({error: 'بيانات الطالب غير موجودة.'});
      return;
    }
    res.json(detail);
  });

  router.get('/students', requireAuth, requireRoles('admin', 'teacher', 'accountant', 'attendance_operator'), (req, res) => {
    const user = req.authUser!;
    const search = cleanText(req.query.search, 120);
    const status = typeof req.query.status === 'string' ? req.query.status : 'all';
    const groupId = req.query.group_id ? Number(req.query.group_id) : null;

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (status !== 'all' && ['pending', 'approved', 'rejected', 'archived'].includes(status)) {
      conditions.push('s.status = ?');
      params.push(status);
    } else if (status === 'all') {
      // Show all except archived by default unless archived explicitly requested
      conditions.push("s.status != 'archived'");
    }

    if (search) {
      const normalized = normalizePhone(search);
      conditions.push('(s.full_name LIKE ? OR s.student_code LIKE ? OR s.phone LIKE ? OR s.parent_phone LIKE ?)');
      params.push(`%${search}%`, `%${search.toUpperCase()}%`, `%${normalized || search}%`, `%${normalized || search}%`);
    }

    if (groupId) {
      conditions.push(
        `EXISTS (SELECT 1 FROM student_groups sg WHERE sg.student_id = s.id AND sg.group_id = ? AND sg.status = 'active')`
      );
      params.push(groupId);
    }

    if (user.role === 'teacher' && user.teacher_id != null) {
      conditions.push(
        `EXISTS (
          SELECT 1 FROM student_groups sg
          JOIN groups g ON g.id = sg.group_id
          WHERE sg.student_id = s.id AND g.teacher_id = ? AND sg.status = 'active'
        )`
      );
      params.push(user.teacher_id);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const students = db
      .prepare(
        `SELECT s.id, s.student_code, s.qr_token, s.full_name, s.phone, s.parent_phone,
                s.stage, s.grade, s.school_name, s.address, s.photo_data, s.status,
                s.custom_monthly_fee, s.notes, s.created_at, s.approved_at,
                (SELECT COALESCE(SUM(mf.remaining_amount), 0)
                 FROM monthly_fees mf WHERE mf.student_id = s.id AND mf.status IN ('unpaid', 'partial')) as outstanding_balance,
                (SELECT COALESCE(SUM(p.amount), 0)
                 FROM payments p WHERE p.student_id = s.id AND p.is_reversed = 0) as total_paid
         FROM students s
         ${whereSql}
         ORDER BY s.id DESC`
      )
      .all(...params) as Array<Record<string, unknown>>;

    // Attach active groups for each student
    const groupStmt = db.prepare(
      `SELECT sg.group_id, sg.custom_monthly_fee, g.name as group_name, g.monthly_fee,
              t.id as teacher_id, t.full_name as teacher_name
       FROM student_groups sg
       JOIN groups g ON g.id = sg.group_id
       JOIN teachers t ON t.id = g.teacher_id
       WHERE sg.student_id = ? AND sg.status = 'active'`
    );

    const enriched = students.map((st) => ({
      ...st,
      groups: groupStmt.all(st.id),
    }));

    res.json({students: enriched});
  });

  router.get('/students/:id', requireAuth, (req, res) => {
    const studentId = Number(req.params.id);
    const user = req.authUser!;

    if (user.role === 'student' && user.student_id !== studentId) {
      res.status(403).json({error: 'لا يمكنك الاطلاع على بيانات طالب آخر.'});
      return;
    }

    if (user.role === 'teacher' && user.teacher_id != null) {
      const assigned = db
        .prepare(
          `SELECT 1 FROM student_groups sg
           JOIN groups g ON g.id = sg.group_id
           WHERE sg.student_id = ? AND g.teacher_id = ? LIMIT 1`
        )
        .get(studentId, user.teacher_id);
      if (!assigned) {
        res.status(403).json({error: 'هذا الطالب غير مسجل في مجموعاتك.'});
        return;
      }
    }

    const detail = getStudentFullDetails(studentId);
    if (!detail) {
      res.status(404).json({error: 'الطالب غير موجود.'});
      return;
    }
    res.json(detail);
  });

  router.post('/students', requireAuth, requireRoles('admin'), (req, res) => {
    const fullName = cleanText(req.body?.full_name, 140);
    const phone = normalizePhone(req.body?.phone);
    const parentPhone = normalizePhone(req.body?.parent_phone);
    const stage = cleanText(req.body?.stage, 80);
    const grade = cleanText(req.body?.grade, 80);
    const schoolName = cleanText(req.body?.school_name, 140);
    const address = cleanText(req.body?.address, 200);
    const notes = cleanText(req.body?.notes, 400);
    const customFee =
      req.body?.custom_monthly_fee !== '' && req.body?.custom_monthly_fee != null
        ? parsePositiveNumber(req.body.custom_monthly_fee)
        : null;
    const password = typeof req.body?.password === 'string' && req.body.password.trim()
      ? req.body.password.trim()
      : phone;
    const groupIds: number[] = Array.isArray(req.body?.group_ids)
      ? req.body.group_ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0)
      : [];

    if (fullName.length < 3) {
      res.status(400).json({error: 'يرجى إدخال اسم الطالب بالكامل.'});
      return;
    }
    if (!isValidPhone(phone) || !isValidPhone(parentPhone)) {
      res.status(400).json({error: 'يرجى إدخال رقم هاتف طالب وولي أمر صحيحين.'});
      return;
    }
    if (!stage || !grade) {
      res.status(400).json({error: 'يرجى تحديد المرحلة والصف الدراسي.'});
      return;
    }

    let photoData = '';
    try {
      photoData = validatePhotoDataUrl(req.body?.photo_data);
    } catch (e: unknown) {
      res.status(400).json({error: e instanceof Error ? e.message : 'صورة غير صالحة.'});
      return;
    }

    const dup = db.prepare('SELECT student_code FROM students WHERE phone = ?').get(phone) as
      | {student_code: string}
      | undefined;
    if (dup) {
      res.status(409).json({error: `رقم الهاتف مسجل بالفعل للطالب ${dup.student_code}.`});
      return;
    }

    const currentMonth = getCurrentBillingMonth();
    const defaultFee = parsePositiveNumber(getSetting('default_monthly_fee', '300'), 300);

    const created = db.transaction(() => {
      const studentCode = generateNextCode('student');
      const qrToken = generateQrToken();

      const info = db
        .prepare(
          `INSERT INTO students (
            student_code, qr_token, full_name, phone, parent_phone,
            stage, grade, school_name, address, photo_data,
            status, custom_monthly_fee, consent_accepted, notes, approved_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, 1, ?, datetime('now'))`
        )
        .run(
          studentCode,
          qrToken,
          fullName,
          phone,
          parentPhone,
          stage,
          grade,
          schoolName,
          address,
          photoData,
          customFee,
          notes
        );

      const studentId = Number(info.lastInsertRowid);

      db.prepare(
        `INSERT INTO users (username, full_name, phone, password_hash, role, student_id, status)
         VALUES (?, ?, ?, ?, 'student', ?, 'active')`
      ).run(studentCode, fullName, phone, hashPassword(password), studentId);

      for (const gid of groupIds) {
        const groupRow = db.prepare('SELECT id, monthly_fee FROM groups WHERE id = ?').get(gid) as
          | {id: number; monthly_fee: number}
          | undefined;
        if (!groupRow) continue;

        db.prepare(
          `INSERT OR IGNORE INTO student_groups (student_id, group_id, status) VALUES (?, ?, 'active')`
        ).run(studentId, gid);

        const baseAmount = customFee ?? groupRow.monthly_fee ?? defaultFee;
        const calc = recalculateMonthlyFeeStatus(baseAmount, 0, 0, 0);
        db.prepare(
          `INSERT OR IGNORE INTO monthly_fees (
            student_id, group_id, billing_month, base_amount, discount_amount,
            final_amount, paid_amount, remaining_amount, is_exempt, status
          ) VALUES (?, ?, ?, ?, 0, ?, 0, ?, 0, ?)`
        ).run(studentId, gid, currentMonth, baseAmount, calc.final_amount, calc.remaining_amount, calc.status);
      }

      writeAuditLog({
        userId: req.authUser!.id,
        action: 'CREATE_STUDENT_MANUAL',
        entityType: 'student',
        entityId: studentId,
        details: {studentCode, fullName, groupIds},
        ipAddress: getClientIp(req),
      });

      return {id: studentId, student_code: studentCode, qr_token: qrToken};
    })();

    res.status(201).json({student: created, message: 'تم إضافة الطالب بنجاح وتوليد الرقم التعريفي والـ QR.'});
  });

  router.put('/students/:id', requireAuth, requireRoles('admin'), (req, res) => {
    const studentId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM students WHERE id = ?').get(studentId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({error: 'الطالب غير موجود.'});
      return;
    }

    const fullName = cleanText(req.body?.full_name ?? existing.full_name, 140);
    const phone = normalizePhone(req.body?.phone ?? existing.phone);
    const parentPhone = normalizePhone(req.body?.parent_phone ?? existing.parent_phone);
    const stage = cleanText(req.body?.stage ?? existing.stage, 80);
    const grade = cleanText(req.body?.grade ?? existing.grade, 80);
    const schoolName = cleanText(req.body?.school_name ?? existing.school_name, 140);
    const address = cleanText(req.body?.address ?? existing.address, 200);
    const notes = cleanText(req.body?.notes ?? existing.notes, 400);
    const customFee =
      req.body?.custom_monthly_fee === '' || req.body?.custom_monthly_fee === null
        ? null
        : req.body?.custom_monthly_fee !== undefined
          ? parsePositiveNumber(req.body.custom_monthly_fee)
          : (existing.custom_monthly_fee as number | null);
    const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password.trim() : '';

    if (!isValidPhone(phone) || !isValidPhone(parentPhone)) {
      res.status(400).json({error: 'رقم الهاتف غير صحيح.'});
      return;
    }

    let photoData = String(existing.photo_data || '');
    if (req.body?.photo_data !== undefined) {
      try {
        photoData = validatePhotoDataUrl(req.body.photo_data);
      } catch (e: unknown) {
        res.status(400).json({error: e instanceof Error ? e.message : 'صورة غير صالحة.'});
        return;
      }
    }

    const dup = db
      .prepare('SELECT student_code FROM students WHERE phone = ? AND id != ?')
      .get(phone, studentId) as {student_code: string} | undefined;
    if (dup) {
      res.status(409).json({error: `رقم الهاتف مستخدم بالفعل للطالب ${dup.student_code}.`});
      return;
    }

    if (newPassword.length > 0 && newPassword.length < 6) {
      res.status(400).json({error: 'كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.'});
      return;
    }

    const passwordResetDone = newPassword.length >= 6;
    db.transaction(() => {
      db.prepare(
        `UPDATE students
         SET full_name = ?, phone = ?, parent_phone = ?, stage = ?, grade = ?,
             school_name = ?, address = ?, photo_data = ?, custom_monthly_fee = ?,
             notes = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        fullName,
        phone,
        parentPhone,
        stage,
        grade,
        schoolName,
        address,
        photoData,
        customFee,
        notes,
        studentId
      );

      db.prepare(
        `UPDATE users SET full_name = ?, phone = ?, updated_at = datetime('now')
         WHERE student_id = ? AND role = 'student'`
      ).run(fullName, phone, studentId);

      if (passwordResetDone) {
        db.prepare(
          `UPDATE users SET password_hash = ?, updated_at = datetime('now')
           WHERE student_id = ? AND role = 'student'`
        ).run(hashPassword(newPassword), studentId);
        db.prepare(
          `DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE student_id = ? AND role = 'student')`
        ).run(studentId);
      }

      if (Array.isArray(req.body?.group_ids)) {
        const desiredIds = new Set<number>(
          req.body.group_ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0)
        );
        const currentRows = db
          .prepare('SELECT group_id FROM student_groups WHERE student_id = ?')
          .all(studentId) as Array<{group_id: number}>;

        for (const r of currentRows) {
          if (!desiredIds.has(r.group_id)) {
            db.prepare(
              `UPDATE student_groups SET status = 'inactive' WHERE student_id = ? AND group_id = ?`
            ).run(studentId, r.group_id);
          }
        }
        for (const gid of desiredIds) {
          db.prepare(
            `INSERT INTO student_groups (student_id, group_id, status)
             VALUES (?, ?, 'active')
             ON CONFLICT(student_id, group_id) DO UPDATE SET status = 'active'`
          ).run(studentId, gid);
        }
      }

      writeAuditLog({
        userId: req.authUser!.id,
        action: passwordResetDone ? 'ADMIN_RESET_STUDENT_PASSWORD' : 'UPDATE_STUDENT',
        entityType: 'student',
        entityId: studentId,
        details: {fullName, phone, passwordReset: passwordResetDone, sessionsInvalidated: passwordResetDone},
        ipAddress: getClientIp(req),
      });
    })();

    res.json({
      success: true,
      message: passwordResetDone
        ? 'تم تحديث بيانات الطالب وإعادة تعيين كلمة المرور وإنهاء جلساته السابقة.'
        : 'تم تحديث بيانات الطالب بنجاح.',
    });
  });

  router.post('/students/:id/reset-password', requireAuth, requireRoles('admin'), (req, res) => {
    const studentId = Number(req.params.id);
    const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password.trim() : '';
    if (newPassword.length < 6) {
      res.status(400).json({error: 'كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.'});
      return;
    }

    const student = db
      .prepare('SELECT id, student_code, full_name, phone, status FROM students WHERE id = ?')
      .get(studentId) as {id: number; student_code: string; full_name: string; phone: string; status: string} | undefined;
    if (!student) {
      res.status(404).json({error: 'الطالب غير موجود.'});
      return;
    }
    if (student.status === 'rejected' || student.status === 'archived') {
      res.status(400).json({error: 'لا يمكن إعادة تعيين كلمة مرور لطالب مرفوض أو مؤرشف.'});
      return;
    }

    const passHash = hashPassword(newPassword);
    const linkedUser = db
      .prepare(`SELECT id FROM users WHERE student_id = ? AND role = 'student' LIMIT 1`)
      .get(studentId) as {id: number} | undefined;

    if (!linkedUser && student.status !== 'approved') {
      res.status(400).json({error: 'حساب الطالب ما زال قيد المراجعة ولم يُعتمد بعد.'});
      return;
    }

    let targetUserId = linkedUser?.id ?? 0;
    db.transaction(() => {
      if (linkedUser) {
        db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).run(
          passHash,
          linkedUser.id
        );
        db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(linkedUser.id);
      } else {
        const ins = db
          .prepare(
            `INSERT INTO users (username, full_name, phone, password_hash, role, student_id, status)
             VALUES (?, ?, ?, ?, 'student', ?, 'active')`
          )
          .run(student.student_code.toLowerCase(), student.full_name, student.phone, passHash, student.id);
        targetUserId = Number(ins.lastInsertRowid);
      }
      writeAuditLog({
        userId: req.authUser!.id,
        action: 'ADMIN_RESET_STUDENT_PASSWORD',
        entityType: 'student',
        entityId: studentId,
        details: {studentCode: student.student_code, studentUserId: targetUserId, sessionsInvalidated: true},
        ipAddress: getClientIp(req),
      });
    })();

    res.json({
      success: true,
      message: `تم إعادة تعيين كلمة مرور الطالب (${student.student_code}) بنجاح وإنهاء جلساته السابقة.`,
    });
  });

  router.post('/students/:id/archive', requireAuth, requireRoles('admin'), (req, res) => {
    const studentId = Number(req.params.id);
    db.transaction(() => {
      db.prepare(`UPDATE students SET status = 'archived', updated_at = datetime('now') WHERE id = ?`).run(
        studentId
      );
      db.prepare(
        `UPDATE users SET status = 'inactive', updated_at = datetime('now') WHERE student_id = ? AND role = 'student'`
      ).run(studentId);
      writeAuditLog({
        userId: req.authUser!.id,
        action: 'ARCHIVE_STUDENT',
        entityType: 'student',
        entityId: studentId,
        ipAddress: getClientIp(req),
      });
    })();
    res.json({success: true, message: 'تم أرشفة الطالب مع الحفاظ على رقمه التعريفي وسجلاته التاريخية.'});
  });

  router.post('/students/:id/restore', requireAuth, requireRoles('admin'), (req, res) => {
    const studentId = Number(req.params.id);
    db.transaction(() => {
      db.prepare(`UPDATE students SET status = 'approved', updated_at = datetime('now') WHERE id = ?`).run(
        studentId
      );
      db.prepare(
        `UPDATE users SET status = 'active', updated_at = datetime('now') WHERE student_id = ? AND role = 'student'`
      ).run(studentId);
      writeAuditLog({
        userId: req.authUser!.id,
        action: 'RESTORE_STUDENT',
        entityType: 'student',
        entityId: studentId,
        ipAddress: getClientIp(req),
      });
    })();
    res.json({success: true, message: 'تم استعادة حساب الطالب وتفعيله بنجاح.'});
  });

  router.post('/students/import', requireAuth, requireRoles('admin'), (req, res) => {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (rows.length === 0) {
      res.status(400).json({error: 'لا توجد بيانات طلاب للاستيراد.'});
      return;
    }
    if (rows.length > 500) {
      res.status(400).json({error: 'الحد الأقصى للاستيراد في الدفعة الواحدة هو 500 طالب.'});
      return;
    }

    const allGroups = db.prepare('SELECT id, name FROM groups WHERE status = ?').all('active') as Array<{
      id: number;
      name: string;
    }>;
    const groupNameMap = new Map(allGroups.map((g) => [g.name.trim().toLowerCase(), g.id]));

    let imported = 0;
    const errors: Array<{row: number; reason: string}> = [];

    db.transaction(() => {
      rows.forEach((raw: Record<string, unknown>, idx: number) => {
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
          return;
        }
        if (!isValidPhone(phone)) {
          errors.push({row: rowNum, reason: `رقم هاتف غير صحيح (${phone || 'فارغ'})`});
          return;
        }
        const safeParent = isValidPhone(parentPhone) ? parentPhone : phone;
        const dup = db.prepare('SELECT id FROM students WHERE phone = ?').get(phone);
        if (dup) {
          errors.push({row: rowNum, reason: `رقم الهاتف مسجل مسبقاً (${phone})`});
          return;
        }

        const studentCode = generateNextCode('student');
        const qrToken = generateQrToken();
        const info = db
          .prepare(
            `INSERT INTO students (
              student_code, qr_token, full_name, phone, parent_phone,
              stage, grade, school_name, address, status, consent_accepted, approved_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', 1, datetime('now'))`
          )
          .run(studentCode, qrToken, fullName, phone, safeParent, stage, grade, schoolName, address);

        const studentId = Number(info.lastInsertRowid);
        db.prepare(
          `INSERT INTO users (username, full_name, phone, password_hash, role, student_id, status)
           VALUES (?, ?, ?, ?, 'student', ?, 'active')`
        ).run(studentCode, fullName, phone, hashPassword(phone), studentId);

        if (groupName) {
          const matchedGid = groupNameMap.get(groupName.toLowerCase());
          if (matchedGid) {
            db.prepare(
              `INSERT OR IGNORE INTO student_groups (student_id, group_id, status) VALUES (?, ?, 'active')`
            ).run(studentId, matchedGid);
          }
        }
        imported++;
      });

      writeAuditLog({
        userId: req.authUser!.id,
        action: 'IMPORT_STUDENTS_EXCEL',
        entityType: 'student',
        details: {imported, errorCount: errors.length},
        ipAddress: getClientIp(req),
      });
    })();

    res.json({imported, errors, message: `تم استيراد ${imported} طالب بنجاح.`});
  });

  // =========================================================================
  // 6. TEACHERS MANAGEMENT
  // =========================================================================
  router.get('/teachers', requireAuth, requireRoles('admin', 'teacher', 'accountant', 'attendance_operator'), (req, res) => {
    const user = req.authUser!;
    const currentMonth = getCurrentBillingMonth();
    const includeArchived = req.query.include_archived === '1';

    let where = includeArchived ? 'WHERE 1=1' : "WHERE t.status = 'active'";
    const params: unknown[] = [];

    if (user.role === 'teacher' && user.teacher_id != null) {
      where += ' AND t.id = ?';
      params.push(user.teacher_id);
    }

    const teachers = db
      .prepare(
        `SELECT t.*,
                (SELECT COUNT(*) FROM groups g WHERE g.teacher_id = t.id AND g.status = 'active') as group_count,
                (SELECT COUNT(DISTINCT sg.student_id)
                 FROM student_groups sg
                 JOIN groups g ON g.id = sg.group_id
                 JOIN students s ON s.id = sg.student_id
                 WHERE g.teacher_id = t.id AND sg.status = 'active' AND s.status = 'approved') as student_count,
                (SELECT COUNT(*) FROM attendance a
                 JOIN groups g ON g.id = a.group_id
                 WHERE g.teacher_id = t.id AND substr(a.session_date, 1, 7) = ?) as monthly_attendance,
                (SELECT COALESCE(SUM(p.amount), 0) FROM payments p
                 WHERE p.teacher_id = t.id AND p.billing_month = ? AND p.is_reversed = 0) as monthly_revenue
         FROM teachers t
         ${where}
         ORDER BY t.id DESC`
      )
      .all(currentMonth, currentMonth, ...params);

    res.json({teachers});
  });

  router.post('/teachers', requireAuth, requireRoles('admin'), (req, res) => {
    const fullName = cleanText(req.body?.full_name, 140);
    const phone = normalizePhone(req.body?.phone);
    const subject = cleanText(req.body?.subject, 100);
    const notes = cleanText(req.body?.notes, 300);
    const createAccount = Boolean(req.body?.create_account);
    const username = cleanText(req.body?.username, 80).toLowerCase();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (fullName.length < 3) {
      res.status(400).json({error: 'يرجى إدخال اسم المعلم الكامل.'});
      return;
    }
    if (!isValidPhone(phone)) {
      res.status(400).json({error: 'يرجى إدخال رقم هاتف معلم صحيح.'});
      return;
    }

    const dup = db.prepare('SELECT id FROM teachers WHERE phone = ?').get(phone);
    if (dup) {
      res.status(409).json({error: 'رقم هاتف المعلم مسجل بالفعل.'});
      return;
    }

    if (createAccount) {
      if (!username || password.length < 6) {
        res.status(400).json({error: 'لإنشاء حساب دخول للمعلم، يرجى إدخال اسم مستخدم وكلمة مرور (6 أحرف على الأقل).'});
        return;
      }
      const dupUser = db.prepare('SELECT id FROM users WHERE LOWER(username) = ?').get(username);
      if (dupUser) {
        res.status(409).json({error: 'اسم المستخدم محجوز بالفعل.'});
        return;
      }
    }

    const created = db.transaction(() => {
      const code = generateNextCode('teacher');
      const info = db
        .prepare(
          `INSERT INTO teachers (teacher_code, full_name, phone, subject, status, notes)
           VALUES (?, ?, ?, ?, 'active', ?)`
        )
        .run(code, fullName, phone, subject, notes);
      const teacherId = Number(info.lastInsertRowid);

      if (createAccount) {
        db.prepare(
          `INSERT INTO users (username, full_name, phone, password_hash, role, teacher_id, status)
           VALUES (?, ?, ?, ?, 'teacher', ?, 'active')`
        ).run(username, fullName, phone, hashPassword(password), teacherId);
      }

      writeAuditLog({
        userId: req.authUser!.id,
        action: 'CREATE_TEACHER',
        entityType: 'teacher',
        entityId: teacherId,
        details: {code, fullName, subject},
        ipAddress: getClientIp(req),
      });

      return {id: teacherId, teacher_code: code};
    })();

    res.status(201).json({teacher: created, message: 'تم إضافة المعلم بنجاح.'});
  });

  router.put('/teachers/:id', requireAuth, requireRoles('admin'), (req, res) => {
    const teacherId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM teachers WHERE id = ?').get(teacherId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({error: 'المعلم غير موجود.'});
      return;
    }

    const fullName = cleanText(req.body?.full_name ?? existing.full_name, 140);
    const phone = normalizePhone(req.body?.phone ?? existing.phone);
    const subject = cleanText(req.body?.subject ?? existing.subject, 100);
    const notes = cleanText(req.body?.notes ?? existing.notes, 300);

    if (!isValidPhone(phone)) {
      res.status(400).json({error: 'رقم الهاتف غير صحيح.'});
      return;
    }

    const dup = db
      .prepare('SELECT id FROM teachers WHERE phone = ? AND id != ?')
      .get(phone, teacherId);
    if (dup) {
      res.status(409).json({error: 'رقم الهاتف مستخدم لمعلم آخر.'});
      return;
    }

    db.prepare(
      `UPDATE teachers SET full_name = ?, phone = ?, subject = ?, notes = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(fullName, phone, subject, notes, teacherId);

    writeAuditLog({
      userId: req.authUser!.id,
      action: 'UPDATE_TEACHER',
      entityType: 'teacher',
      entityId: teacherId,
      details: {fullName, phone, subject},
      ipAddress: getClientIp(req),
    });

    res.json({success: true, message: 'تم تحديث بيانات المعلم.'});
  });

  router.post('/teachers/:id/archive', requireAuth, requireRoles('admin'), (req, res) => {
    const teacherId = Number(req.params.id);
    const targetStatus = req.body?.status === 'active' ? 'active' : 'archived';
    db.prepare(`UPDATE teachers SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(
      targetStatus,
      teacherId
    );
    writeAuditLog({
      userId: req.authUser!.id,
      action: targetStatus === 'archived' ? 'ARCHIVE_TEACHER' : 'RESTORE_TEACHER',
      entityType: 'teacher',
      entityId: teacherId,
      ipAddress: getClientIp(req),
    });
    res.json({success: true, message: targetStatus === 'archived' ? 'تم أرشفة المعلم.' : 'تم تفعيل المعلم.'});
  });

  router.get('/teachers/:id/report', requireAuth, requireRoles('admin', 'accountant', 'teacher'), (req, res) => {
    const teacherId = Number(req.params.id);
    if (req.authUser!.role === 'teacher' && req.authUser!.teacher_id !== teacherId) {
      res.status(403).json({error: 'لا يمكنك الاطلاع على تقارير معلم آخر.'});
      return;
    }
    const billingMonth = isValidBillingMonth(req.query.billing_month)
      ? req.query.billing_month
      : getCurrentBillingMonth();

    const teacher = db.prepare('SELECT * FROM teachers WHERE id = ?').get(teacherId);
    if (!teacher) {
      res.status(404).json({error: 'المعلم غير موجود.'});
      return;
    }

    const groups = db
      .prepare(
        `SELECT g.*,
                (SELECT COUNT(*) FROM student_groups sg WHERE sg.group_id = g.id AND sg.status = 'active') as student_count,
                (SELECT COUNT(*) FROM attendance a WHERE a.group_id = g.id AND substr(a.session_date, 1, 7) = ?) as attendance_count,
                (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.group_id = g.id AND p.billing_month = ? AND p.is_reversed = 0) as collected_amount,
                (SELECT COALESCE(SUM(mf.remaining_amount), 0) FROM monthly_fees mf WHERE mf.group_id = g.id AND mf.billing_month = ? AND mf.status IN ('unpaid', 'partial')) as remaining_amount
         FROM groups g WHERE g.teacher_id = ?`
      )
      .all(billingMonth, billingMonth, billingMonth, teacherId);

    const students = db
      .prepare(
        `SELECT DISTINCT s.id, s.student_code, s.full_name, s.phone, s.stage, s.grade, g.name as group_name
         FROM student_groups sg
         JOIN groups g ON g.id = sg.group_id
         JOIN students s ON s.id = sg.student_id
         WHERE g.teacher_id = ? AND sg.status = 'active' AND s.status = 'approved'
         ORDER BY s.full_name ASC`
      )
      .all(teacherId);

    res.json({teacher, billingMonth, groups, students});
  });

  // =========================================================================
  // 7. GROUPS MANAGEMENT
  // =========================================================================
  router.get('/groups', requireAuth, requireRoles('admin', 'teacher', 'accountant', 'attendance_operator'), (req, res) => {
    const user = req.authUser!;
    const includeArchived = req.query.include_archived === '1';

    let where = includeArchived ? 'WHERE 1=1' : "WHERE g.status != 'archived'";
    const params: unknown[] = [];

    if (user.role === 'teacher' && user.teacher_id != null) {
      where += ' AND g.teacher_id = ?';
      params.push(user.teacher_id);
    }

    const groups = db
      .prepare(
        `SELECT g.*, t.full_name as teacher_name, t.teacher_code,
                (SELECT COUNT(*) FROM student_groups sg
                 JOIN students s ON s.id = sg.student_id
                 WHERE sg.group_id = g.id AND sg.status = 'active' AND s.status = 'approved') as enrolled_count
         FROM groups g
         JOIN teachers t ON t.id = g.teacher_id
         ${where}
         ORDER BY g.id DESC`
      )
      .all(...params);

    res.json({groups});
  });

  router.post('/groups', requireAuth, requireRoles('admin'), (req, res) => {
    const name = cleanText(req.body?.name, 140);
    const teacherId = Number(req.body?.teacher_id);
    const stage = cleanText(req.body?.stage, 80);
    const grade = cleanText(req.body?.grade, 80);
    const daysOfWeek = cleanText(req.body?.days_of_week, 140);
    const startTime = cleanText(req.body?.start_time, 20);
    const endTime = cleanText(req.body?.end_time, 20);
    const monthlyFee = parsePositiveNumber(req.body?.monthly_fee, 300);
    const maxCapacity = Math.max(1, Math.floor(Number(req.body?.max_capacity) || 30));

    if (!name || !teacherId || !stage || !grade || !daysOfWeek || !startTime || !endTime) {
      res.status(400).json({error: 'يرجى استكمال جميع حقول المجموعة المطلوبة.'});
      return;
    }

    const teacherExists = db.prepare('SELECT id FROM teachers WHERE id = ?').get(teacherId);
    if (!teacherExists) {
      res.status(404).json({error: 'المعلم المحدد غير موجود.'});
      return;
    }

    const info = db
      .prepare(
        `INSERT INTO groups (name, teacher_id, stage, grade, days_of_week, start_time, end_time, monthly_fee, max_capacity, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`
      )
      .run(name, teacherId, stage, grade, daysOfWeek, startTime, endTime, monthlyFee, maxCapacity);

    writeAuditLog({
      userId: req.authUser!.id,
      action: 'CREATE_GROUP',
      entityType: 'group',
      entityId: Number(info.lastInsertRowid),
      details: {name, teacherId, monthlyFee},
      ipAddress: getClientIp(req),
    });

    res.status(201).json({id: Number(info.lastInsertRowid), message: 'تم إنشاء المجموعة بنجاح.'});
  });

  router.put('/groups/:id', requireAuth, requireRoles('admin'), (req, res) => {
    const groupId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM groups WHERE id = ?').get(groupId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({error: 'المجموعة غير موجودة.'});
      return;
    }

    const name = cleanText(req.body?.name ?? existing.name, 140);
    const teacherId = Number(req.body?.teacher_id ?? existing.teacher_id);
    const stage = cleanText(req.body?.stage ?? existing.stage, 80);
    const grade = cleanText(req.body?.grade ?? existing.grade, 80);
    const daysOfWeek = cleanText(req.body?.days_of_week ?? existing.days_of_week, 140);
    const startTime = cleanText(req.body?.start_time ?? existing.start_time, 20);
    const endTime = cleanText(req.body?.end_time ?? existing.end_time, 20);
    const monthlyFee = parsePositiveNumber(req.body?.monthly_fee ?? existing.monthly_fee, 0);
    const maxCapacity = Math.max(1, Math.floor(Number(req.body?.max_capacity ?? existing.max_capacity) || 30));
    const status = ['active', 'inactive', 'archived'].includes(req.body?.status)
      ? req.body.status
      : String(existing.status);

    db.prepare(
      `UPDATE groups
       SET name = ?, teacher_id = ?, stage = ?, grade = ?, days_of_week = ?,
           start_time = ?, end_time = ?, monthly_fee = ?, max_capacity = ?, status = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(name, teacherId, stage, grade, daysOfWeek, startTime, endTime, monthlyFee, maxCapacity, status, groupId);

    writeAuditLog({
      userId: req.authUser!.id,
      action: 'UPDATE_GROUP',
      entityType: 'group',
      entityId: groupId,
      details: {name, monthlyFee, status},
      ipAddress: getClientIp(req),
    });

    res.json({success: true, message: 'تم تحديث بيانات المجموعة.'});
  });

  router.get('/groups/:id/students', requireAuth, requireRoles('admin', 'teacher', 'accountant', 'attendance_operator'), (req, res) => {
    const groupId = Number(req.params.id);
    const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(groupId) as
      | {id: number; teacher_id: number}
      | undefined;
    if (!group) {
      res.status(404).json({error: 'المجموعة غير موجودة.'});
      return;
    }
    if (req.authUser!.role === 'teacher' && req.authUser!.teacher_id !== group.teacher_id) {
      res.status(403).json({error: 'لا يمكنك الوصول لطلاب مجموعة معلم آخر.'});
      return;
    }

    const students = db
      .prepare(
        `SELECT s.id, s.student_code, s.full_name, s.phone, s.stage, s.grade,
                sg.custom_monthly_fee, sg.enrolled_at
         FROM student_groups sg
         JOIN students s ON s.id = sg.student_id
         WHERE sg.group_id = ? AND sg.status = 'active' AND s.status = 'approved'
         ORDER BY s.full_name ASC`
      )
      .all(groupId);

    res.json({students});
  });

  router.post('/groups/:id/enroll', requireAuth, requireRoles('admin'), (req, res) => {
    const groupId = Number(req.params.id);
    const studentId = Number(req.body?.student_id);
    const customFee =
      req.body?.custom_monthly_fee !== '' && req.body?.custom_monthly_fee != null
        ? parsePositiveNumber(req.body.custom_monthly_fee)
        : null;

    const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(groupId) as
      | {id: number; max_capacity: number; monthly_fee: number}
      | undefined;
    if (!group) {
      res.status(404).json({error: 'المجموعة غير موجودة.'});
      return;
    }
    const enrolledCount = (
      db.prepare(`SELECT COUNT(*) as c FROM student_groups WHERE group_id = ? AND status = 'active'`).get(groupId) as {
        c: number;
      }
    ).c;
    const alreadyIn = db
      .prepare(`SELECT id FROM student_groups WHERE group_id = ? AND student_id = ? AND status = 'active'`)
      .get(groupId, studentId);
    if (!alreadyIn && enrolledCount >= group.max_capacity) {
      res.status(400).json({error: 'المجموعة وصلت للحد الأقصى للسعة الاستيعابية.'});
      return;
    }

    db.prepare(
      `INSERT INTO student_groups (student_id, group_id, custom_monthly_fee, status)
       VALUES (?, ?, ?, 'active')
       ON CONFLICT(student_id, group_id) DO UPDATE SET status = 'active', custom_monthly_fee = excluded.custom_monthly_fee`
    ).run(studentId, groupId, customFee);

    res.json({success: true, message: 'تم تسكين الطالب في المجموعة بنجاح.'});
  });

  router.delete('/groups/:id/students/:studentId', requireAuth, requireRoles('admin'), (req, res) => {
    const groupId = Number(req.params.id);
    const studentId = Number(req.params.studentId);
    db.prepare(`UPDATE student_groups SET status = 'inactive' WHERE group_id = ? AND student_id = ?`).run(
      groupId,
      studentId
    );
    res.json({success: true, message: 'تم إلغاء تسجيل الطالب من المجموعة مع الحفاظ على السجلات التاريخية.'});
  });

  // =========================================================================
  // 8. QR ATTENDANCE SCANNER & ATTENDANCE LOGS
  // =========================================================================
  router.post('/attendance/scan', requireAuth, requireRoles('admin', 'teacher', 'attendance_operator'), (req, res) => {
    const qrToken = cleanText(req.body?.qr_token, 120);
    const studentCode = cleanText(req.body?.student_code, 40).toUpperCase();
    const studentIdParam = req.body?.student_id ? Number(req.body.student_id) : null;
    const groupId = Number(req.body?.group_id);
    const sessionDate = isValidIsoDate(req.body?.session_date) ? req.body.session_date : getTodayIsoDate();
    const method: 'qr' | 'manual' = req.body?.method === 'manual' ? 'manual' : 'qr';

    if (!groupId) {
      res.status(400).json({error: 'يرجى اختيار المجموعة الدراسية قبل تسجيل الحضور.'});
      return;
    }

    const group = db
      .prepare(
        `SELECT g.*, t.full_name as teacher_name
         FROM groups g JOIN teachers t ON t.id = g.teacher_id
         WHERE g.id = ?`
      )
      .get(groupId) as {id: number; name: string; teacher_id: number; teacher_name: string} | undefined;

    if (!group) {
      res.status(404).json({error: 'المجموعة المختارة غير موجودة.'});
      return;
    }
    if (req.authUser!.role === 'teacher' && req.authUser!.teacher_id !== group.teacher_id) {
      res.status(403).json({error: 'لا يمكنك تسجيل حضور لمجموعة معلم آخر.'});
      return;
    }

    let student: Record<string, unknown> | undefined;
    if (qrToken) {
      student = db
        .prepare('SELECT * FROM students WHERE qr_token = ? OR UPPER(student_code) = ?')
        .get(qrToken, qrToken.toUpperCase()) as Record<string, unknown> | undefined;
    } else if (studentCode) {
      student = db.prepare('SELECT * FROM students WHERE UPPER(student_code) = ?').get(studentCode) as
        | Record<string, unknown>
        | undefined;
    } else if (studentIdParam) {
      student = db.prepare('SELECT * FROM students WHERE id = ?').get(studentIdParam) as
        | Record<string, unknown>
        | undefined;
    }

    if (!student) {
      res.status(404).json({error: 'رمز الـ QR غير مطابق لأي طالب مسجل في قاعدة البيانات.'});
      return;
    }

    const sId = Number(student.id);
    if (student.status !== 'approved') {
      res.status(403).json({
        error:
          student.status === 'pending'
            ? `الطالب ${student.full_name} (${student.student_code}) ما زال بانتظار موافقة الإدارة.`
            : `حساب الطالب ${student.full_name} (${student.student_code}) غير مفعل (${student.status}).`,
      });
      return;
    }

    const enrollment = db
      .prepare(`SELECT id FROM student_groups WHERE student_id = ? AND group_id = ? AND status = 'active'`)
      .get(sId, groupId);

    if (!enrollment) {
      res.status(400).json({
        error: `الطالب ${student.full_name} (${student.student_code}) غير مسجل في مجموعة "${group.name}".`,
      });
      return;
    }

    const currentMonth = sessionDate.slice(0, 7);
    const feeRow = db
      .prepare(
        `SELECT status, final_amount, paid_amount, remaining_amount
         FROM monthly_fees
         WHERE student_id = ? AND group_id = ? AND billing_month = ?`
      )
      .get(sId, groupId, currentMonth) as
      | {status: string; final_amount: number; paid_amount: number; remaining_amount: number}
      | undefined;

    const totalOutstanding = (
      db
        .prepare(
          `SELECT COALESCE(SUM(remaining_amount), 0) as total
           FROM monthly_fees WHERE student_id = ? AND status IN ('unpaid', 'partial')`
        )
        .get(sId) as {total: number}
    ).total;

    // Duplicate attendance prevention for same student, group, and session date
    const existingAtt = db
      .prepare('SELECT id, scanned_at FROM attendance WHERE student_id = ? AND group_id = ? AND session_date = ?')
      .get(sId, groupId, sessionDate) as {id: number; scanned_at: string} | undefined;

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
      total_outstanding: totalOutstanding,
    };

    if (existingAtt) {
      res.status(409).json({
        error: `تم تسجيل حضور الطالب ${student.full_name} بالفعل في هذه المجموعة بتاريخ ${sessionDate}.`,
        duplicate: true,
        scanned_at: existingAtt.scanned_at,
        student: studentPayload,
      });
      return;
    }

    const scannedAt = new Date().toISOString();
    const info = db
      .prepare(
        `INSERT INTO attendance (student_id, group_id, session_date, scanned_at, method, recorded_by)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(sId, groupId, sessionDate, scannedAt, method, req.authUser!.id);

    writeAuditLog({
      userId: req.authUser!.id,
      action: 'RECORD_ATTENDANCE',
      entityType: 'attendance',
      entityId: Number(info.lastInsertRowid),
      details: {studentId: sId, groupId, sessionDate, method},
      ipAddress: getClientIp(req),
    });

    res.status(201).json({
      success: true,
      message: `تم تسجيل حضور ${student.full_name} بنجاح.`,
      attendance_id: Number(info.lastInsertRowid),
      session_date: sessionDate,
      scanned_at: scannedAt,
      student: studentPayload,
    });
  });

  router.get('/attendance', requireAuth, requireRoles('admin', 'teacher', 'attendance_operator'), (req, res) => {
    const user = req.authUser!;
    const date = isValidIsoDate(req.query.date) ? req.query.date : '';
    const groupId = req.query.group_id ? Number(req.query.group_id) : null;
    const search = cleanText(req.query.search, 100);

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
    const records = db
      .prepare(
        `SELECT a.id, a.session_date, a.scanned_at, a.method, a.notes,
                s.id as student_id, s.student_code, s.full_name as student_name,
                g.id as group_id, g.name as group_name,
                t.full_name as teacher_name,
                u.full_name as recorded_by_name
         FROM attendance a
         JOIN students s ON s.id = a.student_id
         JOIN groups g ON g.id = a.group_id
         JOIN teachers t ON t.id = g.teacher_id
         LEFT JOIN users u ON u.id = a.recorded_by
         ${whereSql}
         ORDER BY a.session_date DESC, a.scanned_at DESC
         LIMIT 300`
      )
      .all(...params);

    res.json({records});
  });

  // =========================================================================
  // 9. MONTHLY SUBSCRIPTIONS (monthly_fees)
  // =========================================================================
  router.get('/subscriptions/lookup', requireAuth, requireRoles('admin', 'accountant'), (req, res) => {
    const qrToken = cleanText(req.query.qr_token, 120);
    const studentCode = cleanText(req.query.student_code, 60).toUpperCase();
    const studentIdParam = req.query.student_id ? Number(req.query.student_id) : null;
    const ensureCurrentMonth = req.query.ensure_current_month === '1' || req.query.ensure_current_month === 'true';

    if (!qrToken && !studentCode && !studentIdParam) {
      res.status(400).json({error: 'يرجى مسح رمز الـ QR أو إدخال كود الطالب.'});
      return;
    }

    let studentRow:
      | {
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
        }
      | undefined;

    if (studentIdParam && Number.isFinite(studentIdParam)) {
      studentRow = db
        .prepare(
          `SELECT id, student_code, full_name, phone, parent_phone, stage, grade, school_name, address,
                  photo_data, status, custom_monthly_fee, notes, created_at, approved_at
           FROM students WHERE id = ?`
        )
        .get(studentIdParam) as typeof studentRow;
    } else if (qrToken) {
      studentRow = db
        .prepare(
          `SELECT id, student_code, full_name, phone, parent_phone, stage, grade, school_name, address,
                  photo_data, status, custom_monthly_fee, notes, created_at, approved_at
           FROM students WHERE qr_token = ? OR UPPER(student_code) = ?`
        )
        .get(qrToken, qrToken.toUpperCase()) as typeof studentRow;
    } else if (studentCode) {
      studentRow = db
        .prepare(
          `SELECT id, student_code, full_name, phone, parent_phone, stage, grade, school_name, address,
                  photo_data, status, custom_monthly_fee, notes, created_at, approved_at
           FROM students WHERE UPPER(student_code) = ?`
        )
        .get(studentCode) as typeof studentRow;
    }

    if (!studentRow) {
      res.status(404).json({error: 'لم يتم العثور على طالب مطابق لرمز الـ QR أو الكود المدخل.'});
      return;
    }

    if (studentRow.status === 'archived' || studentRow.status === 'rejected') {
      res.status(400).json({error: 'حساب هذا الطالب غير نشط (مؤرشف أو مرفوض) ولا يمكن تحصيل اشتراكات له.'});
      return;
    }

    const currentMonth = getCurrentBillingMonth();
    const groups = db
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
      .all(studentRow.id) as Array<{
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
    }>;

    // Optionally ensure current month invoice exists for approved student's active groups
    if (ensureCurrentMonth && studentRow.status === 'approved' && groups.length > 0) {
      const defaultFee = parsePositiveNumber(getSetting('default_monthly_fee', '300'), 300);
      db.transaction(() => {
        for (const g of groups) {
          if (g.group_status !== 'active') continue;
          const exists = db
            .prepare('SELECT id FROM monthly_fees WHERE student_id = ? AND group_id = ? AND billing_month = ?')
            .get(studentRow!.id, g.group_id, currentMonth);
          if (!exists) {
            const baseAmount = g.custom_monthly_fee ?? studentRow!.custom_monthly_fee ?? g.monthly_fee ?? defaultFee;
            const calc = recalculateMonthlyFeeStatus(baseAmount, 0, 0, 0);
            db.prepare(
              `INSERT OR IGNORE INTO monthly_fees (
                student_id, group_id, billing_month, base_amount, discount_amount,
                final_amount, paid_amount, remaining_amount, is_exempt, status
              ) VALUES (?, ?, ?, ?, 0, ?, 0, ?, 0, ?)`
            ).run(studentRow!.id, g.group_id, currentMonth, baseAmount, calc.final_amount, calc.remaining_amount, calc.status);
          }
        }
      })();
    }

    const subscriptions = db
      .prepare(
        `SELECT mf.*,
                s.student_code, s.full_name as student_name, s.phone as student_phone,
                g.name as group_name, g.teacher_id,
                t.full_name as teacher_name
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
      .all(studentRow.id);

    const payments = db
      .prepare(
        `SELECT p.*,
                s.student_code, s.full_name as student_name,
                g.name as group_name,
                t.full_name as teacher_name,
                u.full_name as recorded_by_name,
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
         ORDER BY p.created_at DESC
         LIMIT 30`
      )
      .all(studentRow.id);

    const totals = db
      .prepare(
        `SELECT
          COALESCE((SELECT SUM(final_amount) FROM monthly_fees WHERE student_id = ? AND is_exempt = 0), 0) as total_billed,
          COALESCE((SELECT SUM(amount) FROM payments WHERE student_id = ? AND is_reversed = 0), 0) as total_paid,
          COALESCE((SELECT SUM(remaining_amount) FROM monthly_fees WHERE student_id = ? AND status IN ('unpaid', 'partial')), 0) as outstanding_balance`
      )
      .get(studentRow.id, studentRow.id, studentRow.id) as {
      total_billed: number;
      total_paid: number;
      outstanding_balance: number;
    };

    res.json({
      student: studentRow,
      groups,
      subscriptions,
      payments,
      totals,
      currentMonth,
    });
  });

  router.get('/subscriptions', requireAuth, requireRoles('admin', 'accountant', 'teacher'), (req, res) => {
    const user = req.authUser!;
    const billingMonth = isValidBillingMonth(req.query.billing_month) ? req.query.billing_month : '';
    const groupId = req.query.group_id ? Number(req.query.group_id) : null;
    const status = typeof req.query.status === 'string' ? req.query.status : 'all';
    const search = cleanText(req.query.search, 100);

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
    const subscriptions = db
      .prepare(
        `SELECT mf.*,
                s.student_code, s.full_name as student_name, s.phone as student_phone,
                g.name as group_name, g.teacher_id,
                t.full_name as teacher_name
         FROM monthly_fees mf
         JOIN students s ON s.id = mf.student_id
         JOIN groups g ON g.id = mf.group_id
         JOIN teachers t ON t.id = g.teacher_id
         ${whereSql}
         ORDER BY mf.billing_month DESC, s.full_name ASC`
      )
      .all(...params);

    const months = db
      .prepare('SELECT DISTINCT billing_month FROM monthly_fees ORDER BY billing_month DESC')
      .all() as Array<{billing_month: string}>;

    res.json({subscriptions, months: months.map((m) => m.billing_month)});
  });

  router.post('/subscriptions/generate', requireAuth, requireRoles('admin', 'accountant'), (req, res) => {
    const billingMonth = isValidBillingMonth(req.body?.billing_month)
      ? req.body.billing_month
      : getCurrentBillingMonth();
    const groupId = req.body?.group_id ? Number(req.body.group_id) : null;
    const defaultFee = parsePositiveNumber(getSetting('default_monthly_fee', '300'), 300);

    const enrollments = db
      .prepare(
        `SELECT sg.student_id, sg.group_id, sg.custom_monthly_fee as sg_fee,
                s.custom_monthly_fee as student_fee, g.monthly_fee as group_fee
         FROM student_groups sg
         JOIN students s ON s.id = sg.student_id
         JOIN groups g ON g.id = sg.group_id
         WHERE sg.status = 'active' AND s.status = 'approved' AND g.status = 'active'
           ${groupId ? 'AND sg.group_id = ?' : ''}`
      )
      .all(...(groupId ? [groupId] : [])) as Array<{
      student_id: number;
      group_id: number;
      sg_fee: number | null;
      student_fee: number | null;
      group_fee: number;
    }>;

    let createdCount = 0;
    let skippedCount = 0;

    db.transaction(() => {
      for (const e of enrollments) {
        const exists = db
          .prepare('SELECT id FROM monthly_fees WHERE student_id = ? AND group_id = ? AND billing_month = ?')
          .get(e.student_id, e.group_id, billingMonth);
        if (exists) {
          skippedCount++;
          continue;
        }
        const baseAmount = e.sg_fee ?? e.student_fee ?? e.group_fee ?? defaultFee;
        const calc = recalculateMonthlyFeeStatus(baseAmount, 0, 0, 0);
        db.prepare(
          `INSERT INTO monthly_fees (
            student_id, group_id, billing_month, base_amount, discount_amount,
            final_amount, paid_amount, remaining_amount, is_exempt, status
          ) VALUES (?, ?, ?, ?, 0, ?, 0, ?, 0, ?)`
        ).run(
          e.student_id,
          e.group_id,
          billingMonth,
          baseAmount,
          calc.final_amount,
          calc.remaining_amount,
          calc.status
        );
        createdCount++;
      }

      writeAuditLog({
        userId: req.authUser!.id,
        action: 'GENERATE_MONTHLY_FEES',
        entityType: 'monthly_fees',
        details: {billingMonth, groupId, createdCount, skippedCount},
        ipAddress: getClientIp(req),
      });
    })();

    res.json({
      createdCount,
      skippedCount,
      billingMonth,
      message: `تم إنشاء ${createdCount} اشتراك جديد لشهر ${billingMonth} (وتخطي ${skippedCount} موجودة مسبقاً).`,
    });
  });

  router.put('/subscriptions/:id', requireAuth, requireRoles('admin', 'accountant'), (req, res) => {
    const feeId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM monthly_fees WHERE id = ?').get(feeId) as
      | {
          id: number;
          base_amount: number;
          discount_amount: number;
          paid_amount: number;
          is_exempt: number;
          notes: string;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({error: 'سجل الاشتراك غير موجود.'});
      return;
    }

    const baseAmount =
      req.body?.base_amount !== undefined ? parsePositiveNumber(req.body.base_amount) : existing.base_amount;
    const discountAmount =
      req.body?.discount_amount !== undefined
        ? parsePositiveNumber(req.body.discount_amount)
        : existing.discount_amount;
    const isExempt = req.body?.is_exempt !== undefined ? (req.body.is_exempt ? 1 : 0) : existing.is_exempt;
    const notes = req.body?.notes !== undefined ? cleanText(req.body.notes, 300) : existing.notes;

    const calc = recalculateMonthlyFeeStatus(baseAmount, discountAmount, existing.paid_amount, isExempt);

    db.prepare(
      `UPDATE monthly_fees
       SET base_amount = ?, discount_amount = ?, final_amount = ?, remaining_amount = ?,
           is_exempt = ?, status = ?, notes = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(baseAmount, discountAmount, calc.final_amount, calc.remaining_amount, isExempt, calc.status, notes, feeId);

    writeAuditLog({
      userId: req.authUser!.id,
      action: 'UPDATE_MONTHLY_FEE',
      entityType: 'monthly_fees',
      entityId: feeId,
      details: {baseAmount, discountAmount, isExempt, status: calc.status},
      ipAddress: getClientIp(req),
    });

    res.json({success: true, message: 'تم تحديث الاشتراك الشهري وإعادة حساب المتبقي بنجاح.'});
  });

  // =========================================================================
  // 10. PAYMENTS & AUTHORIZED REVERSALS (Transactional, Never Delete)
  // =========================================================================
  router.get('/payments', requireAuth, requireRoles('admin', 'accountant', 'teacher'), (req, res) => {
    const user = req.authUser!;
    const billingMonth = isValidBillingMonth(req.query.billing_month) ? req.query.billing_month : '';
    const date = isValidIsoDate(req.query.date) ? req.query.date : '';
    const groupId = req.query.group_id ? Number(req.query.group_id) : null;
    const teacherId = req.query.teacher_id ? Number(req.query.teacher_id) : null;
    const paymentMethod =
      typeof req.query.payment_method === 'string' && ['cash', 'bank_transfer', 'other'].includes(req.query.payment_method)
        ? req.query.payment_method
        : '';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all';
    const search = cleanText(req.query.search, 100);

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
    const payments = db
      .prepare(
        `SELECT p.*,
                s.student_code, s.full_name as student_name, s.phone as student_phone,
                g.name as group_name,
                t.full_name as teacher_name,
                u.full_name as recorded_by_name,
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
         ORDER BY p.created_at DESC
         LIMIT 300`
      )
      .all(...params);

    res.json({payments});
  });

  router.post('/payments', requireAuth, requireRoles('admin', 'accountant'), (req, res) => {
    const studentId = Number(req.body?.student_id);
    const groupId = Number(req.body?.group_id);
    const monthlyFeeIdParam = req.body?.monthly_fee_id ? Number(req.body.monthly_fee_id) : null;
    const billingMonth = isValidBillingMonth(req.body?.billing_month)
      ? req.body.billing_month
      : getCurrentBillingMonth();
    const rawAmount = Number(req.body?.amount);
    const amount = Number.isFinite(rawAmount) ? Math.round(rawAmount * 100) / 100 : 0;
    const paymentMethod = ['cash', 'bank_transfer', 'other'].includes(req.body?.payment_method)
      ? req.body.payment_method
      : 'cash';
    const paymentDate = isValidIsoDate(req.body?.payment_date) ? req.body.payment_date : getTodayIsoDate();
    const notes = cleanText(req.body?.notes, 300);
    const rawIdemKey = cleanText(req.body?.idempotency_key || req.header('Idempotency-Key') || '', 80);
    const idempotencyKey = /^[a-zA-Z0-9_-]{8,80}$/.test(rawIdemKey) ? rawIdemKey : '';

    if (!studentId || !groupId) {
      res.status(400).json({error: 'يرجى اختيار الطالب والمجموعة.'});
      return;
    }
    if (amount <= 0) {
      res.status(400).json({error: 'يجب أن يكون المبلغ المدفوع أكبر من صفر.'});
      return;
    }

    // Idempotency guard: prevent duplicate execution on double-click or retry
    if (idempotencyKey) {
      const existingAudit = db
        .prepare(
          `SELECT entity_id FROM audit_logs
           WHERE action = 'RECORD_PAYMENT' AND details_json LIKE ?
           ORDER BY id DESC LIMIT 1`
        )
        .get(`%"idempotency_key":"${idempotencyKey}"%`) as {entity_id: string} | undefined;

      if (existingAudit?.entity_id) {
        const existingPayment = db
          .prepare(
            `SELECT p.*,
                    s.student_code, s.full_name as student_name,
                    g.name as group_name, t.full_name as teacher_name,
                    u.full_name as recorded_by_name,
                    mf.final_amount as fee_final_amount, mf.paid_amount as fee_paid_amount, mf.remaining_amount as fee_remaining_amount
             FROM payments p
             JOIN students s ON s.id = p.student_id
             JOIN groups g ON g.id = p.group_id
             JOIN teachers t ON t.id = p.teacher_id
             LEFT JOIN users u ON u.id = p.recorded_by
             LEFT JOIN monthly_fees mf ON mf.id = p.monthly_fee_id
             WHERE p.id = ?`
          )
          .get(Number(existingAudit.entity_id));
        res.status(409).json({
          error: 'تم تنفيذ هذه الدفعة مسبقاً، تم منع التكرار تلقائياً.',
          duplicate: true,
          payment: existingPayment || null,
        });
        return;
      }
    }

    const student = db
      .prepare('SELECT id, student_code, full_name, status, custom_monthly_fee FROM students WHERE id = ?')
      .get(studentId) as
      | {id: number; student_code: string; full_name: string; status: string; custom_monthly_fee: number | null}
      | undefined;
    const group = db
      .prepare(
        `SELECT g.id, g.name, g.teacher_id, g.monthly_fee, t.full_name as teacher_name
         FROM groups g JOIN teachers t ON t.id = g.teacher_id WHERE g.id = ?`
      )
      .get(groupId) as
      | {id: number; name: string; teacher_id: number; monthly_fee: number; teacher_name: string}
      | undefined;

    if (!student || !group) {
      res.status(404).json({error: 'الطالب أو المجموعة غير موجودة.'});
      return;
    }
    if (student.status === 'archived' || student.status === 'rejected') {
      res.status(400).json({error: 'لا يمكن تسجيل دفعة لطالب مؤرشف أو مرفوض.'});
      return;
    }

    const defaultFee = parsePositiveNumber(getSetting('default_monthly_fee', '300'), 300);

    try {
      const receipt = db.transaction(() => {
        // Find or auto-create monthly_fees record for this student + group + month
        let feeRow = (monthlyFeeIdParam
          ? db
              .prepare('SELECT * FROM monthly_fees WHERE id = ? AND student_id = ? AND group_id = ?')
              .get(monthlyFeeIdParam, studentId, groupId)
          : db
              .prepare('SELECT * FROM monthly_fees WHERE student_id = ? AND group_id = ? AND billing_month = ?')
              .get(studentId, groupId, billingMonth)) as
          | {
              id: number;
              billing_month: string;
              base_amount: number;
              discount_amount: number;
              final_amount: number;
              paid_amount: number;
              remaining_amount: number;
              is_exempt: number;
              status: string;
            }
          | undefined;

        if (monthlyFeeIdParam && !feeRow) {
          throw new Error('FEE_NOT_FOUND');
        }

        if (!feeRow) {
          const sgRow = db
            .prepare('SELECT custom_monthly_fee FROM student_groups WHERE student_id = ? AND group_id = ?')
            .get(studentId, groupId) as {custom_monthly_fee: number | null} | undefined;
          if (!sgRow) {
            throw new Error('NOT_ENROLLED');
          }
          const baseAmount = sgRow.custom_monthly_fee ?? student.custom_monthly_fee ?? group.monthly_fee ?? defaultFee;
          const initCalc = recalculateMonthlyFeeStatus(baseAmount, 0, 0, 0);
          const mfInfo = db
            .prepare(
              `INSERT INTO monthly_fees (
                student_id, group_id, billing_month, base_amount, discount_amount,
                final_amount, paid_amount, remaining_amount, is_exempt, status
              ) VALUES (?, ?, ?, ?, 0, ?, 0, ?, 0, ?)`
            )
            .run(studentId, groupId, billingMonth, baseAmount, initCalc.final_amount, initCalc.remaining_amount, initCalc.status);
          feeRow = db.prepare('SELECT * FROM monthly_fees WHERE id = ?').get(mfInfo.lastInsertRowid) as typeof feeRow;
        }

        const effectiveBillingMonth = feeRow!.billing_month || billingMonth;

        if (feeRow!.is_exempt === 1) {
          throw new Error('EXEMPT_FEE');
        }
        if (feeRow!.status === 'paid' || feeRow!.remaining_amount <= 0) {
          throw new Error('ALREADY_PAID');
        }
        if (amount > feeRow!.remaining_amount) {
          throw new Error(`EXCEEDS_REMAINING:${feeRow!.remaining_amount}`);
        }

        const newPaid = Math.round((feeRow!.paid_amount + amount) * 100) / 100;
        const calc = recalculateMonthlyFeeStatus(
          feeRow!.base_amount,
          feeRow!.discount_amount,
          newPaid,
          feeRow!.is_exempt
        );

        const updInfo = db
          .prepare(
            `UPDATE monthly_fees
             SET paid_amount = ?, remaining_amount = ?, status = ?, updated_at = datetime('now')
             WHERE id = ? AND is_exempt = 0 AND paid_amount = ? AND remaining_amount >= ?`
          )
          .run(newPaid, calc.remaining_amount, calc.status, feeRow!.id, feeRow!.paid_amount, amount);

        if (updInfo.changes !== 1) {
          throw new Error('CONCURRENT_MODIFICATION');
        }

        const txnNumber = generateNextCode('transaction');
        const payInfo = db
          .prepare(
            `INSERT INTO payments (
              transaction_number, monthly_fee_id, student_id, group_id, teacher_id,
              billing_month, amount, payment_method, payment_date, notes, recorded_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            txnNumber,
            feeRow!.id,
            studentId,
            groupId,
            group.teacher_id,
            effectiveBillingMonth,
            amount,
            paymentMethod,
            paymentDate,
            notes,
            req.authUser!.id
          );

        const paymentId = Number(payInfo.lastInsertRowid);
        writeAuditLog({
          userId: req.authUser!.id,
          action: 'RECORD_PAYMENT',
          entityType: 'payment',
          entityId: paymentId,
          details: {
            txnNumber,
            studentId,
            groupId,
            monthlyFeeId: feeRow!.id,
            billingMonth: effectiveBillingMonth,
            amount,
            paymentMethod,
            remaining: calc.remaining_amount,
            ...(idempotencyKey ? {idempotency_key: idempotencyKey} : {}),
          },
          ipAddress: getClientIp(req),
        });

        return {
          id: paymentId,
          transaction_number: txnNumber,
          monthly_fee_id: feeRow!.id,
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
          created_at: new Date().toISOString(),
          is_reversed: 0,
          notes,
          fee_final_amount: calc.final_amount,
          fee_paid_amount: newPaid,
          fee_remaining_amount: calc.remaining_amount,
          fee_status: calc.status,
          recorded_by_name: req.authUser!.full_name,
        };
      })();

      res.status(201).json({payment: receipt, message: `تم تسجيل الدفعة بنجاح برقم عملية ${receipt.transaction_number}.`});
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'FEE_NOT_FOUND') {
        res.status(404).json({error: 'الفاتورة المحددة غير مطابقة للطالب أو المجموعة.'});
        return;
      }
      if (msg === 'NOT_ENROLLED') {
        res.status(400).json({error: 'الطالب غير مسجل في هذه المجموعة الدراسية.'});
        return;
      }
      if (msg === 'EXEMPT_FEE') {
        res.status(400).json({error: 'هذا الاشتراك معفى من الرسوم ولا يتطلب دفعاً.'});
        return;
      }
      if (msg === 'ALREADY_PAID') {
        res.status(400).json({error: 'تم سداد اشتراك هذا الشهر بالكامل مسبقاً.'});
        return;
      }
      if (msg.startsWith('EXCEEDS_REMAINING:')) {
        const rem = msg.split(':')[1];
        res.status(400).json({error: `المبلغ المدخل أكبر من الرصيد المتبقي للشهر (${rem} ج.م).`});
        return;
      }
      if (msg === 'CONCURRENT_MODIFICATION') {
        res.status(409).json({error: 'تم تعديل رصيد الفاتورة في نفس اللحظة، يرجى التحديث وإعادة المحاولة.'});
        return;
      }
      res.status(500).json({error: 'حدث خطأ أثناء تسجيل الدفعة المالية.'});
    }
  });

  router.post('/payments/:id/reverse', requireAuth, requireRoles('admin', 'accountant'), (req, res) => {
    const paymentId = Number(req.params.id);
    const reason = cleanText(req.body?.reason, 300);

    if (reason.length < 4) {
      res.status(400).json({error: 'يرجى كتابة سبب واضح لإجراء قيد العكس المالي (4 أحرف على الأقل).'});
      return;
    }

    const payment = db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId) as
      | {
          id: number;
          transaction_number: string;
          monthly_fee_id: number | null;
          amount: number;
          is_reversed: number;
        }
      | undefined;

    if (!payment) {
      res.status(404).json({error: 'المعاملة المالية غير موجودة.'});
      return;
    }
    if (payment.is_reversed === 1) {
      res.status(400).json({error: 'تم عكس هذه المعاملة مسبقاً.'});
      return;
    }

    const reversalNumber = db.transaction(() => {
      const revNum = generateNextCode('reversal');
      db.prepare(
        `INSERT INTO payment_reversals (payment_id, reversal_number, reason, reversed_amount, authorized_by)
         VALUES (?, ?, ?, ?, ?)`
      ).run(payment.id, revNum, reason, payment.amount, req.authUser!.id);

      db.prepare('UPDATE payments SET is_reversed = 1 WHERE id = ?').run(payment.id);

      if (payment.monthly_fee_id) {
        const feeRow = db.prepare('SELECT * FROM monthly_fees WHERE id = ?').get(payment.monthly_fee_id) as
          | {
              id: number;
              base_amount: number;
              discount_amount: number;
              paid_amount: number;
              is_exempt: number;
            }
          | undefined;
        if (feeRow) {
          const newPaid = Math.max(0, Math.round((feeRow.paid_amount - payment.amount) * 100) / 100);
          const calc = recalculateMonthlyFeeStatus(
            feeRow.base_amount,
            feeRow.discount_amount,
            newPaid,
            feeRow.is_exempt
          );
          db.prepare(
            `UPDATE monthly_fees
             SET paid_amount = ?, remaining_amount = ?, status = ?, updated_at = datetime('now')
             WHERE id = ?`
          ).run(newPaid, calc.remaining_amount, calc.status, feeRow.id);
        }
      }

      writeAuditLog({
        userId: req.authUser!.id,
        action: 'REVERSE_PAYMENT',
        entityType: 'payment',
        entityId: payment.id,
        details: {transaction_number: payment.transaction_number, reversal_number: revNum, reason, amount: payment.amount},
        ipAddress: getClientIp(req),
      });

      return revNum;
    })();

    res.json({
      success: true,
      reversal_number: reversalNumber,
      message: `تم تنفيذ قيد العكس المالي بنجاح (${reversalNumber}) دون حذف السجل الأصلي.`,
    });
  });

  // =========================================================================
  // 11. FINANCIAL REPORTS
  // =========================================================================
  router.get('/reports/financial', requireAuth, requireRoles('admin', 'accountant', 'teacher'), (req, res) => {
    const user = req.authUser!;
    const billingMonth = isValidBillingMonth(req.query.billing_month)
      ? req.query.billing_month
      : getCurrentBillingMonth();
    const date = isValidIsoDate(req.query.date) ? req.query.date : getTodayIsoDate();
    const isTeacher = user.role === 'teacher' && user.teacher_id != null;
    const teacherFilterSql = isTeacher ? 'AND p.teacher_id = ?' : '';
    const teacherParams = isTeacher ? [user.teacher_id] : [];

    const dailyCollections = db
      .prepare(
        `SELECT p.payment_date, COUNT(*) as tx_count, COALESCE(SUM(p.amount), 0) as total_amount
         FROM payments p
         WHERE p.is_reversed = 0 AND substr(p.payment_date, 1, 7) = ? ${teacherFilterSql}
         GROUP BY p.payment_date
         ORDER BY p.payment_date DESC`
      )
      .all(billingMonth, ...teacherParams);

    const todayTotal = (
      db
        .prepare(
          `SELECT COALESCE(SUM(p.amount), 0) as total FROM payments p
           WHERE p.is_reversed = 0 AND p.payment_date = ? ${teacherFilterSql}`
        )
        .get(date, ...teacherParams) as {total: number}
    ).total;

    const monthlyCollections = db
      .prepare(
        `SELECT p.billing_month, COUNT(*) as tx_count, COALESCE(SUM(p.amount), 0) as total_amount
         FROM payments p
         WHERE p.is_reversed = 0 ${teacherFilterSql}
         GROUP BY p.billing_month
         ORDER BY p.billing_month DESC
         LIMIT 12`
      )
      .all(...teacherParams);

    const teacherRevenue = db
      .prepare(
        `SELECT t.id, t.teacher_code, t.full_name as teacher_name, t.subject,
                COUNT(p.id) as tx_count,
                COALESCE(SUM(p.amount), 0) as collected_amount,
                (SELECT COALESCE(SUM(mf.remaining_amount), 0)
                 FROM monthly_fees mf JOIN groups g2 ON g2.id = mf.group_id
                 WHERE g2.teacher_id = t.id AND mf.billing_month = ? AND mf.status IN ('unpaid', 'partial')) as outstanding_amount
         FROM teachers t
         LEFT JOIN payments p ON p.teacher_id = t.id AND p.billing_month = ? AND p.is_reversed = 0
         WHERE t.status = 'active' ${isTeacher ? 'AND t.id = ?' : ''}
         GROUP BY t.id
         ORDER BY collected_amount DESC`
      )
      .all(billingMonth, billingMonth, ...teacherParams);

    const groupRevenue = db
      .prepare(
        `SELECT g.id, g.name as group_name, t.full_name as teacher_name, g.monthly_fee,
                (SELECT COUNT(*) FROM student_groups sg WHERE sg.group_id = g.id AND sg.status = 'active') as student_count,
                COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.group_id = g.id AND p.billing_month = ? AND p.is_reversed = 0), 0) as collected_amount,
                COALESCE((SELECT SUM(mf.final_amount) FROM monthly_fees mf WHERE mf.group_id = g.id AND mf.billing_month = ?), 0) as billed_amount,
                COALESCE((SELECT SUM(mf.remaining_amount) FROM monthly_fees mf WHERE mf.group_id = g.id AND mf.billing_month = ? AND mf.status IN ('unpaid', 'partial')), 0) as outstanding_amount
         FROM groups g
         JOIN teachers t ON t.id = g.teacher_id
         WHERE g.status != 'archived' ${isTeacher ? 'AND g.teacher_id = ?' : ''}
         ORDER BY collected_amount DESC`
      )
      .all(billingMonth, billingMonth, billingMonth, ...teacherParams);

    const outstandingBalances = db
      .prepare(
        `SELECT mf.id, mf.billing_month, mf.final_amount, mf.paid_amount, mf.remaining_amount, mf.status,
                s.id as student_id, s.student_code, s.full_name as student_name, s.phone, s.parent_phone,
                g.name as group_name, t.full_name as teacher_name
         FROM monthly_fees mf
         JOIN students s ON s.id = mf.student_id
         JOIN groups g ON g.id = mf.group_id
         JOIN teachers t ON t.id = g.teacher_id
         WHERE mf.remaining_amount > 0 AND mf.status IN ('unpaid', 'partial')
           ${isTeacher ? 'AND g.teacher_id = ?' : ''}
         ORDER BY mf.remaining_amount DESC, mf.billing_month DESC`
      )
      .all(...teacherParams);

    const subscriptionSummary = db
      .prepare(
        `SELECT mf.status, COUNT(*) as count,
                COUNT(DISTINCT mf.student_id) as student_count,
                COALESCE(SUM(mf.final_amount), 0) as total_billed,
                COALESCE(SUM(mf.paid_amount), 0) as total_paid,
                COALESCE(SUM(mf.remaining_amount), 0) as total_remaining
         FROM monthly_fees mf
         JOIN groups g ON g.id = mf.group_id
         WHERE mf.billing_month = ? ${isTeacher ? 'AND g.teacher_id = ?' : ''}
         GROUP BY mf.status`
      )
      .all(billingMonth, ...teacherParams) as Array<{
      status: string;
      count: number;
      student_count: number;
      total_billed: number;
      total_paid: number;
      total_remaining: number;
    }>;

    const monthlyTotal = (
      db
        .prepare(
          `SELECT COALESCE(SUM(p.amount), 0) as total FROM payments p
           WHERE p.is_reversed = 0 AND p.billing_month = ? ${teacherFilterSql}`
        )
        .get(billingMonth, ...teacherParams) as {total: number}
    ).total;

    const totalOutstanding = (
      db
        .prepare(
          `SELECT COALESCE(SUM(mf.remaining_amount), 0) as total
           FROM monthly_fees mf
           JOIN groups g ON g.id = mf.group_id
           WHERE mf.billing_month = ? AND mf.status IN ('unpaid', 'partial') ${isTeacher ? 'AND g.teacher_id = ?' : ''}`
        )
        .get(billingMonth, ...teacherParams) as {total: number}
    ).total;

    const allTimeOutstanding = (
      db
        .prepare(
          `SELECT COALESCE(SUM(mf.remaining_amount), 0) as total
           FROM monthly_fees mf
           JOIN groups g ON g.id = mf.group_id
           WHERE mf.status IN ('unpaid', 'partial') ${isTeacher ? 'AND g.teacher_id = ?' : ''}`
        )
        .get(...teacherParams) as {total: number}
    ).total;

    const studentPaymentCounts = {
      paid: subscriptionSummary.find((s) => s.status === 'paid')?.student_count || 0,
      partial: subscriptionSummary.find((s) => s.status === 'partial')?.student_count || 0,
      unpaid: subscriptionSummary.find((s) => s.status === 'unpaid')?.student_count || 0,
      exempt: subscriptionSummary.find((s) => s.status === 'exempt')?.student_count || 0,
    };

    res.json({
      billingMonth,
      date,
      todayTotal,
      monthlyTotal,
      totalOutstanding,
      allTimeOutstanding,
      studentPaymentCounts,
      dailyCollections,
      monthlyCollections,
      teacherRevenue,
      groupRevenue,
      outstandingBalances,
      subscriptionSummary,
    });
  });

  router.get('/reports/student-statement/:studentId', requireAuth, requireRoles('admin', 'accountant', 'teacher'), (req, res) => {
    const user = req.authUser!;
    const studentId = Number(req.params.studentId);
    if (user.role === 'teacher' && user.teacher_id != null) {
      const ownsStudent = db
        .prepare(
          `SELECT 1 FROM student_groups sg
           JOIN groups g ON g.id = sg.group_id
           WHERE sg.student_id = ? AND g.teacher_id = ? LIMIT 1`
        )
        .get(studentId, user.teacher_id);
      if (!ownsStudent) {
        res.status(403).json({error: 'غير مصرح لك بالاطلاع على كشف حساب هذا الطالب.'});
        return;
      }
    }
    const detail = getStudentFullDetails(studentId);
    if (!detail) {
      res.status(404).json({error: 'الطالب غير موجود.'});
      return;
    }
    res.json(detail);
  });

  // =========================================================================
  // 12. USERS, AUDIT LOGS & SETTINGS
  // =========================================================================
  router.get('/users', requireAuth, requireRoles('admin'), (_req, res) => {
    const users = db
      .prepare(
        `SELECT u.id, u.username, u.full_name, u.phone, u.role, u.teacher_id, u.student_id, u.status, u.created_at,
                t.full_name as teacher_name
         FROM users u
         LEFT JOIN teachers t ON t.id = u.teacher_id
         WHERE u.role != 'student'
         ORDER BY u.id ASC`
      )
      .all();
    res.json({users});
  });

  router.post('/users', requireAuth, requireRoles('admin'), (req, res) => {
    const username = cleanText(req.body?.username, 80).toLowerCase();
    const fullName = cleanText(req.body?.full_name, 120);
    const phone = normalizePhone(req.body?.phone || '');
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const role = req.body?.role;
    const teacherId = req.body?.teacher_id ? Number(req.body.teacher_id) : null;

    if (!['admin', 'teacher', 'accountant', 'attendance_operator'].includes(role)) {
      res.status(400).json({error: 'دور المستخدم غير صالح.'});
      return;
    }
    if (!/^[a-z0-9._@-]{3,80}$/.test(username)) {
      res.status(400).json({error: 'اسم المستخدم يجب أن يحتوي على أحرف إنجليزية أو أرقام (3 أحرف على الأقل).'});
      return;
    }
    if (fullName.length < 3 || password.length < 6) {
      res.status(400).json({error: 'يرجى إدخال الاسم الكامل وكلمة مرور لا تقل عن 6 أحرف.'});
      return;
    }
    const dup = db.prepare('SELECT id FROM users WHERE LOWER(username) = ?').get(username);
    if (dup) {
      res.status(409).json({error: 'اسم المستخدم مستخدم بالفعل.'});
      return;
    }

    const info = db
      .prepare(
        `INSERT INTO users (username, full_name, phone, password_hash, role, teacher_id, status)
         VALUES (?, ?, ?, ?, ?, ?, 'active')`
      )
      .run(username, fullName, phone, hashPassword(password), role, role === 'teacher' ? teacherId : null);

    writeAuditLog({
      userId: req.authUser!.id,
      action: 'CREATE_STAFF_USER',
      entityType: 'user',
      entityId: Number(info.lastInsertRowid),
      details: {username, role, teacherId},
      ipAddress: getClientIp(req),
    });

    res.status(201).json({id: Number(info.lastInsertRowid), message: 'تم إنشاء حساب المستخدم بنجاح.'});
  });

  router.put('/users/:id', requireAuth, requireRoles('admin'), (req, res) => {
    const userId = Number(req.params.id);
    const targetUser = db
      .prepare(`SELECT id, username, full_name, role, status FROM users WHERE id = ? AND role != 'student' LIMIT 1`)
      .get(userId) as {id: number; username: string; full_name: string; role: string; status: string} | undefined;
    if (!targetUser) {
      res.status(404).json({error: 'المستخدم غير موجود.'});
      return;
    }

    const status =
      req.body?.status === 'inactive'
        ? 'inactive'
        : req.body?.status === 'active'
          ? 'active'
          : targetUser.status;
    const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password.trim() : '';

    if (userId === req.authUser!.id && status === 'inactive') {
      res.status(400).json({error: 'لا يمكنك تعطيل حساب المدير الحالي.'});
      return;
    }
    if (newPassword.length > 0 && newPassword.length < 6) {
      res.status(400).json({error: 'كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.'});
      return;
    }

    const passwordResetDone = newPassword.length >= 6;
    db.transaction(() => {
      db.prepare(`UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(status, userId);
      if (passwordResetDone) {
        db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).run(
          hashPassword(newPassword),
          userId
        );
        db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
      } else if (status === 'inactive') {
        db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
      }

      writeAuditLog({
        userId: req.authUser!.id,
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
        ipAddress: getClientIp(req),
      });
    })();

    res.json({
      success: true,
      selfReset: passwordResetDone && userId === req.authUser!.id,
      message: passwordResetDone
        ? `تم إعادة تعيين كلمة مرور ${targetUser.full_name} بنجاح وإنهاء جميع جلساته السابقة.`
        : 'تم تحديث حالة المستخدم.',
    });
  });

  router.post('/users/:id/reset-password', requireAuth, requireRoles('admin'), (req, res) => {
    const userId = Number(req.params.id);
    const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password.trim() : '';
    if (newPassword.length < 6) {
      res.status(400).json({error: 'كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.'});
      return;
    }

    const targetUser = db
      .prepare(`SELECT id, username, full_name, role, status FROM users WHERE id = ? AND role != 'student' LIMIT 1`)
      .get(userId) as {id: number; username: string; full_name: string; role: string; status: string} | undefined;
    if (!targetUser) {
      res.status(404).json({error: 'المستخدم غير موجود.'});
      return;
    }

    db.transaction(() => {
      db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).run(
        hashPassword(newPassword),
        userId
      );
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
      writeAuditLog({
        userId: req.authUser!.id,
        action: 'ADMIN_RESET_USER_PASSWORD',
        entityType: 'user',
        entityId: userId,
        details: {
          targetUsername: targetUser.username,
          targetRole: targetUser.role,
          sessionsInvalidated: true,
        },
        ipAddress: getClientIp(req),
      });
    })();

    res.json({
      success: true,
      selfReset: userId === req.authUser!.id,
      message: `تم إعادة تعيين كلمة مرور ${targetUser.full_name} بنجاح وإنهاء جميع جلساته السابقة.`,
    });
  });

  router.get('/audit-logs', requireAuth, requireRoles('admin'), (_req, res) => {
    const logs = db
      .prepare(
        `SELECT a.*, u.full_name as user_name, u.username, u.role
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.user_id
         ORDER BY a.created_at DESC
         LIMIT 150`
      )
      .all();
    res.json({logs});
  });

  router.get('/settings', requireAuth, requireRoles('admin', 'accountant'), (_req, res) => {
    const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{key: string; value: string}>;
    const settings: Record<string, string> = {};
    rows.forEach((r) => {
      settings[r.key] = r.value;
    });
    res.json({settings});
  });

  router.put('/settings', requireAuth, requireRoles('admin'), (req, res) => {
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
    const body = req.body?.settings || req.body || {};
    db.transaction(() => {
      for (const k of allowedKeys) {
        if (body[k] !== undefined) {
          setSetting(k, cleanText(String(body[k]), 300));
        }
      }
      writeAuditLog({
        userId: req.authUser!.id,
        action: 'UPDATE_SETTINGS',
        entityType: 'settings',
        details: {keys: Object.keys(body).filter((k) => allowedKeys.includes(k))},
        ipAddress: getClientIp(req),
      });
    })();
    res.json({success: true, message: 'تم حفظ إعدادات النظام بنجاح.'});
  });

  router.get('/settings/backup', requireAuth, requireRoles('admin'), (req, res) => {
    const snapshot = {
      exported_at: new Date().toISOString(),
      tables: {
        settings: db.prepare('SELECT * FROM settings').all(),
        teachers: db.prepare('SELECT * FROM teachers').all(),
        groups: db.prepare('SELECT * FROM groups').all(),
        students: db.prepare('SELECT * FROM students').all(),
        student_groups: db.prepare('SELECT * FROM student_groups').all(),
        student_registration_requests: db.prepare('SELECT * FROM student_registration_requests').all(),
        attendance: db.prepare('SELECT * FROM attendance').all(),
        monthly_fees: db.prepare('SELECT * FROM monthly_fees').all(),
        payments: db.prepare('SELECT * FROM payments').all(),
        payment_reversals: db.prepare('SELECT * FROM payment_reversals').all(),
      },
    };
    writeAuditLog({
      userId: req.authUser!.id,
      action: 'EXPORT_BACKUP',
      entityType: 'system',
      ipAddress: getClientIp(req),
    });
    res.json(snapshot);
  });

  return router;
}

function getStudentFullDetails(studentId: number) {
  const student = db
    .prepare(
      `SELECT id, student_code, qr_token, full_name, phone, parent_phone,
              stage, grade, school_name, address, photo_data, status,
              custom_monthly_fee, notes, created_at, approved_at
       FROM students WHERE id = ?`
    )
    .get(studentId) as Record<string, unknown> | undefined;

  if (!student) return null;

  const groups = db
    .prepare(
      `SELECT sg.id as enrollment_id, sg.group_id, sg.custom_monthly_fee, sg.enrolled_at,
              g.name as group_name, g.days_of_week, g.start_time, g.end_time, g.monthly_fee,
              t.id as teacher_id, t.full_name as teacher_name, t.subject
       FROM student_groups sg
       JOIN groups g ON g.id = sg.group_id
       JOIN teachers t ON t.id = g.teacher_id
       WHERE sg.student_id = ? AND sg.status = 'active'`
    )
    .all(studentId);

  const attendance = db
    .prepare(
      `SELECT a.id, a.session_date, a.scanned_at, a.method, g.name as group_name, t.full_name as teacher_name
       FROM attendance a
       JOIN groups g ON g.id = a.group_id
       JOIN teachers t ON t.id = g.teacher_id
       WHERE a.student_id = ?
       ORDER BY a.session_date DESC, a.scanned_at DESC
       LIMIT 100`
    )
    .all(studentId);

  const subscriptions = db
    .prepare(
      `SELECT mf.*, g.name as group_name, t.full_name as teacher_name
       FROM monthly_fees mf
       JOIN groups g ON g.id = mf.group_id
       JOIN teachers t ON t.id = g.teacher_id
       WHERE mf.student_id = ?
       ORDER BY mf.billing_month DESC`
    )
    .all(studentId);

  const payments = db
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
    .all(studentId);

  const totals = db
    .prepare(
      `SELECT
        COALESCE((SELECT SUM(amount) FROM payments WHERE student_id = ? AND is_reversed = 0), 0) as total_paid,
        COALESCE((SELECT SUM(remaining_amount) FROM monthly_fees WHERE student_id = ? AND status IN ('unpaid', 'partial')), 0) as outstanding_balance`
    )
    .get(studentId, studentId) as {total_paid: number; outstanding_balance: number};

  return {
    student,
    groups,
    attendance,
    subscriptions,
    payments,
    totals,
  };
}
