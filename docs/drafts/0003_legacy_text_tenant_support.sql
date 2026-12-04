# Draft only — NOT APPROVED FOR EXECUTION

This SQL was drafted from a partial schema inventory and is **not validated** against a complete production schema snapshot. It must not be placed in the active `migrations/` directory or run against Cloudflare D1 until:
- the runtime API has been converted consistently to TEXT tenant IDs;
- every statement has been checked against the exact live schema;
- the migration has passed fixture tests based on that schema;
- the active Cloudflare Pages D1 binding has been confirmed.

Do not run `0002_saas_multi_tenant.sql` again. This file is retained for review only.

---

-- 0003: additive support objects for the existing TEXT tenant key.
-- This migration is intentionally separate from 0002. Do NOT run 0002 again.
-- Existing tenant IDs (including 'main_tenant') remain unchanged.

-- Existing tenants table is TEXT-keyed in the live legacy database.
ALTER TABLE tenants ADD COLUMN slug TEXT;

UPDATE tenants
SET slug = CASE
  WHEN id = 'main_tenant' THEN 'default'
  ELSE lower(replace(id, ' ', '-'))
END
WHERE slug IS NULL OR slug = '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_slug_legacy ON tenants(slug);

-- Missing SaaS support tables, using TEXT tenant IDs to match the live DB.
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

CREATE TABLE IF NOT EXISTS platform_admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO platform_admins (user_id, is_active)
SELECT id, 1 FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1;

CREATE INDEX IF NOT EXISTS idx_platform_admins_user ON platform_admins(user_id);

CREATE TABLE IF NOT EXISTS tenant_settings (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, key)
);

-- Copy settings for the existing tenant only; do not rewrite existing settings.
INSERT OR IGNORE INTO tenant_settings (tenant_id, key, value, updated_at)
SELECT COALESCE(tenant_id, 'main_tenant'), key, value, updated_at FROM settings;

CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan_name TEXT NOT NULL DEFAULT 'monthly',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('trial', 'active', 'expired', 'suspended')),
  monthly_price REAL NOT NULL DEFAULT 300,
  currency TEXT NOT NULL DEFAULT 'EGP',
  trial_ends_at TEXT,
  current_period_start TEXT NOT NULL DEFAULT (datetime('now')),
  current_period_end TEXT NOT NULL,
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO subscriptions
  (tenant_id, plan_name, status, monthly_price, currency, current_period_start, current_period_end, notes)
SELECT id, 'owner_enterprise', 'active', 300, 'EGP', datetime('now'),
       datetime('now', '+10 years'), 'Preserved legacy owner workspace'
FROM tenants t
WHERE t.id = 'main_tenant'
  AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.tenant_id = t.id);

CREATE TABLE IF NOT EXISTS subscription_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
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

CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant_legacy ON subscriptions(tenant_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_sub_payments_tenant_legacy ON subscription_payments(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_payments_status_legacy ON subscription_payments(status, created_at DESC);
