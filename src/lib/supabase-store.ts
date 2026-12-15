// Task store on Supabase over HTTPS: the project URL and the service role
// (secret) key. No PostgreSQL connection string, so nothing depends on the
// pooler address or on IPv6.
//
//   table   public.bot_tasks           one row per task, the task as JSON
//   bucket  portal-bot-files (private)  the tasks' documents
//
//   SUPABASE_URL               https://<ref>.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY  service_role key, or the newer sb_secret_ key
//
// Create the table once with supabase/schema.sql in the SQL editor. The bucket
// is created on the first upload if it's missing.
//
// Two clicks on "Run" can't both start a task: every change re-reads the row
// and saves only if its version hasn't moved, otherwise it reads it again.
//
// Server-only: the service role key bypasses row-level security.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { StoredFile } from "./task-store";
import { TaskError, type PortalTask, type TaskFileInfo } from "./tasks";

export const TASKS_TABLE = "bot_tasks";
export const FILES_BUCKET = "portal-bot-files";
/** Same 25 MB limit as the task store (MAX_TASK_FILE_BYTES). */
const BUCKET_FILE_LIMIT = 25 * 1024 * 1024;
const SAVE_ATTEMPTS = 5;
const SCHEMA_HINT = "Run supabase/schema.sql in the Supabase SQL editor.";

export type SupabaseSettings = { url: string; key: string };

function jwtRole(key: string): string | undefined {
  const payload = key.split(".")[1];
  if (!payload) return undefined;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")).role;
  } catch {
    return undefined;
  }
}

/** The project URL and server key from the environment, or undefined when neither is set. */
export function supabaseSettings(
  env: Record<string, string | undefined> = process.env,
): SupabaseSettings | undefined {
  const url = (env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL)?.trim();
  const key = (env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY)?.trim();
  if (!url && !key) return undefined;
  if (!url || !key) {
    throw new TaskError("Set both SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.", 503);
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    parsed = new URL("invalid:");
  }
  const local = ["localhost", "127.0.0.1"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !(local && parsed.protocol === "http:")) {
    throw new TaskError("SUPABASE_URL must be the project URL, like https://<ref>.supabase.co.", 503);
  }
  if (key.startsWith("sb_publishable_") || jwtRole(key) === "anon") {
    throw new TaskError(
      "SUPABASE_SERVICE_ROLE_KEY holds the public (anon) key. Use the service_role or secret key from Project Settings → API Keys.",
      503,
    );
  }
  // Pasted REST URLs (…/rest/v1/) still work: only the origin is used.
  return { url: parsed.origin, key };
}

// One client per server instance, reused across requests.
const globalClients = globalThis as unknown as { __botSupabase?: Map<string, SupabaseClient> };

export function supabaseClient({ url, key }: SupabaseSettings): SupabaseClient {
  const clients = (globalClients.__botSupabase ??= new Map());
  const id = `${url} ${key}`;
  let client = clients.get(id);
  if (!client) {
    client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    clients.set(id, client);
  }
  return client;
}

type ApiError = { message: string; code?: string };

function tableError(error: ApiError, status?: number): TaskError {
  console.error("Supabase task table error:", error.code ?? status, error.message);
  if (error.code === "PGRST205" || error.code === "42P01") {
    return new TaskError(`The bot_tasks table doesn't exist in Supabase yet. ${SCHEMA_HINT}`, 503);
  }
  if (error.code === "42703" || error.code === "PGRST204") {
    return new TaskError(`The bot_tasks table is missing a column. ${SCHEMA_HINT}`, 503);
  }
  if (status === 401 || status === 403 || error.code === "42501" || /api key|jwt/i.test(error.message)) {
    return new TaskError(
      "Supabase rejected the key. Set SUPABASE_SERVICE_ROLE_KEY to the project's service_role (secret) key.",
      503,
    );
  }
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|network/i.test(error.message)) {
    return new TaskError("Couldn't reach Supabase. Check SUPABASE_URL.", 503);
  }
  return new TaskError(`Supabase error: ${error.message}`, 503);
}

