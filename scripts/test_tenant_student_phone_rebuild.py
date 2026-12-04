#!/usr/bin/env python3
"""Local SQLite fixture for the proposed students.phone tenant-scoped rebuild.

This is deliberately NOT a Cloudflare D1 migration and must never be run against
production. It validates the SQLite table-rebuild concept and dependent-row
preservation on a small representative schema.
"""
from __future__ import annotations

import sqlite3


def build_legacy_fixture() -> sqlite3.Connection:
    db = sqlite3.connect(":memory:")
    db.executescript(
        """
        PRAGMA foreign_keys = ON;
        CREATE TABLE students (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          student_code TEXT NOT NULL UNIQUE,
          qr_token TEXT NOT NULL UNIQUE,
          full_name TEXT NOT NULL,
          phone TEXT NOT NULL UNIQUE,
          parent_phone TEXT NOT NULL,
          tenant_id INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL,
          student_id INTEGER REFERENCES students(id) ON DELETE SET NULL,
          tenant_id INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE student_registration_requests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          student_id INTEGER NOT NULL UNIQUE REFERENCES students(id) ON DELETE RESTRICT
        );
        CREATE TABLE student_groups (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
          group_id INTEGER NOT NULL,
          UNIQUE(student_id, group_id)
        );
        CREATE TABLE attendance (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
          group_id INTEGER NOT NULL,
          session_date TEXT NOT NULL,
          UNIQUE(student_id, group_id, session_date)
        );
        CREATE TABLE monthly_fees (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
          group_id INTEGER NOT NULL,
          billing_month TEXT NOT NULL,
          UNIQUE(student_id, group_id, billing_month)
        );
        CREATE TABLE payments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE RESTRICT
        );
        CREATE INDEX idx_students_phone ON students(phone);
        INSERT INTO students(id, student_code, qr_token, full_name, phone, parent_phone, tenant_id)
          VALUES (1, 'S-1', 'Q-1', 'Student A', '01000000000', '01000000001', 1);
        INSERT INTO users(id, username, student_id, tenant_id) VALUES (1, 'student-a', 1, 1);
        INSERT INTO student_registration_requests(id, student_id) VALUES (1, 1);
        INSERT INTO student_groups(id, student_id, group_id) VALUES (1, 1, 1);
        INSERT INTO attendance(id, student_id, group_id, session_date) VALUES (1, 1, 1, '2026-12-01');
        INSERT INTO monthly_fees(id, student_id, group_id, billing_month) VALUES (1, 1, 1, '2026-12');
        INSERT INTO payments(id, student_id) VALUES (1, 1);
        """
    )
    return db


def assert_integrity(db: sqlite3.Connection) -> None:
    problems = db.execute("PRAGMA foreign_key_check").fetchall()
    assert not problems, f"Foreign-key violations: {problems}"


def test_legacy_constraint_and_rebuild() -> None:
    db = build_legacy_fixture()

    # Legacy global UNIQUE(phone) blocks a second institution using the same phone.
    try:
        db.execute(
            """INSERT INTO students(student_code, qr_token, full_name, phone, parent_phone, tenant_id)
               VALUES (?, ?, ?, ?, ?, ?)""",
            ("S-2", "Q-2", "Student B", "01000000000", "01000000002", 2),
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("Legacy global phone uniqueness unexpectedly allowed a duplicate")

    # LOCAL TEST ONLY. PRAGMA is toggled outside the transaction. This is not a
    # claim that Cloudflare D1 permits this procedure.
    db.commit()
    db.execute("PRAGMA foreign_keys = OFF")
    db.execute("BEGIN")
    try:
        db.execute(
            """
            CREATE TABLE students_new (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              student_code TEXT NOT NULL UNIQUE,
              qr_token TEXT NOT NULL UNIQUE,
              full_name TEXT NOT NULL,
              phone TEXT NOT NULL,
              parent_phone TEXT NOT NULL,
              tenant_id INTEGER NOT NULL DEFAULT 1,
              UNIQUE(tenant_id, phone)
            )
            """
        )
        db.execute(
            """INSERT INTO students_new
               (id, student_code, qr_token, full_name, phone, parent_phone, tenant_id)
               SELECT id, student_code, qr_token, full_name, phone, parent_phone, tenant_id
               FROM students"""
        )
        db.execute("DROP TABLE students")
        db.execute("ALTER TABLE students_new RENAME TO students")
        db.execute("CREATE INDEX idx_students_phone ON students(phone)")
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.execute("PRAGMA foreign_keys = ON")

    # All dependent rows and their original IDs remain present.
    for table in (
        "users",
        "student_registration_requests",
        "student_groups",
        "attendance",
        "monthly_fees",
        "payments",
    ):
        assert db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 1, table

    # Same phone is now permitted across tenants.
    db.execute(
        """INSERT INTO students(student_code, qr_token, full_name, phone, parent_phone, tenant_id)
           VALUES (?, ?, ?, ?, ?, ?)""",
        ("S-2", "Q-2", "Student B", "01000000000", "01000000002", 2),
    )

    # But duplicate phone within one tenant remains prohibited.
    try:
        db.execute(
            """INSERT INTO students(student_code, qr_token, full_name, phone, parent_phone, tenant_id)
               VALUES (?, ?, ?, ?, ?, ?)""",
            ("S-3", "Q-3", "Student C", "01000000000", "01000000003", 2),
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("Tenant-scoped uniqueness failed to reject same-tenant duplicate")

    assert_integrity(db)
    db.close()



def test_d1_deferred_foreign_keys_do_not_make_parent_drop_safe() -> None:
    """Model D1's documented FK-on + deferred-check behavior with RESTRICT children."""
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON")
    db.executescript(
        """
        CREATE TABLE students (
          id INTEGER PRIMARY KEY,
          phone TEXT NOT NULL UNIQUE
        );
        CREATE TABLE child_rows (
          id INTEGER PRIMARY KEY,
          student_id INTEGER NOT NULL
            REFERENCES students(id) ON DELETE RESTRICT
        );
        INSERT INTO students(id, phone) VALUES (1, '01000000000');
        INSERT INTO child_rows(id, student_id) VALUES (1, 1);
        """
    )
    db.execute("PRAGMA defer_foreign_keys = ON")
    db.execute(
        "CREATE TABLE students_new (id INTEGER PRIMARY KEY, phone TEXT NOT NULL)"
    )
    db.execute("INSERT INTO students_new SELECT * FROM students")

    # SQLite RESTRICT actions are immediate even with deferred FK checks.
    # This is the key reason not to ship a parent-only rebuild as a D1 migration.
    try:
        db.execute("DROP TABLE students")
    except sqlite3.IntegrityError as error:
        assert "FOREIGN KEY" in str(error).upper()
    else:
        raise AssertionError(
            "Expected DROP TABLE to be blocked by the dependent RESTRICT foreign key"
        )
    finally:
        db.close()

if __name__ == "__main__":
    test_legacy_constraint_and_rebuild()
    print("PASS: legacy constraint, tenant-scoped uniqueness, dependent rows, foreign keys")
    print("LIMITATION: local SQLite fixture only; D1 compatibility is NOT established.")
