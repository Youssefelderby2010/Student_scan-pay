-- Tenant-scoped identity uniqueness for Scan & Pay.
-- Safe additive indexes: legacy rows are all assigned to tenant_id = 1 by migration 0002.
-- NOTE: Existing installations created from the older 0001 schema still retain their
-- SQLite auto-indexes for users.username and teachers.phone. This migration does not
-- rebuild/drop live tables; those legacy global constraints require a separately tested
-- maintenance migration before cross-tenant duplicate values can be stored.
CREATE UNIQUE INDEX IF NOT EXISTS ux_users_tenant_username
  ON users(tenant_id, username COLLATE NOCASE);

CREATE UNIQUE INDEX IF NOT EXISTS ux_teachers_tenant_phone
  ON teachers(tenant_id, phone);
