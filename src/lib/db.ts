// Postgres connection for the task store.
//
// Use SUPABASE_DB_URL with the transaction pooler on Vercel.
// Other PostgreSQL connection variables are accepted for existing deployments.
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
  return [env.SUPABASE_DB_URL, env.BOT_DATABASE_URL, env.POSTGRES_URL, env.DATABASE_URL]
    .map((value) => value?.trim())
    .find(Boolean);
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
    let url: URL;
    try {
      url = new URL(connectionString);
    } catch {
      throw new Error("Invalid PostgreSQL connection URL.");
    }
    const local = isLocalHost(url);
    const supabase = url.hostname.endsWith(".supabase.com") || url.hostname.endsWith(".supabase.co");
    if (supabase) {
      url.searchParams.set("sslmode", "verify-full");
    } else {
      // Keep the existing TLS defaults for other PostgreSQL deployments.
      url.searchParams.delete("sslmode");
    }
    pool = new Pool({
      connectionString: url.toString(),
      ssl: local || supabase ? undefined : { rejectUnauthorized: false },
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
