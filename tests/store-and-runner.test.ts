import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { botDatabaseUrl } from "@/lib/db";
import { connectorFor } from "@/lib/portals";
import type { PortalConnector } from "@/lib/portals/types";
import { runTask } from "@/lib/task-runner";
import {
  createTask,
  getTask,
  getTaskFile,
  listTasks,
  setTaskStoreDatabase,
  setTaskStoreSupabase,
  updateTask,
} from "@/lib/task-store";
import { applyStep } from "@/lib/tasks";
import { fakeSupabase } from "./fake-supabase";
import { pgliteDb } from "./pglite";

const PDF_BYTES = Buffer.from("%PDF-1.4 test bol");

beforeEach(() => {
  for (const key of [
    "SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_SECRET_KEY",
    "SUPABASE_DB_URL",
    "BOT_DATABASE_URL",
    "POSTGRES_URL",
    "DATABASE_URL",
    "VERCEL",
  ]) {
    vi.stubEnv(key, undefined);
  }
});

afterEach(() => vi.unstubAllEnvs());

describe.each(["file", "postgres", "supabase"] as const)("task store on %s", (backend) => {
  let dir: string;
  let pg: Awaited<ReturnType<typeof pgliteDb>> | undefined;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bot-tasks-"));
    process.env.BOT_DATA_DIR = dir;
    if (backend === "postgres") {
      pg = await pgliteDb();
      setTaskStoreDatabase(pg.db);
    }
    if (backend === "supabase") setTaskStoreSupabase(fakeSupabase().client);
  });
  afterEach(async () => {
    setTaskStoreDatabase(undefined);
    setTaskStoreSupabase(undefined);
    await pg?.close();
    pg = undefined;
    delete process.env.BOT_DATA_DIR;
    await rm(dir, { recursive: true, force: true });
  });

  const newUpload = (ref: string, now?: Date) =>
    createTask(
      { portalId: "practice", action: "upload_document", customerReference: ref, documentType: "BOL" },
      { name: "bol.pdf", contentType: "application/pdf", bytes: PDF_BYTES },
      now,
    );

  it("saves a task waiting for approval, with its file", async () => {
    const task = await newUpload("PRO1");
    expect(task.status).toBe("waiting_approval");
    expect(await getTask(task.id)).toEqual(task);
    const file = await getTaskFile(task.file!);
    expect(file?.bytes.equals(PDF_BYTES)).toBe(true);
  });

  it("lists newest first", async () => {
    await newUpload("OLD", new Date("2026-12-10T10:00:00Z"));
    await newUpload("NEW", new Date("2026-12-11T10:00:00Z"));
    expect((await listTasks()).map((t) => t.customerReference)).toEqual(["NEW", "OLD"]);
  });

  it("leaves a task unchanged when a step isn't allowed", async () => {
    const task = await newUpload("PRO1");
    await expect(updateTask(task.id, (t) => applyStep(t, "start", ""))).rejects.toThrow(/waiting for approval/);
    expect((await getTask(task.id))?.status).toBe("waiting_approval");
  });

  it("runs an approved task with the practice portal", async () => {
    const task = await newUpload("PRO1");
    await updateTask(task.id, (t) => applyStep(t, "approve", "Approved."));
    const done = await runTask(task.id);
    expect(done.status).toBe("done");
    expect(done.result?.message).toMatch(/nothing was sent/);
    expect(done.history.some((e) => e.message.includes("Would upload bol.pdf"))).toBe(true);
  });

  it("won't run a task that wasn't approved", async () => {
    const task = await newUpload("PRO1");
    await expect(runTask(task.id)).rejects.toThrow(/waiting for approval/);
  });

  it("starts a task only once when Run is clicked twice", async () => {
    const task = await newUpload("PRO1");
    await updateTask(task.id, (t) => applyStep(t, "approve", ""));
    let runs = 0;
    const slow: PortalConnector = {
      ...connectorFor("practice")!,
      run: async () => {
        runs++;
        await new Promise((r) => setTimeout(r, 50));
        return { ok: true, message: "ok" };
      },
    };
    const results = await Promise.allSettled([runTask(task.id, () => slow), runTask(task.id, () => slow)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(runs).toBe(1);
  });

  it("records a portal error as a failed task", async () => {
    const task = await newUpload("PRO1");
    await updateTask(task.id, (t) => applyStep(t, "approve", ""));
    const broken: PortalConnector = {
      ...connectorFor("practice")!,
      run: async () => {
        throw new Error("Portal login rejected.");
      },
    };
    const failed = await runTask(task.id, () => broken);
    expect(failed.status).toBe("failed");
    expect(failed.result).toMatchObject({ ok: false, message: "Portal login rejected." });
  });

  it("won't run a portal that isn't set up", async () => {
    const task = await newUpload("PRO1");
    await updateTask(task.id, (t) => applyStep(t, "approve", ""));
    const unset: PortalConnector = { ...connectorFor("practice")!, missingSettings: () => ["PORTAL_PASSWORD"] };
    await expect(runTask(task.id, () => unset)).rejects.toThrow(/Set: PORTAL_PASSWORD/);
    expect((await getTask(task.id))?.status).toBe("approved");
  });
});

describe("task store on Vercel", () => {
  it("prefers Supabase while accepting an existing PostgreSQL URL", () => {
    const env = {
      SUPABASE_DB_URL: " postgres://supabase/postgres ",
      BOT_DATABASE_URL: "postgres://existing/bot",
      POSTGRES_URL: "postgres://integration/bot",
    };
    expect(botDatabaseUrl(env)).toBe("postgres://supabase/postgres");
    expect(botDatabaseUrl({ ...env, SUPABASE_DB_URL: " " })).toBe(env.BOT_DATABASE_URL);
    expect(botDatabaseUrl({ POSTGRES_URL: env.POSTGRES_URL })).toBe(env.POSTGRES_URL);
  });

  it("asks for a database instead of writing files", async () => {
    vi.stubEnv("VERCEL", "1");
    await expect(listTasks()).rejects.toThrow(/SUPABASE_DB_URL/);
  });

  it("rejects a Supabase REST URL before opening a database connection", async () => {
    vi.stubEnv("SUPABASE_DB_URL", "https://example.supabase.co/rest/v1/");
    await expect(listTasks()).rejects.toThrow(/Transaction pooler URI/);
  });

  it("keeps task and file rows inaccessible to the anonymous Supabase role", async () => {
    const { pg, db, close } = await pgliteDb();
    setTaskStoreDatabase(db);
    try {
      await createTask(
        { portalId: "practice", action: "upload_document", customerReference: "PRO1", documentType: "BOL" },
        { name: "bol.pdf", contentType: "application/pdf", bytes: PDF_BYTES },
      );
      await pg.exec("CREATE ROLE anon; GRANT SELECT ON bot_tasks, bot_task_files TO anon");
      await pg.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE anon");
        expect((await tx.query("SELECT id FROM bot_tasks")).rows).toEqual([]);
        expect((await tx.query("SELECT id FROM bot_task_files")).rows).toEqual([]);
      });
    } finally {
      setTaskStoreDatabase(undefined);
      await close();
    }
  });
});
