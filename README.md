# Skyline portal bot

A bot hosted by Skyline that does the portal work for an order: **upload
documents (BOL, POD...) to a customer's portal, or accept or dispute an order
there.** Brett's brief (Teams, 2026-12-07/08): "a self hosted web bot that can
access our order data and function within customer portals", for "uploading
documents to customer portals or using them to accept or dispute orders. Some
customers require BOLs to be uploaded."

Nothing happens without a person: dispatch creates a task, someone checks and
approves it, and only then can it be run.

```
waiting for approval -> approved -> running -> done
                                            -> failed -> approved (try again)
```

## What works now

- **Tasks** on the page (`/`): portal, action, Xcelerator order id and/or the
  customer's reference, document type and file, dispute reason, notes. Each
  task keeps its history and the result of its last run.
- **Xcelerator connector (live):** attaches the document to the order in
  Skyline's Xcelerator, where the customer's logins see it too. Same code as
  the Query Brain's web agent (`src/lib/order-documents.ts`).
- **Practice connector:** walks through any task without signing in anywhere,
  to try the flow.
- `GET /api/xcelerator/documents?login=&order=` lists the documents already on
  an order.

## Still to build (needs Brett)

Customer portal connectors. For each portal: which customer, what gets
uploaded or accepted/disputed there, and a login for the bot. Then copy
`src/lib/portals/practice.ts`, do the work in `run()` (Playwright for portals
without an API), and add it to `src/lib/portals/index.ts`.

## Configuration

The app and its API are public. Anyone with the URL can use the task controls
and access task data and attached documents.

### Supabase (project URL + service role key)

The task store talks to Supabase over HTTPS, so there is no database
connection string to get right.

1. In the Supabase dashboard, open **SQL Editor**, paste
   [`supabase/schema.sql`](supabase/schema.sql) and run it once. It creates
   the `bot_tasks` table (row-level security on, closed to the public roles)
   and the private `portal-bot-files` Storage bucket for the documents. It is
   safe to run again.
2. In **Project Settings → API Keys**, copy the project URL and the
   `service_role` key (or a `sb_secret_…` key). Never the `anon` /
   `sb_publishable_…` key: the app refuses it.
3. In Vercel, set them as **Production** secrets `SUPABASE_URL` and
   `SUPABASE_SERVICE_ROLE_KEY`, then redeploy. They take precedence over any
   database URL below, so a broken `SUPABASE_DB_URL` no longer matters (it can
   be deleted).
4. Check that `GET /api/tasks` returns HTTP 200 and a `tasks` array.

The service role key bypasses row-level security: it stays on the server and
out of logs and source control.

### Alternative: a PostgreSQL connection string

Without the two settings above, the app connects to PostgreSQL directly when
`SUPABASE_DB_URL` (or `BOT_DATABASE_URL`, `POSTGRES_URL`, `DATABASE_URL`) is
set. On Vercel this must be Supabase's **Transaction pooler** URI from
**Connect** (port 6543), with the URL-encoded password in place of the
placeholder: the direct `db.<ref>.supabase.co` host needs IPv6, which Vercel
doesn't have. That backend creates `bot_tasks` and `bot_task_files` itself on
first use.

Locally, with neither, tasks go to `./data` (or `BOT_DATA_DIR`). Copy
`.env.example` to `.env.local` to use Supabase locally too.

| Variable | Purpose |
| --- | --- |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | Supabase project URL and service role (secret) key, server-only. `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SECRET_KEY` (from Vercel's Supabase integration) are accepted too. Preferred on Vercel. |
| `SUPABASE_DB_URL` | Alternative PostgreSQL connection (Transaction pooler URI). If unset, `BOT_DATABASE_URL`, `POSTGRES_URL`, or `DATABASE_URL`, in that order. |
| `XCELERATOR_PORTAL_BASE_URL` | Default `https://skylinecourierlogistics.com/Xcelerator`. |
| `XCELERATOR_CALLER_N_USERNAME` / `_PASSWORD` / `_NAME` | Xcelerator logins (N = 1, 2, ...), same as the Query Brain. A task picks one by name. |

## Development

```
npm run dev     # http://localhost:3000
npm test        # vitest: rules, store (files, in-memory PostgreSQL, stand-in Supabase), runner
npm run build
```
