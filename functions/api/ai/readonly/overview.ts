/**
 * Scan & Pay — AI read-only database inspection endpoint.
 *
 * Route: GET /api/ai/readonly/overview
 * Required Cloudflare Pages secret: AI_READONLY_API_KEY (32+ random characters).
 *
 * Returns schema metadata and aggregate row counts only. Never returns student,
 * parent, teacher, payment, attendance, or credential records.
 */

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}

interface D1Database {
  prepare(query: string): D1Statement;
}

interface Env {
  DB: D1Database;
  AI_READONLY_API_KEY?: string;
}

interface Context {
  request: Request;
  env: Env;
}

function respond(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, private",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function constantTimeSecretMatch(input: string, expected: string): Promise<boolean> {
  if (!input || !expected) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(input)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

export const onRequest = async ({ request, env }: Context): Promise<Response> => {
  if (request.method !== "GET") {
    return respond({ error: "Method not allowed." }, 405);
  }

  const configuredSecret = env.AI_READONLY_API_KEY?.trim() || "";
  if (configuredSecret.length < 32) {
    return respond({ error: "Read-only integration is not configured." }, 503);
  }

  const authorization = request.headers.get("Authorization") || "";
  const suppliedSecret = authorization.startsWith("Bearer ")
    ? authorization.slice(7).trim()
    : "";

  if (!(await constantTimeSecretMatch(suppliedSecret, configuredSecret))) {
    return respond({ error: "Unauthorized." }, 401);
  }

  if (!env.DB) {
    return respond({ error: "Database binding is unavailable." }, 503);
  }

  try {
    const result = await env.DB
      .prepare(
        `SELECT name, sql
         FROM sqlite_master
         WHERE type = 'table'
           AND name NOT LIKE 'sqlite_%'
           AND name NOT LIKE '_cf_%'
         ORDER BY name`
      )
      .all<{ name: string; sql: string | null }>();

    const tables = [];
    for (const table of result.results) {
      // Table identifiers originate from sqlite_master and are safely quoted.
      const quotedName = '"' + table.name.replace(/"/g, '""') + '"';
      const count = await env.DB
        .prepare(`SELECT COUNT(*) AS row_count FROM ${quotedName}`)
        .first<{ row_count: number }>();

      tables.push({
        name: table.name,
        row_count: Number(count?.row_count || 0),
        schema: table.sql,
      });
    }

    return respond({
      success: true,
      access: "read-only",
      generated_at: new Date().toISOString(),
      table_count: tables.length,
      tables,
      data_policy: "Schema and aggregate row counts only; no personal or financial records are returned.",
    });
  } catch {
    return respond({ error: "Unable to inspect database metadata." }, 500);
  }
};
