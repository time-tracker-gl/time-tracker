-- rpc Zeiterfassung – Supabase schema
-- Run this once in the Supabase SQL editor (Dashboard → SQL Editor → New query).
-- It creates the tables for projects and bookings (segments) and locks them down
-- with Row Level Security so each user can only see and change their own rows.

-- ============================ projects ============================
create table if not exists public.projects (
  id         text primary key,                       -- client-generated id
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  code       text not null,
  name       text not null,
  color      text not null,
  created_at timestamptz not null default now()
);

create index if not exists projects_user_idx on public.projects (user_id, created_at);

-- Projects are grouped into categories and manually ordered in the maintenance view.
alter table public.projects add column if not exists category text not null default 'projekt';
alter table public.projects add column if not exists sort integer not null default 0;
-- Soft-delete: removed projects stay in the data so the Reporting keeps history.
alter table public.projects add column if not exists archived boolean not null default false;

alter table public.projects enable row level security;

drop policy if exists "projects are owned" on public.projects;
create policy "projects are owned"
  on public.projects
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ============================ segments ============================
create table if not exists public.segments (
  id         text primary key,                       -- client-generated id
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  pid        text not null references public.projects (id) on delete cascade,
  day        date not null default current_date,     -- the day this booking belongs to
  start_min  integer not null,                       -- minutes since midnight
  end_min    integer not null,
  activity   text not null default '',
  planned_end integer,                                  -- planned end (minutes since midnight)
  checklist  jsonb not null default '[]'::jsonb,         -- detail-view sub-activities
  todo_id    text,                                       -- ToDo this booking came from
  created_at timestamptz not null default now()
);

create index if not exists segments_user_day_idx on public.segments (user_id, day);

-- If the segments table already exists from an earlier version, add the columns:
alter table public.segments add column if not exists planned_end integer;
alter table public.segments add column if not exists checklist jsonb not null default '[]'::jsonb;
alter table public.segments add column if not exists todo_id text;

alter table public.segments enable row level security;

drop policy if exists "segments are owned" on public.segments;
create policy "segments are owned"
  on public.segments
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ============================ todos ============================
-- "Daily Tasks": things the user wants to get done today.
create table if not exists public.todos (
  id          text primary key,                       -- client-generated id
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title       text not null,
  description text not null default '',                -- free-text description / details
  category    text not null,                          -- 'projekt' | 'akquise' | 'intern'
  project_id  text references public.projects (id) on delete set null,
  planned_min integer not null default 0,             -- planned duration in minutes
  actual_min  integer,                                 -- actually needed minutes (focus countdown); null = not timed
  completed_at text,                                    -- day the task was completed (YYYY-MM-DD)
  urgency     integer not null default 2,             -- stable option id (0 sofort … 5 später, 6 morgen; order in app code)
  importance  integer not null default 2,             -- 0 (very high) … 4 (very low)
  drawing     text,                                    -- optional hand-drawn sketch (PNG data URL)
  photo       text,                                    -- optional photo (JPEG data URL, downscaled client-side)
  zug         boolean not null default false,          -- can be done "on the train"
  archived    boolean not null default false,          -- hidden from lists after "Erledigt"
  checklist   jsonb not null default '[]'::jsonb,       -- sub-activities (legacy; no longer captured)
  log         jsonb not null default '[]'::jsonb,       -- logged actions [{at, text}], newest first
  initiative_id text,                                    -- Initiative this task belongs to (Ziele 2026); null = not assigned
  today_day   text,                                    -- day (YYYY-MM-DD) the task is on the "Heute" list
  today_sort  integer,                                 -- position within the "Heute" list
  due_date    text,                                    -- optional due date (YYYY-MM-DD); drives the urgency
  due_added   text,                                    -- day the task was last auto-added to "Heute" for being due
  goal        text not null default '',                -- Fokus: what the task should achieve
  deliverable text not null default '',                -- Fokus: planned result object
  customer    text not null default '',                -- Fokus: customer (free text)
  focused_at  text,                                    -- ISO time the task was put in focus (null = not in focus)
  created_at  timestamptz not null default now()
);

-- If the todos table already exists from an earlier version, add the columns:
alter table public.todos add column if not exists drawing text;
alter table public.todos add column if not exists zug boolean not null default false;
alter table public.todos add column if not exists archived boolean not null default false;
alter table public.todos add column if not exists checklist jsonb not null default '[]'::jsonb;
alter table public.todos add column if not exists actual_min integer;
alter table public.todos add column if not exists completed_at text;
alter table public.todos add column if not exists photo text;
alter table public.todos add column if not exists log jsonb not null default '[]'::jsonb;
alter table public.todos add column if not exists initiative_id text;
alter table public.todos add column if not exists today_day text;
alter table public.todos add column if not exists today_sort integer;
alter table public.todos add column if not exists due_date text;
alter table public.todos add column if not exists due_added text;
alter table public.todos add column if not exists goal text not null default '';
alter table public.todos add column if not exists deliverable text not null default '';
alter table public.todos add column if not exists customer text not null default '';
alter table public.todos add column if not exists focused_at text;
alter table public.todos add column if not exists description text not null default '';

