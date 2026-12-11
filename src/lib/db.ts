// Postgres connection for the task store.
//
// On Vercel the filesystem is read-only and not shared between requests, so
// tasks and their files must live in a database. Any Postgres works
// (Supabase, Neon, Vercel's Postgres integrations):
//   BOT_DATABASE_URL   connection string; falls back to POSTGRES_URL, then
//                      DATABASE_URL, which Vercel's database integrations set.
//                      For Supabase, use the transaction pooler (port 6543).
//
// Without a connection string the store is a folder of files (local development).
//
// Server-only.

import { Pool } from "pg";

export type SqlQuery = (
  text: string,
  params?: unknown[],
) => Promise<{ rows: Array<Record<string, unknown>> }>;

/** The little the task store needs from a database; tests plug in PGlite. */
export type BotDb = {
  query: SqlQuery;
  /** Run fn in one transaction: committed if it resolves, rolled back if it throws. */
  transaction<T>(fn: (query: SqlQuery) => Promise<T>): Promise<T>;
};

export function botDatabaseUrl(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  return (env.BOT_DATABASE_URL || env.POSTGRES_URL || env.DATABASE_URL)?.trim() || undefined;
}

function isLocalHost(url: URL): boolean {
  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
}

// One pool per server instance, reused across requests (and hot reloads in dev).
const globalPools = globalThis as unknown as { __botPgPools?: Map<string, Pool> };

function poolFor(connectionString: string): Pool {
  const pools = (globalPools.__botPgPools ??= new Map());
  let pool = pools.get(connectionString);
  if (!pool) {
    const url = new URL(connectionString);
    const local = isLocalHost(url);
    // An sslmode in the URL would override the ssl option below, and pg treats
    // "require" as full certificate verification, which hosted poolers'
    // certificate chains fail. Connections stay encrypted either way.
    url.searchParams.delete("sslmode");
    pool = new Pool({
      connectionString: url.toString(),
      ssl: local ? undefined : { rejectUnauthorized: false },
      // Serverless: few connections per instance, released quickly.
      max: 3,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
    });
    pool.on("error", (err: Error) => console.error("Bot database pool error:", err));
    pools.set(connectionString, pool);
  }
  return pool;
}

/** A BotDb backed by node-postgres. */
export function pgDatabase(connectionString: string): BotDb {
  const pool = poolFor(connectionString);
  return {
    query: async (text, params) => {
      const res = await pool.query(text, params);
      return { rows: res.rows };
    },
    transaction: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn(async (text, params) => {
          const res = await client.query(text, params);
          return { rows: res.rows };
        });
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
  };
}