function storageError(error: ApiError): TaskError {
  console.error("Supabase storage error:", error.message);
  if (/api key|jwt|unauthorized|signature/i.test(error.message)) {
    return new TaskError(
      "Supabase Storage rejected the key. Set SUPABASE_SERVICE_ROLE_KEY to the project's service_role (secret) key.",
      503,
    );
  }
  return new TaskError(`Supabase Storage error: ${error.message}`, 503);
}

function notFound(error: ApiError & { statusCode?: string; status?: number }): boolean {
  return error.statusCode === "404" || error.status === 404 || /not found/i.test(error.message);
}

async function upload(sb: SupabaseClient, info: TaskFileInfo, bytes: Buffer) {
  const put = () =>
    sb.storage.from(FILES_BUCKET).upload(info.id, bytes, { contentType: info.contentType, upsert: false });
  let { error } = await put();
  if (error && /bucket not found/i.test(error.message)) {
    const made = await sb.storage.createBucket(FILES_BUCKET, { public: false, fileSizeLimit: BUCKET_FILE_LIMIT });
    if (made.error && !/already exists/i.test(made.error.message)) throw storageError(made.error);
    ({ error } = await put());
  }
  if (error) throw storageError(error);
}

export type SupabaseTaskStore = ReturnType<typeof supabaseTaskStore>;

export function supabaseTaskStore(sb: SupabaseClient) {
  return {
    async list(limit: number): Promise<PortalTask[]> {
      const { data, error, status } = await sb
        .from(TASKS_TABLE)
        .select("data")
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw tableError(error, status);
      return (data ?? []).map((row) => row.data as PortalTask);
    },

    async get(id: string): Promise<PortalTask | undefined> {
      const { data, error, status } = await sb.from(TASKS_TABLE).select("data").eq("id", id).maybeSingle();
      if (error) throw tableError(error, status);
      return data ? (data.data as PortalTask) : undefined;
    },

    async create(task: PortalTask, file?: { bytes: Buffer }): Promise<void> {
      if (file && task.file) await upload(sb, task.file, file.bytes);
      const { error, status } = await sb.from(TASKS_TABLE).insert({
        id: task.id,
        data: task,
        version: 0,
        created_at: task.createdAt,
        updated_at: task.createdAt,
      });
      if (error) {
        // Don't leave an orphaned document behind.
        if (task.file) await sb.storage.from(FILES_BUCKET).remove([task.file.id]);
        throw tableError(error, status);
      }
    },

    async update(id: string, change: (task: PortalTask) => PortalTask): Promise<PortalTask> {
      for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
        const read = await sb.from(TASKS_TABLE).select("data, version").eq("id", id).maybeSingle();
        if (read.error) throw tableError(read.error, read.status);
        if (!read.data) throw new TaskError("Task not found.", 404);
        const version = Number(read.data.version);
        const next = change(read.data.data as PortalTask);
        const saved = await sb
          .from(TASKS_TABLE)
          .update({ data: next, version: version + 1, updated_at: new Date().toISOString() })
          .eq("id", id)
          .eq("version", version)
          .select("id");
        if (saved.error) throw tableError(saved.error, saved.status);
        if (saved.data?.length) return next;
        // Someone else saved in between: read it again and re-check the step.
      }
      throw new TaskError("This task kept changing while saving. Refresh and try again.", 409);
    },

    async getFile(info: TaskFileInfo): Promise<StoredFile | undefined> {
      const { data, error } = await sb.storage.from(FILES_BUCKET).download(info.id);
      if (error) {
        if (notFound(error)) return undefined;
        throw storageError(error);
      }
      return { ...info, bytes: Buffer.from(await data.arrayBuffer()) };
    },
  };
}
