-- READ-ONLY diagnostic for the existing Cloudflare D1 database.
-- This file is intentionally outside /migrations so it cannot be auto-applied.
-- Run statements individually in Cloudflare D1 Console. None of them changes data.

-- 1) Actual tables, indexes, and CREATE statements.
SELECT type, name, tbl_name, sql
FROM sqlite_schema
WHERE name NOT LIKE 'sqlite_%'
ORDER BY type, tbl_name, name;

-- 2) Inspect each operational table independently.
PRAGMA table_info(students);
PRAGMA table_info(users);
PRAGMA table_info(teachers);
PRAGMA table_info("groups");
PRAGMA table_info(student_groups);
PRAGMA table_info(student_registration_requests);
PRAGMA table_info(attendance);
PRAGMA table_info(monthly_fees);
PRAGMA table_info(payments);
PRAGMA table_info(payment_reversals);
PRAGMA table_info(notifications);
PRAGMA table_info(audit_logs);
PRAGMA table_info(sessions);
PRAGMA table_info(settings);
PRAGMA table_info(tenants);

-- 3) Check existing row counts without exposing student or account details.
SELECT 'students' AS table_name, COUNT(*) AS row_count FROM students
UNION ALL SELECT 'users', COUNT(*) FROM users
UNION ALL SELECT 'teachers', COUNT(*) FROM teachers
UNION ALL SELECT 'groups', COUNT(*) FROM "groups"
UNION ALL SELECT 'attendance', COUNT(*) FROM attendance
UNION ALL SELECT 'payments', COUNT(*) FROM payments;

-- 4) If tenants exists, inspect its columns with PRAGMA table_info(tenants)
-- before attempting any tenant lookup. Do not assume tenant IDs are numeric.
