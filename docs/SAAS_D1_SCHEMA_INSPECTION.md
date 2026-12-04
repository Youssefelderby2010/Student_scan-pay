# Read-only Cloudflare D1 schema inspection

Purpose: collect the **live schema only** so a tenant-scoped `students.phone` migration can be designed against the real database. These queries do not read student records and do not modify the database.

Database configured in this repository:
- Name: `student_scan_pay_db`
- Binding: `DB`
- ID: `59dba074-7a32-4c10-9efd-3fe1dd631b67`

## Run in Cloudflare Dashboard

1. Open Cloudflare Dashboard → Workers & Pages → D1 SQL database → `student_scan_pay_db` → Console.
2. Confirm the database name and ID match the values above.
3. Run the read-only query below and copy the complete result.
4. Also run `PRAGMA foreign_key_check;` and copy its result.
5. Send both outputs back here. Do not run any `CREATE`, `ALTER`, `DROP`, `INSERT`, `UPDATE`, or `DELETE` statements.

## Query 1 — complete schema definitions

```sql
SELECT
  type,
  name,
  tbl_name,
  sql
FROM sqlite_schema
WHERE name NOT LIKE 'sqlite_%'
  AND type IN ('table', 'index', 'trigger', 'view')
ORDER BY
  CASE type
    WHEN 'table' THEN 1
    WHEN 'index' THEN 2
    WHEN 'trigger' THEN 3
    WHEN 'view' THEN 4
    ELSE 5
  END,
  tbl_name,
  name;
```

This returns the original CREATE statements, including table-level UNIQUE constraints, foreign keys, indexes, triggers, and views. Keep the complete output; do not send only rows mentioning students.

## Query 2 — existing foreign-key violations

```sql
PRAGMA foreign_key_check;
```

Expected healthy result: no rows. If rows are returned, include all of them.

## Query 3 — table inventory (optional)

```sql
PRAGMA table_list;
```

## Safety

- All queries above are read-only.
- Do not run migrations or change database settings.
- Do not export student rows, names, phone numbers, QR tokens, passwords, or other personal data. The schema output should contain definitions only.
- The inspection output is needed before authoring any production migration. No production migration is included in this file.
