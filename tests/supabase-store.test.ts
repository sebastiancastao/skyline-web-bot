import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FILES_BUCKET, supabaseSettings, TASKS_TABLE } from "@/lib/supabase-store";
import { createTask, listTasks, setTaskStoreSupabase } from "@/lib/task-store";
import { fakeSupabase } from "./fake-supabase";

const PDF = { name: "bol.pdf", contentType: "application/pdf", bytes: Buffer.from("%PDF-1.4 bol") };
const fields = { portalId: "practice", action: "upload_document", customerReference: "PRO1", documentType: "BOL" } as const;

const jwt = (role: string) =>
  ["e30", Buffer.from(JSON.stringify({ role })).toString("base64url"), "sig"].join(".");

afterEach(() => {
  setTaskStoreSupabase(undefined);
  vi.restoreAllMocks();
});

describe("Supabase settings", () => {
  it("is off when neither setting is there", () => {
    expect(supabaseSettings({})).toBeUndefined();
  });

  it("uses the project URL's origin and the server key", () => {
    expect(
      supabaseSettings({ SUPABASE_URL: " https://abc.supabase.co/rest/v1/ ", SUPABASE_SERVICE_ROLE_KEY: jwt("service_role") }),
    ).toEqual({ url: "https://abc.supabase.co", key: jwt("service_role") });
    expect(
      supabaseSettings({ NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_x" }),
    ).toEqual({ url: "https://abc.supabase.co", key: "sb_secret_x" });
  });

  it.each([
    [{ SUPABASE_URL: "https://abc.supabase.co" }, /Set both/],
    [{ SUPABASE_SERVICE_ROLE_KEY: "sb_secret_x" }, /Set both/],
    [{ SUPABASE_URL: "abc.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_x" }, /project URL/],
    [{ SUPABASE_URL: "postgresql://db.abc.supabase.co:5432/postgres", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_x" }, /project URL/],
    [{ SUPABASE_URL: "https://abc.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "sb_publishable_x" }, /public \(anon\) key/],
    [{ SUPABASE_URL: "https://abc.supabase.co", SUPABASE_SERVICE_ROLE_KEY: jwt("anon") }, /public \(anon\) key/],
  ])("rejects %j", (env, message) => {
    expect(() => supabaseSettings(env)).toThrow(message);
  });
});

describe("Supabase task store", () => {
  it("keeps documents in a private bucket it creates when missing", async () => {
    const sb = fakeSupabase();
    setTaskStoreSupabase(sb.client);
    const task = await createTask(fields, PDF);
    const bucket = sb.buckets.get(FILES_BUCKET)!;
    expect(bucket.options).toMatchObject({ public: false });
    expect(bucket.files.get(task.file!.id)?.equals(PDF.bytes)).toBe(true);
    expect(sb.tables.get(TASKS_TABLE)).toMatchObject([{ id: task.id, version: 0, data: { id: task.id } }]);
  });

  it("says to run the setup SQL when the table is missing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    setTaskStoreSupabase(fakeSupabase({ missingTable: true }).client);
    await expect(listTasks()).rejects.toThrow(/supabase\/schema\.sql/);
  });

  it("removes the uploaded document when the task can't be saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const sb = fakeSupabase({ failInsert: true });
    setTaskStoreSupabase(sb.client);
    await expect(createTask(fields, PDF)).rejects.toThrow(/Supabase error/);
    expect(sb.buckets.get(FILES_BUCKET)?.files.size).toBe(0);
  });
});

describe("requests the real supabase-js client sends", () => {
  it("reads, saves with a version check, and uploads to the private bucket", async () => {
    const calls: Array<{ method: string; url: string; prefer: string | null; auth: string | null }> = [];
    const respond = (body: unknown, status = 200) =>
      new Response(body === null ? null : JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      calls.push({ method: req.method, url: url.pathname + url.search, prefer: req.headers.get("prefer"), auth: req.headers.get("apikey") });
      if (url.pathname.startsWith("/storage/")) return respond({ Key: "x", Id: "x" });
      if (req.method === "POST") return respond(null, 201);
      if (req.method === "PATCH") return respond([{ id: "t1" }]);
      if (url.searchParams.get("id")) {
        return respond({ data: { id: "t1", status: "waiting_approval", history: [] }, version: 3 });
      }
      return respond([]);
    });
    const { createClient } = await import("@supabase/supabase-js");
    setTaskStoreSupabase(
      createClient("https://abc.supabase.co", "sb_secret_test", {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch },
      }),
    );
    const { updateTask } = await import("@/lib/task-store");

    expect(await listTasks()).toEqual([]);
    const task = await createTask(fields, PDF);
    await updateTask("t1", (t) => ({ ...t, notes: "checked" }));

    const summary = calls.map((c) => `${c.method} ${decodeURIComponent(c.url)}`);
    expect(summary).toEqual([
      "GET /rest/v1/bot_tasks?select=data&order=created_at.desc&limit=200",
      `POST /storage/v1/object/${FILES_BUCKET}/${task.file!.id}`,
      "POST /rest/v1/bot_tasks",
      "GET /rest/v1/bot_tasks?select=data,version&id=eq.t1",
      "PATCH /rest/v1/bot_tasks?id=eq.t1&version=eq.3&select=id",
    ]);
    expect(calls.every((c) => c.auth === "sb_secret_test")).toBe(true);
    expect(calls[4].prefer).toMatch(/return=representation/);
  });
});

describe("supabase/schema.sql", () => {
  it("runs twice on Postgres and leaves the table closed to the public roles", async () => {
    const pg = await PGlite.create();
    try {
      // What a Supabase project already has: the API roles and Storage's bucket table.
      await pg.exec(`
        CREATE ROLE anon; CREATE ROLE authenticated;
        CREATE SCHEMA storage;
        CREATE TABLE storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean, file_size_limit bigint);
        CREATE TABLE public.bot_tasks (id text PRIMARY KEY, data jsonb NOT NULL);
        GRANT ALL ON public.bot_tasks TO anon, authenticated;
      `);
      const sql = await readFile("supabase/schema.sql", "utf8");
      await pg.exec(sql);
      await pg.exec(sql);

      const columns = await pg.query<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'bot_tasks' ORDER BY column_name",
      );
      expect(columns.rows.map((r) => r.column_name)).toEqual(["created_at", "data", "id", "updated_at", "version"]);
      const rls = await pg.query<{ relrowsecurity: boolean }>(
        "SELECT relrowsecurity FROM pg_class WHERE relname = 'bot_tasks'",
      );
      expect(rls.rows[0].relrowsecurity).toBe(true);
      const grants = await pg.query("SELECT 1 FROM information_schema.role_table_grants WHERE table_name = 'bot_tasks' AND grantee IN ('anon', 'authenticated')");
      expect(grants.rows).toEqual([]);
      const bucket = await pg.query("SELECT id, public, file_size_limit FROM storage.buckets");
      expect(bucket.rows).toEqual([{ id: FILES_BUCKET, public: false, file_size_limit: 26214400 }]);
    } finally {
      await pg.close();
    }
  });
});
