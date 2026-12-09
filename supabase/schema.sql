-- =====================================================================
-- Hijri Reminders: database schema
-- Run this whole file once in: Supabase dashboard -> SQL Editor -> New query
-- Each signed-in person only ever sees their own rows (Row Level Security).
-- =====================================================================

-- ---------- Tables ----------

create table if not exists public.user_settings (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  remind_time  text     not null default '09:00'
                 check (remind_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  leads        smallint[] not null default '{0,1}',        -- days before: 0 = on the day
  offset_days  smallint not null default 0 check (offset_days between -1 and 1),
  timezone     text     not null default 'Asia/Kolkata',   -- used to decide "today" and the reminder time
  updated_at   timestamptz not null default now()
);

create table if not exists public.events (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 60),
  type        text not null default 'birthday' check (type in ('birthday', 'anniversary', 'other')),
  h_day       smallint not null check (h_day between 1 and 30),
  h_month     smallint not null check (h_month between 1 and 12),
  h_year      smallint check (h_year between 1 and 1700),   -- optional birth / wedding year
  notes       text not null default '' check (char_length(notes) <= 200),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists events_user_idx on public.events (user_id);

-- One row per phone/browser that agreed to receive push notifications.
create table if not exists public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  user_agent  text,
  created_at  timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);

-- Remembers what was already sent so nobody gets the same reminder twice.
-- Only the server (service role) touches this table.
create table if not exists public.notification_log (
  user_id        uuid not null references auth.users(id) on delete cascade,
  event_id       uuid not null references public.events(id) on delete cascade,
  occurrence_jd  integer  not null,     -- the day the event falls on (day number)
  lead           smallint not null,     -- how many days before it was sent
  sent_at        timestamptz not null default now(),
  primary key (user_id, event_id, occurrence_jd, lead)
);

-- ---------- Keep updated_at fresh ----------

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists events_updated_at on public.events;
create trigger events_updated_at before update on public.events
  for each row execute function public.set_updated_at();

drop trigger if exists user_settings_updated_at on public.user_settings;
create trigger user_settings_updated_at before update on public.user_settings
  for each row execute function public.set_updated_at();

-- ---------- Give every new user a settings row ----------

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.user_settings (user_id) values (new.id) on conflict do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Create settings rows for any users that already exist.
insert into public.user_settings (user_id)
  select id from auth.users on conflict do nothing;

-- ---------- Row Level Security ----------

alter table public.user_settings     enable row level security;
alter table public.events            enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.notification_log  enable row level security;   -- no policies: server only

drop policy if exists "own settings" on public.user_settings;
create policy "own settings" on public.user_settings
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "own events" on public.events;
create policy "own events" on public.events
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "own push subscriptions" on public.push_subscriptions;
create policy "own push subscriptions" on public.push_subscriptions
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- ---------- Permissions ----------

grant usage on schema public to authenticated, service_role;
grant select, insert, update, delete on public.user_settings, public.events, public.push_subscriptions to authenticated;
grant all on public.user_settings, public.events, public.push_subscriptions, public.notification_log to service_role;
