# Existing D1 recovery — schema-first, non-destructive

## Current decision

Keep the existing Cloudflare D1 database and its current Pages binding. Do not create a replacement database, rename/drop tables, restore a bookmark, or run either initial migration again as a troubleshooting shortcut.

The runtime error `no such column: s.tenant_id` means the SQL currently being executed expects a column that the actual table does not expose. It does **not** prove that the correct fix is to replace the database. The repository's `0002_saas_multi_tenant.sql` uses unconditional `ALTER TABLE ... ADD COLUMN` statements, so rerunning it is unsafe: it can stop on the first already-existing column and leave later statements unapplied.

## Step 1 — read-only inspection only

Open the existing database in Cloudflare D1 Console and run the statements in [legacy-d1-schema-audit.sql](legacy-d1-schema-audit.sql), one at a time.

Save the complete results for:
- `sqlite_schema` (actual tables, indexes, and CREATE statements);
- `PRAGMA table_info(...)` for each operational table, especially `students`;
- row counts (counts only; do not export student personal data into chat);
- `tenants` columns, if that table exists.

These checks are read-only. Do not run the commented-out statements as if they were migrations.

## Step 2 — classify the real schema before writing a migration

Compare the actual results with:
- `migrations/0001_initial_schema.sql` (legacy operational schema);
- `migrations/0002_saas_multi_tenant.sql` (new SaaS assumptions);
- the current API queries that reference `tenant_id`.

Specifically establish:
1. Whether `students.tenant_id` exists.
2. Which other operational tables already have `tenant_id`.
3. Whether `tenants` exists and the exact type/format of its primary key (for example, integer versus text).
4. Whether any SaaS tables or indexes were partially created.
5. Whether old table names or columns differ from the repository's initial schema.

Do not assume an identifier such as `main_tenant` can be converted to integer `1` without tracing every foreign-key/reference and every API query.

## Step 3 — prepare a tailored additive migration

Only after the inspection, write a new, separately numbered migration for the exact missing pieces. The migration must:
- preserve every existing table, row, primary key, credential, and relationship;
- add only verified missing columns/tables/indexes;
- use the existing tenant identifier format consistently;
- backfill existing records to the correct existing tenant without overwriting established tenant assignments;
- avoid duplicate-column failures and avoid destructive table rebuilds;
- be tested against a copy of the inspected schema before production use.

Because SQLite/D1 SQL has no general `ADD COLUMN IF NOT EXISTS` form, a migration must not blindly repeat `ALTER TABLE ADD COLUMN`. Use a schema-aware migration runner or generate the exact statements from the inspection results.

## Step 4 — test before deployment

Run the build/type checks and migration tests against a disposable local copy or fixture made from the actual schema. Then verify:
- old login still works;
- student list/details and registration work;
- attendance and payments still work;
- tenant filtering is correct and cannot leak records across institutions;
- existing row counts and IDs are unchanged.

Only after all checks pass should a reviewed migration be run against production. Do not change the Cloudflare D1 binding as part of this repair.

## Important

This document and the companion SQL are inspection-only. They do not modify Cloudflare D1 or deploy the app. The exact migration cannot safely be authored from the error message alone; it depends on the real `sqlite_schema` and `PRAGMA table_info` output.


## Additional blockers found during code review

The current runtime API is still written for numeric tenant IDs in several critical paths:
- the tenant helper defaults and fallback checks use numeric `1`;
- first-admin setup inserts tenant ID `1` and updates `tenants WHERE id = 1`;
- public tenant lookup types the tenant key as a number;
- new-tenant creation reads `last_row_id` from `tenants`, although the inspected live key is text;
- super-admin tenant routes parse tenant IDs with `Number(...)` and numeric-only URL patterns;
- renewal notifications contain a hard-coded tenant ID `1`.

Therefore, adding missing SaaS tables alone will **not** repair the live application. A complete TEXT-ID runtime conversion is required before any migration or deployment.

The repository's current `wrangler.toml` also names D1 database `student_scan_pay_db` with ID `59dba074-7a32-4c10-9efd-3fe1dd631b67`. This must be compared with the actual production Pages `DB` binding before deployment; do not assume the repository config points to the active database.

The candidate SQL has been moved out of `migrations/` into `docs/drafts/` so the local migration runner cannot automatically pick it up. It remains review-only and has not been executed or tested against production.
