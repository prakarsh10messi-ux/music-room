-- Music Room database. Run once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to run again.

create table if not exists public.rooms (
  id          uuid primary key,
  pin         text not null check (pin ~ '^[0-9]{6}$'),
  name        text not null,
  state       jsonb not null default '{}'::jsonb,   -- queue, playback, participants (session tokens are hashed)
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  closed_at   timestamptz
);

-- A PIN can be reused, but never by two open rooms.
create unique index if not exists rooms_open_pin on public.rooms (pin) where closed_at is null;

-- One row per playing phone every 15 seconds, so you can see real-world drift by device type.
create table if not exists public.sync_samples (
  id                 bigint generated always as identity primary key,
  room_id            uuid not null references public.rooms (id) on delete cascade,
  participant_id     uuid not null,
  platform           text not null,
  drift_ms           real not null,
  rtt_ms             real,
  output_latency_ms  real,
  created_at         timestamptz not null default now()
);
create index if not exists sync_samples_room on public.sync_samples (room_id, created_at);

create or replace view public.sync_report with (security_invoker = true) as
select platform,
       count(*)                                                                  as samples,
       round(percentile_cont(0.5)  within group (order by abs(drift_ms))::numeric, 1) as median_drift_ms,
       round(percentile_cont(0.95) within group (order by abs(drift_ms))::numeric, 1) as p95_drift_ms
from public.sync_samples
group by platform;

-- Row level security with no policies: only the server's service-role key can read or write.
alter table public.rooms enable row level security;
alter table public.sync_samples enable row level security;

-- Private bucket for uploads. Phones never talk to it directly; the server checks room membership first.
insert into storage.buckets (id, name, public)
values ('music-room-audio', 'music-room-audio', false)
on conflict (id) do nothing;
