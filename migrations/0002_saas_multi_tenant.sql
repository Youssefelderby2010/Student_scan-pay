-- Scan & Pay — SaaS Multi-Tenant Migration (Cloudflare D1 / SQLite Compatible)
-- IMPORTANT: Strictly additive & non-destructive migration.
-- Preserves 100% of existing rows, IDs, relationships, and credentials by assigning them to Default Tenant (id = 1).
-- DO NOT DROP OR RECREATE EXISTING TABLES.

-- 1. Core SaaS Tenants Table
CREATE TABLE IF NOT EXISTS tenants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  phone TEXT DEFAULT '',
  email TEXT DEFAULT '',
  address TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Seed Default Tenant (id = 1) using existing center settings when present
INSERT OR IGNORE INTO tenants (id, name, slug, phone, email, address, status)
VALUES (
  1,
  COALESCE((SELECT value FROM settings WHERE key = 'center_name' AND value != ''), 'Scan & Pay'),
  'default',
  COALESCE((SELECT value FROM settings WHERE key = 'center_phone'), ''),
  '',
  COALESCE((SELECT value FROM settings WHERE key = 'center_address'), ''),
  'active'
);

-- 2. Platform-Level Settings (SaaS pricing, trial period, warning threshold)
CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO platform_settings (key, value) VALUES
  ('default_monthly_price', '300'),
  ('trial_days', '7'),
  ('expiry_warning_days', '3'),
  ('currency', 'EGP'),
  ('renewal_instructions', 'قم بتحويل قيمة الاشتراك عبر فودافون كاش أو إنستاباي ثم أرسل طلب التجديد مع رقم العملية ليتم التفعيل فوراً.');

-- 3. Platform Super Admins Table
CREATE TABLE IF NOT EXISTS platform_admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 4. Per-Tenant Settings Table (isolates institution configuration cleanly)
CREATE TABLE IF NOT EXISTS tenant_settings (
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, key)
);

-- Copy existing global settings into Default Tenant (id = 1) settings
INSERT OR IGNORE INTO tenant_settings (tenant_id, key, value, updated_at)
SELECT 1, key, value, updated_at FROM settings;

-- 5. SaaS Subscriptions Table (per tenant)
CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan_name TEXT NOT NULL DEFAULT 'monthly',
  status TEXT NOT NULL DEFAULT 'trial' CHECK (status IN ('trial', 'active', 'expired', 'suspended')),
  monthly_price REAL NOT NULL DEFAULT 300,
  currency TEXT NOT NULL DEFAULT 'EGP',
  trial_ends_at TEXT,
  current_period_start TEXT NOT NULL DEFAULT (datetime('now')),
  current_period_end TEXT NOT NULL,
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Ensure Default Tenant (id = 1) has an active subscription so existing owner is never locked out
INSERT INTO subscriptions (tenant_id, plan_name, status, monthly_price, currency, trial_ends_at, current_period_start, current_period_end, notes)
SELECT 1, 'owner_enterprise', 'active', 300, 'EGP', NULL, datetime('now'), datetime('now', '+10 years'), 'Default platform owner workspace'
WHERE NOT EXISTS (SELECT 1 FROM subscriptions WHERE tenant_id = 1);

-- 6. SaaS Manual Subscription Payments & Renewal Requests Table
CREATE TABLE IF NOT EXISTS subscription_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subscription_id INTEGER REFERENCES subscriptions(id),
  amount REAL NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'EGP',
  payment_method TEXT NOT NULL DEFAULT 'cash',
  payment_date TEXT NOT NULL,
  period_months INTEGER NOT NULL DEFAULT 1 CHECK (period_months >= 1),
  reference_note TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review', 'approved', 'rejected')),
  submitted_by INTEGER REFERENCES users(id),
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT,
  rejection_reason TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 7. Add tenant_id to all operational tables (existing rows safely default to tenant_id = 1)
-- Note: SQLite / Cloudflare D1 forbids REFERENCES on ALTER TABLE ADD COLUMN with non-NULL DEFAULT.
ALTER TABLE users ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE teachers ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE students ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE groups ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE student_groups ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE student_registration_requests ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE attendance ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE monthly_fees ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE payments ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE payment_reversals ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notifications ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE audit_logs ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE sessions ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 1;

-- 8. Promote existing primary Admin user (if present) into platform_admins
INSERT OR IGNORE INTO platform_admins (user_id, is_active)
SELECT id, 1 FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1;

-- 9. Multi-Tenant Performance & Isolation Indexes
CREATE INDEX IF NOT EXISTS idx_tenants_slug ON tenants(slug);
CREATE INDEX IF NOT EXISTS idx_tenants_status ON tenants(status);
CREATE INDEX IF NOT EXISTS idx_platform_admins_user ON platform_admins(user_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant ON subscriptions(tenant_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_sub_payments_tenant ON subscription_payments(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_payments_status ON subscription_payments(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_tenant ON users(tenant_id, role);
CREATE INDEX IF NOT EXISTS idx_teachers_tenant ON teachers(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_students_tenant ON students(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_students_tenant_qr ON students(tenant_id, qr_token);
CREATE INDEX IF NOT EXISTS idx_students_tenant_code ON students(tenant_id, student_code);
CREATE INDEX IF NOT EXISTS idx_groups_tenant ON groups(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_student_groups_tenant ON student_groups(tenant_id, student_id, group_id);
CREATE INDEX IF NOT EXISTS idx_registrations_tenant ON student_registration_requests(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_attendance_tenant_date ON attendance(tenant_id, session_date);
CREATE INDEX IF NOT EXISTS idx_monthly_fees_tenant_month ON monthly_fees(tenant_id, billing_month);
CREATE INDEX IF NOT EXISTS idx_payments_tenant_date ON payments(tenant_id, payment_date);
CREATE INDEX IF NOT EXISTS idx_reversals_tenant ON payment_reversals(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_tenant ON notifications(tenant_id, recipient_role, is_read);
CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant ON audit_logs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_tenant ON sessions(tenant_id, token_hash);
