-- Skyline portal bot: one-time setup for SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY.
-- Run it in the Supabase dashboard: SQL Editor > New query > paste > Run.
-- Safe to run again.

-- One row per task; the task itself is the JSON in "data".
-- "version" goes up on every change, so two saves can't overwrite each other.
create table if not exists public.bot_tasks (
  id text primary key,
  data jsonb not null,
  version integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- For a table made earlier (e.g. by the PostgreSQL connection, which had no
-- version): add whatever is missing.
alter table public.bot_tasks
  add column if not exists version integer not null default 0,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();

create index if not exists bot_tasks_created_idx on public.bot_tasks (created_at desc);

-- Only the server (service role key) reads or writes tasks. No policies on
-- purpose: the public (anon) key and signed-in users get nothing.
alter table public.bot_tasks enable row level security;
revoke all on table public.bot_tasks from anon, authenticated;

-- Private bucket for the tasks' documents (25 MB each, like Xcelerator).
-- The app also creates it on the first upload if it's missing.
insert into storage.buckets (id, name, public, file_size_limit)
values ('portal-bot-files', 'portal-bot-files', false, 26214400)
on conflict (id) do nothing;
