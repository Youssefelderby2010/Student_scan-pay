# Scan & Pay SaaS Migration Safety Audit

Date: 2026-12-04
Audited branch: `fix/saas-tenant-isolation`

## Scope and safety boundary

This is a source-code and migration review only. No Cloudflare D1 database was queried or changed, no migration was applied, and no deployment or merge was performed.

## Confirmed migration behavior

- `0002_saas_multi_tenant.sql` creates tenant/subscription tables, seeds tenant `id = 1`, copies existing settings into tenant settings, and adds `tenant_id INTEGER NOT NULL DEFAULT 1` to operational tables.
- The migration explicitly avoids rebuilding existing tables.
- `0003_tenant_scoped_identity_indexes.sql` adds tenant-scoped unique indexes for `users(tenant_id, username)` and `teachers(tenant_id, phone)`.
- The branch's current `0001_initial_schema.sql` no longer declares global uniqueness on `users.username` or `teachers.phone`. However, an already-provisioned D1 database created from an earlier version of 0001 may retain those old SQLite auto-index constraints. The additive 0003 migration cannot remove them.

## Confirmed remaining cross-tenant identity blocker

The current `0001_initial_schema.sql` still declares `students.phone TEXT NOT NULL UNIQUE`. Because 0002 only adds `tenant_id` and does not rebuild `students`, the global unique constraint remains on both fresh databases using this schema and existing databases.

The API also still checks student phone numbers globally in these flows:
- Public student registration (near the `existingPhone` lookup).
- Admin student creation (the `dup` lookup).
- Student spreadsheet import (the `dup` lookup).
- Student update (the `dup` lookup).

Changing only those lookups to tenant-scoped checks would not be sufficient: SQLite's global unique constraint would still reject a duplicate phone in another tenant. These paths must be treated as a coordinated schema-and-API change.

## Other uniqueness constraints reviewed

- `students.student_code`, `students.qr_token`, and `teachers.teacher_code` are globally unique in the current initial schema. The current application generates these identifiers from shared sequences / random tokens, so they are platform identifiers rather than user-chosen tenant identities. Do not remove those constraints without a separate product decision.
- Composite uniqueness such as `student_groups(student_id, group_id)` and `attendance(student_id, group_id, session_date)` uses globally unique row IDs; it does not by itself permit a cross-tenant row to reference another tenant safely. API tenant checks and tenant-aware joins remain necessary.

## Safe next engineering step

Before enabling duplicate phone numbers across institutions, prepare a dedicated, tested SQLite table-rebuild migration for `students` (and, if inspection of the live D1 schema confirms it, legacy `users` and `teachers` constraints). The migration must:
1. Be tested against a copy of the actual production schema, including all indexes, triggers, and foreign-key relationships.
2. Preserve every row, primary key, column value, and relationship.
3. Recreate all indexes and constraints intentionally, with phone uniqueness scoped to tenant where that is the approved policy.
4. Verify row counts, duplicate identities within each tenant, foreign-key integrity, and representative reads/writes before and after.
5. Be reviewed against Cloudflare D1's supported migration behavior before any production execution.

Do not assume that toggling `PRAGMA foreign_keys` is available or safe in D1. Do not drop/recreate production tables or apply this migration until the exact live schema has been inspected, a backup/restore path is verified, and the owner explicitly approves the production change.

## Verification status

- Source-level review completed for migrations 0001–0003 and the relevant API identity lookups.
- No TypeScript build or automated test suite was run as part of this audit.
- No live D1 schema inspection was available.
- No migration was applied and no deployment was made.

## Additional D1-specific rebuild finding

Cloudflare's current D1 documentation says foreign-key enforcement is enabled for D1 operations, and recommends `PRAGMA defer_foreign_keys = ON` when a migration temporarily violates foreign keys. D1 does not allow a query or migration to switch enforcement with `PRAGMA foreign_keys`; deferral is the supported mechanism.

A local SQLite reproduction with a child row referencing `students` using `ON DELETE RESTRICT` confirms that `PRAGMA defer_foreign_keys = ON` does not make `DROP TABLE students` safe: the RESTRICT action fails immediately. The app schema has multiple tables referencing students, including restrictive references. Therefore, a parent-only rebuild is not a valid D1 migration plan.

A D1-compatible rebuild would require a complete dependency-aware strategy that recreates every referencing table (and all their own dependents, indexes, constraints, and triggers) in a carefully verified order, or a different data-model migration. The current repository does not contain an inspected live D1 schema dump, so generating that full migration now would be guesswork.

The test script now includes a regression case for this D1-style deferred-foreign-key blocker. This remains a local SQLite semantic test, not an execution against D1 or proof of every D1 runtime behavior.
