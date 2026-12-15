// Where portal tasks and their files are kept, in this order of preference:
//
//   Supabase over HTTPS when SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are
//   set (supabase-store.ts): table bot_tasks, documents in Storage.
//   PostgreSQL when a database URL (e.g. SUPABASE_DB_URL) is set:
//     bot_tasks       one row per task, the task as JSON
//     bot_task_files  the uploaded files, as bytes
//   Otherwise a folder (BOT_DATA_DIR, default ./data): tasks.json + files/.
//   On Vercel there is no usable folder, so Supabase or a database is required.
//
// Every change to a task goes through updateTask, which holds a lock on that
// task (a version check in Supabase, a row lock in Postgres, a queue in the
// file backend) so two clicks on "Run" can't both start it.
//
// Server-only.

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { botDatabaseUrl, pgDatabase, type BotDb, type SqlQuery } from "./db";
import { supabaseClient, supabaseSettings, supabaseTaskStore, type SupabaseTaskStore } from "./supabase-store";
import { TaskError, type PortalTask, type TaskFileInfo } from "./tasks";

export type StoredFile = TaskFileInfo & { bytes: Buffer };

/** Largest file a task may carry (the Xcelerator portal's own limit). */
export const MAX_TASK_FILE_BYTES = 25 * 1024 * 1024;

// --- Backend choice -----------------------------------------------------------

let override: BotDb | undefined;
let ensured: Promise<void> | undefined;

/** Tests: use this database (or, with undefined, go back to the environment). */
export function setTaskStoreDatabase(db: BotDb | undefined) {
  override = db;
  ensured = undefined;
}

let supabaseOverride: SupabaseClient | undefined;

/** Tests: use this Supabase client (or, with undefined, go back to the environment). */
export function setTaskStoreSupabase(client: SupabaseClient | undefined) {
  supabaseOverride = client;
}

function supabaseStore(): SupabaseTaskStore | undefined {
  if (supabaseOverride) return supabaseTaskStore(supabaseOverride);
  if (override) return undefined; // a test database is plugged in
  const settings = supabaseSettings();
  return settings && supabaseTaskStore(supabaseClient(settings));
}

function database(): BotDb | undefined {
  if (override) return override;
  const url = botDatabaseUrl();
  if (url) return pgDatabase(url);
  if (process.env.VERCEL) {
    throw new Error(
      "The task store needs Supabase on Vercel: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_DB_URL).",
    );
  }
  return undefined;
}

