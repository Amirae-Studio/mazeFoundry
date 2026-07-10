-- Maze Foundry · access-code gating schema
-- Paste this whole file into the Supabase SQL editor and run it once.

-- ── access codes ────────────────────────────────────────────────────────────
-- You create these (one per MakerWorld supporter). Clients can NOT read this
-- table: RLS is enabled with no policies, so codes are never enumerable.
create table public.access_codes (
  code       text primary key,
  note       text,                      -- e.g. the MakerWorld order/user it was issued to
  max_uses   integer not null default 1,
  uses       integer not null default 0,
  created_at timestamptz not null default now()
);
alter table public.access_codes enable row level security;

-- ── redemptions ─────────────────────────────────────────────────────────────
-- One row per user who has unlocked downloads. Users may only read their own.
create table public.redemptions (
  user_id     uuid not null references auth.users (id) on delete cascade,
  code        text not null references public.access_codes (code),
  redeemed_at timestamptz not null default now(),
  primary key (user_id, code)
);
alter table public.redemptions enable row level security;

create policy "users read own redemptions"
  on public.redemptions for select
  using (auth.uid() = user_id);

-- ── redeem RPC ──────────────────────────────────────────────────────────────
-- The only way a client can touch access_codes. SECURITY DEFINER so it can
-- validate + burn a code that the caller cannot read directly.
create or replace function public.redeem_access_code(p_code text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code access_codes%rowtype;
begin
  if auth.uid() is null then
    return 'not_signed_in';
  end if;

  if exists (select 1 from redemptions where user_id = auth.uid()) then
    return 'already_unlocked';
  end if;

  select * into v_code
  from access_codes
  where code = upper(trim(p_code))
  for update;

  if not found then
    return 'invalid';
  end if;

  if v_code.uses >= v_code.max_uses then
    return 'exhausted';
  end if;

  insert into redemptions (user_id, code) values (auth.uid(), v_code.code);
  update access_codes set uses = uses + 1 where code = v_code.code;
  return 'ok';
end;
$$;

revoke execute on function public.redeem_access_code from anon, public;
grant execute on function public.redeem_access_code to authenticated;

-- ── issuing codes (run as needed) ───────────────────────────────────────────
-- insert into public.access_codes (code, note) values ('MAZE-7F3K9Q', 'makerworld order #1234');
--
-- batch of 10 random codes:
-- insert into public.access_codes (code)
-- select 'MAZE-' || upper(substr(md5(random()::text), 1, 6)) from generate_series(1, 10);
