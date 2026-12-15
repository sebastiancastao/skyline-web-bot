// Postgres connection for the task store.
//
// Use SUPABASE_DB_URL with the transaction pooler on Vercel.
// Other PostgreSQL connection variables are accepted for existing deployments.
//
// Without a connection string the store is a folder of files (local development).
//
// Server-only.

import { Pool, type PoolClient } from "pg";
import { TaskError } from "./tasks";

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

const poolerHint = "In Supabase, copy the Transaction pooler URI (port 6543) from Connect.";

function databaseUrl(connectionString: string): URL {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new TaskError(`Invalid PostgreSQL connection URL. ${poolerHint}`, 503);
  }
  // pg accepts other schemes and can try to open a Postgres socket to the web API.
  if (url.protocol === "http:" || url.protocol === "https:") {
    throw new TaskError(`The database setting contains a web URL. ${poolerHint}`, 503);
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname) {
    throw new TaskError(`Use a PostgreSQL connection URL. ${poolerHint}`, 503);
  }
  if (/^[^.]+\.supabase\.co$/i.test(url.hostname)) {
    throw new TaskError(`The Supabase project URL cannot accept PostgreSQL connections. ${poolerHint}`, 503);
  }
  if (url.hostname.endsWith(".pooler.supabase.com")) {
    if (!url.username.includes(".") || !["", "5432", "6543"].includes(url.port)) {
      throw new TaskError(`Check the Supabase pooler username and port. ${poolerHint}`, 503);
    }
    if (!url.password || /^(?:%5B|\[)YOUR-(DATABASE-)?PASSWORD(?:%5D|\])$/i.test(url.password)) {
      throw new TaskError("Set the database password in the Supabase pooler URI.", 503);
    }
  }
  return url;
}

// One pool per server instance, reused across requests (and hot reloads in dev).
const globalPools = globalThis as unknown as { __botPgPools?: Map<string, Pool> };

function poolFor(connectionString: string): Pool {
  const pools = (globalPools.__botPgPools ??= new Map());
  let pool = pools.get(connectionString);
  if (!pool) {
    const url = databaseUrl(connectionString);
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
      connectionTimeoutMillis: 5_000,
    });
    pool.on("error", logConnectionError);
    pools.set(connectionString, pool);
  }
  return pool;
}

function logConnectionError(err: Error) {
  console.error("Task database connection error:", (err as NodeJS.ErrnoException).code ?? err.name);
}

// Only retry checkout, before any SQL. Two attempts share the old ten-second budget.
async function connect(pool: Pool): Promise<PoolClient> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await pool.connect();
    } catch (err) {
      if (!(err instanceof Error)) throw err;
      const code = (err as NodeJS.ErrnoException).code;
      if (err.message === "Connection terminated due to connection timeout" || code === "ETIMEDOUT") continue;
      // Driver messages can contain the host or account name. Keep those out of the public API.
      logConnectionError(err);
      if (code === "28P01") {
        throw new TaskError("Database authentication failed. Check the database username and password.", 503);
      }
      throw new TaskError("The task database is unavailable. Try refreshing in a moment.", 503);
    }
  }
  console.error("Task database connection timed out twice. Check the database host and port.");
  throw new TaskError("The task database did not respond. Try refreshing in a moment.", 503);
}

/** A BotDb backed by node-postgres. */
export function pgDatabase(connectionString: string): BotDb {
  const pool = poolFor(connectionString);
  async function withClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await connect(pool);
    client.on("error", logConnectionError);
    try {
      return await fn(client);
    } finally {
      client.off("error", logConnectionError);
      client.release();
    }
  }

  return {
    query: (text, params) => withClient(async (client) => {
      const res = await client.query(text, params);
      return { rows: res.rows };
    }),
    transaction: (fn) => withClient(async (client) => {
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
      }
    }),
  };
}
