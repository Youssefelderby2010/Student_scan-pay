# Safe upgrade of the existing legacy D1 database

This runbook is for the existing Scan & Pay D1 database whose inspected schema contains only `students`, its legacy indexes, and Cloudflare's internal `_cf_KV` table.

## Important

- Do not run `0002_saas_multi_tenant.sql` against the legacy schema directly.
- Do not run `0001_initial_schema.sql` while the legacy `students` table still exists: it uses `CREATE TABLE IF NOT EXISTS` and would leave the incompatible legacy table in place.
- This procedure preserves the current students table and its rows as `legacy_students`. It does not copy legacy rows into the new application schema.
- The Cloudflare D1 `_cf_KV` table is not modified.

## 1. Take and verify a backup

Create a D1 bookmark from the Cloudflare dashboard and/or export the database before changing anything.

Keep the bookmark ID and export file somewhere safe. The bookmark is a recovery point, not a substitute for an export.

## 2. Archive the legacy students table

In the Cloudflare D1 Console, first confirm that `legacy_students` does not already exist:

```sql
SELECT name
FROM sqlite_master
WHERE type = 'table'
  AND name IN ('students', 'legacy_students');
```

For the inspected starting state, the result should contain only `students`.

Then run this one-time statement:

```sql
ALTER TABLE students RENAME TO legacy_students;
```

Verify the archive and row count:

```sql
SELECT COUNT(*) AS legacy_student_count FROM legacy_students;
PRAGMA table_info(legacy_students);
```

Do not proceed if the rename or verification does not match expectations.

## 3. Apply the canonical application schema, then SaaS schema

From the repository root, authenticate Wrangler and use the exact D1 database name/ID already bound to the deployed Pages project.

Run the migrations in this order:

```bash
npx wrangler d1 execute <YOUR_D1_DATABASE_NAME> --remote --file=./migrations/0001_initial_schema.sql
npx wrangler d1 execute <YOUR_D1_DATABASE_NAME> --remote --file=./migrations/0002_saas_multi_tenant.sql
```

Do not run the two commands in parallel. Stop immediately if either command reports an error; do not repeatedly rerun a partially applied migration.

## 4. Verify the resulting schema

Run these statements in the D1 Console:

```sql
SELECT name
FROM sqlite_master
WHERE type = 'table'
ORDER BY name;

PRAGMA table_info(students);
PRAGMA table_info(legacy_students);

SELECT id, name, slug, status FROM tenants;
SELECT tenant_id, COUNT(*) AS students_count
FROM students
GROUP BY tenant_id;
```

Expected outcomes:

- `legacy_students` still exists and contains the archived legacy rows.
- `students` is the new application table created by migration 0001 and includes the application's expected columns (such as `student_code`, `qr_token`, and `status`), plus `tenant_id` from migration 0002.
- Tenant `id = 1` exists as the default workspace.
- New application tables and SaaS tables exist.

## 5. Do not deploy until the application bootstrap is checked

The SaaS migration promotes an existing `users.role = 'admin'` row to `platform_admins`. On a database that previously had no `users` table, migration 0001 creates an empty users table, so this promotion may insert no super-admin row.

Before deploying this schema to production, verify the first-admin setup flow and ensure the first legitimate platform owner is granted Super Admin safely. Do not manually insert an arbitrary user ID into `platform_admins`.

Also verify the Cloudflare Pages D1 binding is named `DB` and points to this exact database.

## Rollback

If the new schema must be abandoned, stop application traffic first and restore the D1 backup/bookmark taken in step 1. Do not attempt to rename/drop tables as an improvised rollback. Restoring the backup returns the database to its pre-upgrade state, including the original `students` table.