create index if not exists todos_user_idx on public.todos (user_id, created_at);

alter table public.todos enable row level security;

drop policy if exists "todos are owned" on public.todos;
create policy "todos are owned"
  on public.todos
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ============================ initiatives ============================
-- "Ziele 2026": user-created initiatives that contribute to one of the fixed
-- 2026 goals (goal_id references the hardcoded ids in src/goals.ts).
create table if not exists public.initiatives (
  id          text primary key,                       -- client-generated id
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  goal_id     text not null,                          -- 2026 goal id (see src/goals.ts)
  name        text not null,
  description text not null default '',
  priority    text not null default 'medium',         -- 'high' | 'medium' | 'low'
  sort        integer not null default 0,             -- manual order within its goal
  archived    boolean not null default false,         -- soft-deleted, history kept
  created_at  timestamptz not null default now()
);

create index if not exists initiatives_user_idx on public.initiatives (user_id, created_at);

-- If the initiatives table already exists from an earlier version, add the column:
alter table public.initiatives add column if not exists priority text not null default 'medium';

alter table public.initiatives enable row level security;

drop policy if exists "initiatives are owned" on public.initiatives;
create policy "initiatives are owned"
  on public.initiatives
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ============================ goal_prefs ============================
-- Per-user settings for the fixed 2026 goals (src/goals.ts): the priority that
-- drives sorting and filtering in the goals tab.
create table if not exists public.goal_prefs (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  goal_id    text not null,                           -- 2026 goal id (see src/goals.ts)
  priority   text not null default 'medium',          -- 'high' | 'medium' | 'low'
  created_at timestamptz not null default now(),
  primary key (user_id, goal_id)
);

alter table public.goal_prefs enable row level security;

drop policy if exists "goal_prefs are owned" on public.goal_prefs;
create policy "goal_prefs are owned"
  on public.goal_prefs
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ============================ ai_inbox ============================
-- "AI-Import": tasks proposed by an AI (meinGPT via the MCP server, or a
-- pasted JSON block). They wait here until the user takes them over
-- ("Übernehmen" → a real todo) or rejects them; payload is one task in the
-- import format (titel, projekt, faellig_am, …), validated again in the app.
create table if not exists public.ai_inbox (
  id         text primary key default gen_random_uuid()::text,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  source     text not null default '',               -- e.g. 'meinGPT' or 'JSON'
  quelle     text not null default '',               -- origin as stated by the AI (meeting title/date)
  payload    jsonb not null,                         -- one task in the import format
  created_at timestamptz not null default now()
);

create index if not exists ai_inbox_user_idx on public.ai_inbox (user_id, created_at);

alter table public.ai_inbox enable row level security;

drop policy if exists "ai_inbox is owned" on public.ai_inbox;
create policy "ai_inbox is owned"
  on public.ai_inbox
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ============================ api_tokens ============================
-- Personal access keys for the meinGPT MCP server
-- (supabase/functions/taskplanner-mcp). Only a SHA-256 hash of each key is
-- stored; the key itself is shown once in the app and never saved. The Edge
-- Function looks the hash up with the service role and then only touches
-- rows of that user.
create table if not exists public.api_tokens (
  id           text primary key default gen_random_uuid()::text,
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name         text not null default 'meinGPT',
  token_hash   text not null unique,                 -- hex SHA-256 of the key
  token_hint   text not null default '',             -- first characters, for recognising a key
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);

create index if not exists api_tokens_user_idx on public.api_tokens (user_id, created_at);

alter table public.api_tokens enable row level security;

drop policy if exists "api_tokens are owned" on public.api_tokens;
create policy "api_tokens are owned"
  on public.api_tokens
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ============================ realtime ============================
-- Live-Sync zwischen Geräten: die Tabellen in die Realtime-Publication
-- aufnehmen, damit Änderungen sofort an die anderen Sessions gepusht werden.
-- replica identity full sorgt dafür, dass auch DELETE-Events alle Spalten
-- (inkl. user_id) tragen, damit Filter/RLS greifen.
alter table public.todos replica identity full;
alter table public.projects replica identity full;
alter table public.segments replica identity full;
alter table public.initiatives replica identity full;
alter table public.goal_prefs replica identity full;
alter table public.ai_inbox replica identity full;
-- (Idempotent – ein erneutes Hinzufügen zur Publication wird ignoriert.)
do $$ begin
  alter publication supabase_realtime add table public.todos;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.projects;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.segments;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.initiatives;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.goal_prefs;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.ai_inbox;
exception when duplicate_object then null; end $$;
