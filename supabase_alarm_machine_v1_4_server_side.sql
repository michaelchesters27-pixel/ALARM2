-- XAUUSD Price Alarm Machine Private V1.4
-- Server-side alarm storage/settings for Netlify scheduled functions.
-- Run this once in the Supabase SQL Editor for the alarm/scanner Supabase project.

create extension if not exists pgcrypto;

create table if not exists public.xau_price_alarm_settings (
  id integer primary key default 1,
  enabled boolean not null default true,
  warning_distance numeric not null default 2,
  hit_tolerance numeric not null default 0.20,

  supply_warning boolean not null default false,
  supply_hit boolean not null default false,
  demand_warning boolean not null default false,
  demand_hit boolean not null default false,
  choch_warning boolean not null default false,
  choch_hit boolean not null default false,
  choch_close boolean not null default false,
  bos_warning boolean not null default false,
  bos_hit boolean not null default false,
  bos_close boolean not null default false,
  fib_warning boolean not null default false,
  fib_hit boolean not null default false,

  notify_telegram boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint xau_price_alarm_settings_singleton check (id = 1)
);

insert into public.xau_price_alarm_settings (id)
values (1)
on conflict (id) do nothing;

create table if not exists public.xau_price_alarm_events (
  id uuid primary key default gen_random_uuid(),
  event_key text not null,
  source text not null default 'server_runner',
  alarm_type text not null,
  event_type text not null,
  severity text not null,
  title text not null,
  message text not null,

  level_low numeric,
  level_high numeric,
  level_value numeric,
  live_price numeric,

  scanner_scan_id text,
  scanner_created_at timestamptz,
  payload jsonb,

  status text not null default 'active',
  acknowledged boolean not null default false,
  acknowledged_at timestamptz,
  notified_at timestamptz,
  notify_error text,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  cleared_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists xau_price_alarm_events_status_idx
  on public.xau_price_alarm_events (status, first_seen_at desc);

create index if not exists xau_price_alarm_events_key_status_idx
  on public.xau_price_alarm_events (event_key, status);

create index if not exists xau_price_alarm_events_type_idx
  on public.xau_price_alarm_events (alarm_type, event_type, first_seen_at desc);

create table if not exists public.xau_price_alarm_runtime (
  id integer primary key default 1,
  last_run_at timestamptz,
  last_ok_at timestamptz,
  last_error_at timestamptz,
  last_error text,
  last_price numeric,
  scanner_scan_id text,
  raw jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint xau_price_alarm_runtime_singleton check (id = 1)
);

insert into public.xau_price_alarm_runtime (id)
values (1)
on conflict (id) do nothing;

-- These tables are intended to be accessed by Netlify Functions using SUPABASE_SERVICE_ROLE_KEY.
-- Do not expose the service role key in the browser.
