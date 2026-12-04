import type Database from 'better-sqlite3';
import type {D1Database, D1PreparedStatement} from '../functions/api/[[route]].ts';

interface InternalStatement extends D1PreparedStatement {
  _executeSync(): {
    success: boolean;
    meta: {last_row_id: number; changes: number};
    results?: Record<string, unknown>[];
  };
}

function normalizeParam(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

class SqliteD1PreparedStatement implements InternalStatement {
  private readonly db: Database.Database;
  private readonly sql: string;
  private readonly boundValues: unknown[];

  constructor(db: Database.Database, sql: string, boundValues: unknown[] = []) {
    this.db = db;
    this.sql = sql;
    this.boundValues = boundValues;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqliteD1PreparedStatement(
      this.db,
      this.sql,
      values.map(normalizeParam)
    );
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.db.prepare(this.sql);
    const row = stmt.get(...this.boundValues) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (colName !== undefined) {
      return (row[colName] ?? null) as T | null;
    }
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<{results: T[]}> {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...this.boundValues) as T[];
    return {results: rows};
  }

  _executeSync(): {
    success: boolean;
    meta: {last_row_id: number; changes: number};
    results?: Record<string, unknown>[];
  } {
    const stmt = this.db.prepare(this.sql);
    if (stmt.reader) {
      const rows = stmt.all(...this.boundValues) as Record<string, unknown>[];
      return {
        success: true,
        meta: {last_row_id: 0, changes: 0},
        results: rows,
      };
    }
    const info = stmt.run(...this.boundValues);
    return {
      success: true,
      meta: {
        last_row_id: Number(info.lastInsertRowid || 0),
        changes: Number(info.changes || 0),
      },
    };
  }

  async run<T = Record<string, unknown>>(): Promise<{
    success: boolean;
    meta: {last_row_id: number; changes: number};
    results?: T[];
  }> {
    return this._executeSync() as {
      success: boolean;
      meta: {last_row_id: number; changes: number};
      results?: T[];
    };
  }
}

/**
 * Adapts a local better-sqlite3 Database instance to the Cloudflare D1Database interface
 * so that local preview (Express) and automated tests execute the exact same API code
 * as Cloudflare Pages Functions + D1 production.
 */
export function createSqliteD1Adapter(db: Database.Database): D1Database {
  return {
    prepare(query: string): D1PreparedStatement {
      return new SqliteD1PreparedStatement(db, query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<T[]> {
      const runBatch = db.transaction((stmts: D1PreparedStatement[]) => {
        return stmts.map((s) => (s as InternalStatement)._executeSync());
      });
      return runBatch(statements) as T[];
    },
  };
}
