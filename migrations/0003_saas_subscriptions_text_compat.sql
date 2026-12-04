-- Scan & Pay — Safe Additive SaaS Subscription Migration (Cloudflare D1 TEXT Tenant Compatibility)
-- Target: Production Cloudflare D1 database where `tenants.id` and `*.tenant_id` are TEXT
--         (e.g., 'main_tenant', 'arqm', 'modern') and the 5 SaaS subscription tables are not yet created.
--
-- SAFETY GUARANTEES:
-- 1. Strictly additive & 100% idempotent (`CREATE TABLE IF NOT EXISTS`, `INSERT OR IGNORE`, `CREATE INDEX IF NOT EXISTS`).
-- 2. NEVER alters, drops, or recreates `tenants`, `users`, `students`, `teachers`, `groups`,
--    `attendance`, `monthly_fees`, `payments`, `sessions`, `settings`, or `notifications`.
-- 3. NEVER modifies any user credentials, password hashes, sessions, or existing tenant statuses
--    (`main_tenant`, `arqm`, `modern` keep their exact current statuses).
-- 4. NEVER invents unconfirmed default subscription rows or dates for existing tenants.
-- 5. Registers ONLY active User ID 1 (admin of `main_tenant`) as Super Admin in `platform_admins`.

-- 1. Platform-Level Settings (SaaS pricing, trial days, warning days, renewal instructions)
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

-- 2. Platform Super Admins Table
CREATE TABLE IF NOT EXISTS platform_admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Register ONLY existing active platform owner (User ID 1, admin of main_tenant).
-- Admins of other tenants (e.g., arqm, modern) are explicitly excluded and remain Tenant Admins only.
INSERT OR IGNORE INTO platform_admins (user_id, is_active)
SELECT u.id, 1
FROM users u
WHERE u.id = 1
  AND u.role = 'admin'
  AND u.status = 'active'
  AND u.tenant_id = 'main_tenant';

-- 3. Per-Tenant Settings Table (tenant_id TEXT matches tenants.id TEXT)
CREATE TABLE IF NOT EXISTS tenant_settings (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, key)
);

-- Safely mirror existing rows from `settings` into `tenant_settings` without assuming extra columns
INSERT OR IGNORE INTO tenant_settings (tenant_id, key, value, updated_at)
SELECT
  s.tenant_id,
  s.key,
  s.value,
  datetime('now')
FROM settings s
WHERE s.tenant_id IS NOT NULL
  AND TRIM(CAST(s.tenant_id AS TEXT)) != ''
  AND EXISTS (SELECT 1 FROM tenants t WHERE t.id = s.tenant_id);

-- 4. SaaS Subscriptions Table (tenant_id TEXT matches tenants.id TEXT)
-- Intentionally does NOT seed unconfirmed subscription periods/dates for existing tenants.
CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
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

-- 5. SaaS Subscription Payments & Renewal Requests Table (tenant_id TEXT matches tenants.id TEXT)
CREATE TABLE IF NOT EXISTS subscription_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subscription_id INTEGER REFERENCES subscriptions(id) ON DELETE SET NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'EGP',
  payment_method TEXT NOT NULL DEFAULT 'vodafone_cash',
  payment_date TEXT NOT NULL,
  period_months INTEGER NOT NULL DEFAULT 1 CHECK (period_months >= 1),
  reference_note TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review', 'approved', 'rejected')),
  submitted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  rejection_reason TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 6. Safe Performance & Integrity Indexes
CREATE INDEX IF NOT EXISTS idx_platform_admins_user ON platform_admins(user_id);
CREATE INDEX IF NOT EXISTS idx_tenant_settings_tenant ON tenant_settings(tenant_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant ON subscriptions(tenant_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_sub_payments_tenant ON subscription_payments(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_payments_status ON subscription_payments(status, created_at DESC);

-- Prevent duplicate active pending_review renewal requests for the same tenant at the DB level
CREATE UNIQUE INDEX IF NOT EXISTS idx_sub_payments_one_pending_per_tenant
  ON subscription_payments(tenant_id)
  WHERE status = 'pending_review';