function ensureTables(db: BotDb): Promise<void> {
  ensured ??= db
    .transaction(async (q) => {
      await q("SELECT pg_advisory_xact_lock(hashtext('bot-tasks-schema'))");
      await q(`CREATE TABLE IF NOT EXISTS bot_tasks (
        id text PRIMARY KEY,
        data jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
      await q("CREATE INDEX IF NOT EXISTS bot_tasks_created_idx ON bot_tasks (created_at DESC)");
      await q(`CREATE TABLE IF NOT EXISTS bot_task_files (
        id text PRIMARY KEY,
        name text NOT NULL,
        content_type text NOT NULL,
        bytes bytea NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
      // Supabase's Data API can access the public schema. Only the table owner
      // should read or write these rows through the server connection.
      await q("ALTER TABLE bot_tasks ENABLE ROW LEVEL SECURITY");
      await q("ALTER TABLE bot_task_files ENABLE ROW LEVEL SECURITY");
    })
    .catch((err) => {
      ensured = undefined;
      throw err;
    });
  return ensured;
}

function rowTask(row: Record<string, unknown>): PortalTask {
  const data = row.data;
  return (typeof data === "string" ? JSON.parse(data) : data) as PortalTask;
}

// --- File backend ---------------------------------------------------------------

function dataDir(): string {
  return process.env.BOT_DATA_DIR || join(/*turbopackIgnore: true*/ process.cwd(), "data");
}

const tasksPath = () => join(/*turbopackIgnore: true*/ dataDir(), "tasks.json");
const filePath = (id: string) => join(/*turbopackIgnore: true*/ dataDir(), "files", id);

async function readTasks(): Promise<PortalTask[]> {
  let raw: string;
  try {
    raw = await readFile(/*turbopackIgnore: true*/ tasksPath(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error(`${tasksPath()} is not a task list; fix or move it.`);
  return parsed as PortalTask[];
}

async function writeTasks(tasks: PortalTask[]) {
  await mkdir(/*turbopackIgnore: true*/ dataDir(), { recursive: true });
  const tmp = `${tasksPath()}.${process.pid}.tmp`;
  await writeFile(/*turbopackIgnore: true*/ tmp, JSON.stringify(tasks, null, 2), "utf8");
  await rename(/*turbopackIgnore: true*/ tmp, tasksPath());
}

// One change at a time in this process.
let fileQueue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = fileQueue.then(fn, fn);
  fileQueue = run.catch(() => undefined);
  return run;
}

// --- Public API -----------------------------------------------------------------

/** All tasks, newest first. */
export async function listTasks(limit = 200): Promise<PortalTask[]> {
  const sb = supabaseStore();
  if (sb) return sb.list(limit);
  const db = database();
  if (db) {
    await ensureTables(db);
    const { rows } = await db.query("SELECT data FROM bot_tasks ORDER BY created_at DESC LIMIT $1", [limit]);
    return rows.map(rowTask);
  }
  const tasks = await readTasks();
  return [...tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
}

export async function getTask(id: string): Promise<PortalTask | undefined> {
  const sb = supabaseStore();
  if (sb) return sb.get(id);
  const db = database();
  if (db) {
    await ensureTables(db);
    const { rows } = await db.query("SELECT data FROM bot_tasks WHERE id = $1", [id]);
    return rows[0] ? rowTask(rows[0]) : undefined;
  }
  return (await readTasks()).find((t) => t.id === id);
}

/** Saves a new task, and its file when there is one. */
export async function createTask(
  fields: Omit<PortalTask, "id" | "createdAt" | "updatedAt" | "status" | "history" | "file" | "result">,
  file?: { name: string; contentType: string; bytes: Buffer },
  now = new Date(),
): Promise<PortalTask> {
  if (file && file.bytes.length > MAX_TASK_FILE_BYTES) {
    throw new TaskError("Files can be at most 25 MB.", 413);
  }
  const at = now.toISOString();
  const fileInfo: TaskFileInfo | undefined = file && {
    id: randomUUID(),
    name: file.name,
    contentType: file.contentType,
    size: file.bytes.length,
  };
  const task: PortalTask = {
    ...fields,
    id: randomUUID(),
    createdAt: at,
    updatedAt: at,
    status: "waiting_approval",
    file: fileInfo,
    history: [{ at, status: "waiting_approval", message: "Created." }],
  };

  const sb = supabaseStore();
  if (sb) {
    await sb.create(task, file);
    return task;
  }

  const db = database();
  if (db) {
    await ensureTables(db);
    await db.transaction(async (q) => {
      if (file && fileInfo) {
        await q("INSERT INTO bot_task_files (id, name, content_type, bytes) VALUES ($1, $2, $3, $4)", [
          fileInfo.id,
          fileInfo.name,
          fileInfo.contentType,
          file.bytes,
        ]);
      }
      await q("INSERT INTO bot_tasks (id, data, created_at, updated_at) VALUES ($1, $2::jsonb, $3, $3)", [
        task.id,
        JSON.stringify(task),
        at,
      ]);
    });
    return task;
  }

  return serial(async () => {
    if (file && fileInfo) {
      await mkdir(/*turbopackIgnore: true*/ join(dataDir(), "files"), { recursive: true });
      await writeFile(/*turbopackIgnore: true*/ filePath(fileInfo.id), file.bytes);
    }
    await writeTasks([...(await readTasks()), task]);
    return task;
  });
}

/**
 * Changes one task under a lock: `change` gets the current task and returns
 * the new one, or throws to leave it as it was.
 */
export async function updateTask(id: string, change: (task: PortalTask) => PortalTask): Promise<PortalTask> {
  const sb = supabaseStore();
  if (sb) return sb.update(id, change);
  const db = database();
  if (db) {
    await ensureTables(db);
    return db.transaction(async (q: SqlQuery) => {
      const { rows } = await q("SELECT data FROM bot_tasks WHERE id = $1 FOR UPDATE", [id]);
      if (!rows[0]) throw new TaskError("Task not found.", 404);
      const next = change(rowTask(rows[0]));
      await q("UPDATE bot_tasks SET data = $2::jsonb, updated_at = now() WHERE id = $1", [id, JSON.stringify(next)]);
      return next;
    });
  }
  return serial(async () => {
    const tasks = await readTasks();
    const i = tasks.findIndex((t) => t.id === id);
    if (i < 0) throw new TaskError("Task not found.", 404);
    const next = change(tasks[i]);
    tasks[i] = next;
    await writeTasks(tasks);
    return next;
  });
}

export async function getTaskFile(info: TaskFileInfo): Promise<StoredFile | undefined> {
  const sb = supabaseStore();
  if (sb) return sb.getFile(info);
  const db = database();
  if (db) {
    await ensureTables(db);
    const { rows } = await db.query("SELECT bytes FROM bot_task_files WHERE id = $1", [info.id]);
    const bytes = rows[0]?.bytes;
    if (!bytes) return undefined;
    return { ...info, bytes: Buffer.from(bytes as Uint8Array) };
  }
  try {
    return { ...info, bytes: await readFile(/*turbopackIgnore: true*/ filePath(info.id)) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}
