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

When `APP_LOGIN_USERNAME` and `APP_LOGIN_PASSWORD` are both set, every page and
API route asks for that login (the browser shows its own sign-in box). Without
them the app and its API are public: anyone with the URL can use the task
controls and access task data and attached documents.

Connect a Supabase resource to **Production** in Vercel. The Marketplace
integration supplies `POSTGRES_URL`.
[Supabase Marketplace setup](https://supabase.com/docs/guides/integrations/vercel-marketplace)

For a manual connection, copy the **Transaction pooler** URI (port 6543)
from **Connect** in the Supabase dashboard and set it as the
`SUPABASE_DB_URL` secret in Vercel. Redeploy after connecting the database.
The app verifies TLS and creates `bot_tasks` and `bot_task_files` on first use
with row-level security enabled.

Copy `.env.example` to `.env.local` to use a separate Supabase database locally.

| Variable | Purpose |
| --- | --- |
| `APP_LOGIN_USERNAME` / `APP_LOGIN_PASSWORD` | Optional login for the whole app. When unset, the app is open to anyone with its URL, on Vercel too. |
| `SUPABASE_DB_URL` | Server-only PostgreSQL connection for tasks and attached files. If unset, the app uses `BOT_DATABASE_URL`, `POSTGRES_URL`, or `DATABASE_URL` in that order. Vercel requires a database URL. Local development without one uses `./data` (or `BOT_DATA_DIR`). |
| `XCELERATOR_PORTAL_BASE_URL` | Default `https://skylinecourierlogistics.com/Xcelerator`. |
| `XCELERATOR_CALLER_N_USERNAME` / `_PASSWORD` / `_NAME` | Xcelerator logins (N = 1, 2, ...), same as the Query Brain. A task picks one by name. |

## Development

```
npm run dev     # http://localhost:3000
npm test        # vitest: rules, store (files and in-memory PostgreSQL), runner, login
npm run build
```
