// An in-memory stand-in for the parts of supabase-js the task store uses:
// from(table).select/insert/update/eq/order/limit/maybeSingle and Storage
// upload/download/remove/createBucket. Every call waits a tick, so two
// concurrent saves interleave the way they can against the real API.

import type { SupabaseClient } from "@supabase/supabase-js";

type Row = Record<string, unknown>;
type Result = { data: unknown; error: { message: string; code?: string; statusCode?: string } | null; status: number };

export type FakeSupabase = {
  client: SupabaseClient;
  tables: Map<string, Row[]>;
  buckets: Map<string, { options: unknown; files: Map<string, Buffer> }>;
};

export function fakeSupabase(opts: { missingTable?: boolean; failInsert?: boolean } = {}): FakeSupabase {
  const tables = new Map<string, Row[]>();
  const buckets: FakeSupabase["buckets"] = new Map();
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  function from(table: string) {
    let op: "select" | "insert" | "update" = "select";
    let columns = "*";
    let values: Row = {};
    let returning = false;
    let single = false;
    let limit: number | undefined;
    let order: { column: string; ascending: boolean } | undefined;
    const filters: Array<[string, unknown]> = [];

    async function run(): Promise<Result> {
      await tick();
      if (opts.missingTable) {
        return {
          data: null,
          error: { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` },
          status: 404,
        };
      }
      if (!tables.has(table)) tables.set(table, []);
      const rows = tables.get(table)!;
      const matches = (row: Row) => filters.every(([column, value]) => row[column] === value);
      const pick = (row: Row): Row =>
        columns === "*"
          ? structuredClone(row)
          : Object.fromEntries(columns.split(",").map((c) => [c.trim(), structuredClone(row[c.trim()])]));

      if (op === "insert") {
        if (opts.failInsert) return { data: null, error: { code: "XX000", message: "insert failed" }, status: 500 };
        if (rows.some((row) => row.id === values.id)) {
          return { data: null, error: { code: "23505", message: "duplicate key value" }, status: 409 };
        }
        rows.push(structuredClone(values));
        return { data: null, error: null, status: 201 };
      }
      if (op === "update") {
        const hit = rows.filter(matches);
        for (const row of hit) Object.assign(row, structuredClone(values));
        return { data: returning ? hit.map(pick) : null, error: null, status: 200 };
      }
      let out = rows.filter(matches);
      if (order) {
        const { column, ascending } = order;
        out = [...out].sort((a, b) => String(a[column]).localeCompare(String(b[column])) * (ascending ? 1 : -1));
      }
      if (limit !== undefined) out = out.slice(0, limit);
      const data = out.map(pick);
      return { data: single ? (data[0] ?? null) : data, error: null, status: 200 };
    }

    const builder = {
      select(cols = "*") {
        columns = cols;
        if (op !== "select") returning = true;
        return builder;
      },
      insert(row: Row) {
        op = "insert";
        values = row;
        return builder;
      },
      update(row: Row) {
        op = "update";
        values = row;
        return builder;
      },
      eq(column: string, value: unknown) {
        filters.push([column, value]);
        return builder;
      },
      order(column: string, options?: { ascending?: boolean }) {
        order = { column, ascending: options?.ascending ?? true };
        return builder;
      },
      limit(n: number) {
        limit = n;
        return builder;
      },
      maybeSingle() {
        single = true;
        return builder;
      },
      then<T>(resolve: (r: Result) => T, reject?: (e: unknown) => T) {
        return run().then(resolve, reject);
      },
    };
    return builder;
  }

  const storage = {
    async createBucket(id: string, options: unknown) {
      if (buckets.has(id)) return { data: null, error: { message: "The resource already exists" } };
      buckets.set(id, { options, files: new Map() });
      return { data: { name: id }, error: null };
    },
    from(bucket: string) {
      return {
        async upload(path: string, body: Buffer) {
          await tick();
          const b = buckets.get(bucket);
          if (!b) return { data: null, error: { message: "Bucket not found" } };
          if (b.files.has(path)) return { data: null, error: { message: "The resource already exists" } };
          b.files.set(path, Buffer.from(body));
          return { data: { path }, error: null };
        },
        async download(path: string) {
          await tick();
          const file = buckets.get(bucket)?.files.get(path);
          if (!file) return { data: null, error: { message: "Object not found", statusCode: "404" } };
          return { data: new Blob([new Uint8Array(file)]), error: null };
        },
        async remove(paths: string[]) {
          for (const p of paths) buckets.get(bucket)?.files.delete(p);
          return { data: [], error: null };
        },
      };
    },
  };

  return { client: { from, storage } as unknown as SupabaseClient, tables, buckets };
}
