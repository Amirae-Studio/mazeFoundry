-- Maze Foundry · profiles + community library schema
-- Run AFTER schema.sql, in the Supabase SQL editor.

-- ── profiles ────────────────────────────────────────────────────────────────
-- Public mirror of auth.users. Needed because auth.users is not readable from
-- the browser, but community cards must show other users' names/avatars.
create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  avatar_url   text,
  created_at   timestamptz not null default now()
);
alter table public.profiles enable row level security;

create policy "profiles are readable by everyone"
  on public.profiles for select using (true);

create policy "users update own profile"
  on public.profiles for update using (auth.uid() = id);

-- auto-create a profile on signup (copies the Google name/avatar)
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name, avatar_url)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- backfill profiles for anyone who signed up before this trigger existed
insert into public.profiles (id, display_name, avatar_url)
select
  id,
  coalesce(raw_user_meta_data ->> 'full_name', split_part(email, '@', 1)),
  raw_user_meta_data ->> 'avatar_url'
from auth.users
on conflict (id) do nothing;

-- ── mazes (each save = one snapshot in the user's history) ──────────────────
create table public.mazes (
  id          uuid primary key default gen_random_uuid(),
  owner       uuid not null references public.profiles (id) on delete cascade,
  title       text not null default 'Untitled maze',
  data        jsonb not null,          -- { cols, rows, tiles, params, colors }
  thumbnail   text,                    -- small JPEG data URL rendered client-side
  is_public   boolean not null default false,
  likes_count integer not null default 0,
  created_at  timestamptz not null default now()
);
alter table public.mazes enable row level security;

create policy "read public or own mazes"
  on public.mazes for select using (is_public or auth.uid() = owner);

create policy "insert own mazes"
  on public.mazes for insert with check (auth.uid() = owner);

create policy "update own mazes"
  on public.mazes for update using (auth.uid() = owner);

create policy "delete own mazes"
  on public.mazes for delete using (auth.uid() = owner);

create index mazes_public_recent on public.mazes (created_at desc) where is_public;
create index mazes_by_owner on public.mazes (owner, created_at desc);

-- ── likes ───────────────────────────────────────────────────────────────────
create table public.maze_likes (
  user_id    uuid not null references public.profiles (id) on delete cascade,
  maze_id    uuid not null references public.mazes (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, maze_id)
);
alter table public.maze_likes enable row level security;

create policy "read own likes"
  on public.maze_likes for select using (auth.uid() = user_id);

create policy "like"
  on public.maze_likes for insert with check (auth.uid() = user_id);

create policy "unlike"
  on public.maze_likes for delete using (auth.uid() = user_id);

-- keep mazes.likes_count in sync
create or replace function public.bump_likes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    update mazes set likes_count = likes_count + 1 where id = new.maze_id;
    return new;
  else
    update mazes set likes_count = greatest(likes_count - 1, 0) where id = old.maze_id;
    return old;
  end if;
end;
$$;

create trigger on_maze_like
  after insert or delete on public.maze_likes
  for each row execute function public.bump_likes();
