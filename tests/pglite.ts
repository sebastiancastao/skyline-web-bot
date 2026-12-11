import { PGlite } from "@electric-sql/pglite";
import type { BotDb, SqlQuery } from "@/lib/db";

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

const wrap =
  (q: Queryable): SqlQuery =>
  async (text, params) => ({
    rows: (await q.query(text, params)).rows as Array<Record<string, unknown>>,
  });

/** A real Postgres (PGlite, in memory) behind the BotDb interface the store uses. */
export async function pgliteDb(): Promise<{ db: BotDb; pg: PGlite; close: () => Promise<void> }> {
  const pg = await PGlite.create();
  const db: BotDb = {
    query: wrap(pg),
    transaction: (fn) => pg.transaction((tx) => fn(wrap(tx))),
  };
  return { db, pg, close: () => pg.close() };
}
