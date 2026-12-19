-- 電費每日紀錄 (Daily Electricity & Gas Record)
-- Initial schema, RLS policies, share-token RPCs, and private Storage bucket

create extension if not exists pgcrypto;

-- 1. Tables
create table if not exists public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null default '我嘅屋企',
  share_token text not null unique default encode(gen_random_bytes(24), 'hex'),
  created_at timestamptz not null default now()
);

create table if not exists public.electricity_records (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  date date not null,
  usage_kwh numeric(12, 4),
  meter_reading_kwh numeric(12, 4),
  total_cost_pence integer,
  standing_charge_pence integer,
  note text,
  source text not null default 'manual' check (source in ('manual', 'csv', 'photo')),
  photo_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, date)
);

create table if not exists public.gas_records (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  date date not null,
  usage_kwh numeric(12, 4),
  usage_m3 numeric(12, 4),
  meter_reading_m3 numeric(12, 4),
  total_cost_pence integer,
  standing_charge_pence integer,
  note text,
  source text not null default 'manual' check (source in ('manual', 'csv', 'photo')),
  photo_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, date)
);

create table if not exists public.settings (
  household_id uuid primary key references public.households(id) on delete cascade,
  electricity_tariffs jsonb not null default '[
    {"start_date": "2026-09-08", "end_date": "2026-09-30", "unit_rate_p": 26.811, "standing_charge_p": 60.31},
    {"start_date": "2026-10-01", "end_date": null, "unit_rate_p": 28.391, "standing_charge_p": 61.18}
  ]'::jsonb,
  gas_unit_rate_p numeric(10, 4),
  gas_standing_charge_p numeric(10, 4),
  gas_m3_to_kwh_factor numeric(10, 4),
  smart_meter_start_date date not null default '2026-10-22',
  updated_at timestamptz not null default now()
);

create index if not exists idx_electricity_records_household_date
  on public.electricity_records (household_id, date desc);

create index if not exists idx_gas_records_household_date
  on public.gas_records (household_id, date desc);

-- updated_at trigger
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_electricity_records_updated_at on public.electricity_records;
create trigger trg_electricity_records_updated_at
  before update on public.electricity_records
  for each row execute function public.set_updated_at();

drop trigger if exists trg_gas_records_updated_at on public.gas_records;
create trigger trg_gas_records_updated_at
  before update on public.gas_records
  for each row execute function public.set_updated_at();

drop trigger if exists trg_settings_updated_at on public.settings;
create trigger trg_settings_updated_at
  before update on public.settings
  for each row execute function public.set_updated_at();

-- 2. Enable RLS on all tables (no open public listing policies)
alter table public.households enable row level security;
alter table public.electricity_records enable row level security;
alter table public.gas_records enable row level security;
alter table public.settings enable row level security;

-- Helper: resolve household_id from share_token header (used by Storage policies)
create or replace function public.current_share_household_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select h.id
  from public.households h
  where h.share_token = coalesce(
    (nullif(current_setting('request.headers', true), '')::jsonb)->>'x-share-token',
    ''
  )
  limit 1;
$$;

-- 3. Share-token gated RPC functions
create or replace function public.keepalive_ping()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('ok', true, 'ts', now());
$$;

create or replace function public.create_household(p_name text default '我嘅屋企')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_household public.households;
  v_settings public.settings;
begin
  insert into public.households (name)
  values (coalesce(nullif(trim(p_name), ''), '我嘅屋企'))
  returning * into v_household;

  insert into public.settings (household_id)
  values (v_household.id)
  returning * into v_settings;

  return jsonb_build_object(
    'household', to_jsonb(v_household),
    'settings', to_jsonb(v_settings)
  );
end;
$$;

create or replace function public.get_household_data(p_share_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_household public.households;
  v_settings public.settings;
  v_elec jsonb;
  v_gas jsonb;
begin
  select * into v_household
  from public.households
  where share_token = p_share_token
  limit 1;

  if v_household.id is null then
    raise exception 'INVALID_SHARE_TOKEN' using errcode = '28000';
  end if;

  select * into v_settings
  from public.settings
  where household_id = v_household.id;

  select coalesce(jsonb_agg(to_jsonb(r) order by r.date desc), '[]'::jsonb)
  into v_elec
  from public.electricity_records r
  where r.household_id = v_household.id;

  select coalesce(jsonb_agg(to_jsonb(r) order by r.date desc), '[]'::jsonb)
  into v_gas
  from public.gas_records r
  where r.household_id = v_household.id;

  return jsonb_build_object(
    'household', to_jsonb(v_household),
    'settings', to_jsonb(v_settings),
    'electricity_records', v_elec,
    'gas_records', v_gas
  );
end;
$$;

create or replace function public.upsert_electricity_record(
  p_share_token text,
  p_date date,
  p_usage_kwh numeric default null,
  p_meter_reading_kwh numeric default null,
  p_total_cost_pence integer default null,
  p_standing_charge_pence integer default null,
  p_note text default null,
  p_source text default 'manual',
  p_photo_path text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hid uuid;
  v_row public.electricity_records;
begin
  select id into v_hid from public.households where share_token = p_share_token limit 1;
  if v_hid is null then
    raise exception 'INVALID_SHARE_TOKEN' using errcode = '28000';
  end if;

  insert into public.electricity_records (
    household_id, date, usage_kwh, meter_reading_kwh,
    total_cost_pence, standing_charge_pence, note, source, photo_path
  )
  values (
    v_hid, p_date, p_usage_kwh, p_meter_reading_kwh,
    p_total_cost_pence, p_standing_charge_pence, p_note,
    case when p_source in ('manual', 'csv', 'photo') then p_source else 'manual' end,
    p_photo_path
  )
  on conflict (household_id, date) do update set
    usage_kwh = excluded.usage_kwh,
    meter_reading_kwh = excluded.meter_reading_kwh,
    total_cost_pence = excluded.total_cost_pence,
    standing_charge_pence = excluded.standing_charge_pence,
    note = excluded.note,
    source = excluded.source,
    photo_path = coalesce(excluded.photo_path, public.electricity_records.photo_path),
    updated_at = now()
  returning * into v_row;

  return to_jsonb(v_row);
end;
$$;

create or replace function public.delete_electricity_record(
  p_share_token text,
  p_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hid uuid;
begin
  select id into v_hid from public.households where share_token = p_share_token limit 1;
  if v_hid is null then
    raise exception 'INVALID_SHARE_TOKEN' using errcode = '28000';
  end if;

  delete from public.electricity_records
  where id = p_id and household_id = v_hid;

  return found;
end;
$$;

create or replace function public.upsert_gas_record(
  p_share_token text,
  p_date date,
  p_usage_kwh numeric default null,
  p_usage_m3 numeric default null,
  p_meter_reading_m3 numeric default null,
  p_total_cost_pence integer default null,
  p_standing_charge_pence integer default null,
  p_note text default null,
  p_source text default 'manual',
  p_photo_path text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hid uuid;
  v_row public.gas_records;
begin
  select id into v_hid from public.households where share_token = p_share_token limit 1;
  if v_hid is null then
    raise exception 'INVALID_SHARE_TOKEN' using errcode = '28000';
  end if;

  insert into public.gas_records (
    household_id, date, usage_kwh, usage_m3, meter_reading_m3,
    total_cost_pence, standing_charge_pence, note, source, photo_path
  )
  values (
    v_hid, p_date, p_usage_kwh, p_usage_m3, p_meter_reading_m3,
    p_total_cost_pence, p_standing_charge_pence, p_note,
    case when p_source in ('manual', 'csv', 'photo') then p_source else 'manual' end,
    p_photo_path
  )
  on conflict (household_id, date) do update set
    usage_kwh = excluded.usage_kwh,
    usage_m3 = excluded.usage_m3,
    meter_reading_m3 = excluded.meter_reading_m3,
    total_cost_pence = excluded.total_cost_pence,
    standing_charge_pence = excluded.standing_charge_pence,
    note = excluded.note,
    source = excluded.source,
    photo_path = coalesce(excluded.photo_path, public.gas_records.photo_path),
    updated_at = now()
  returning * into v_row;

  return to_jsonb(v_row);
end;
$$;

create or replace function public.delete_gas_record(
  p_share_token text,
  p_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hid uuid;
begin
  select id into v_hid from public.households where share_token = p_share_token limit 1;
  if v_hid is null then
    raise exception 'INVALID_SHARE_TOKEN' using errcode = '28000';
  end if;

  delete from public.gas_records
  where id = p_id and household_id = v_hid;

  return found;
end;
$$;

create or replace function public.update_settings(
  p_share_token text,
  p_electricity_tariffs jsonb,
  p_gas_unit_rate_p numeric default null,
  p_gas_standing_charge_p numeric default null,
  p_gas_m3_to_kwh_factor numeric default null,
  p_smart_meter_start_date date default '2026-10-22'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hid uuid;
  v_row public.settings;
begin
  select id into v_hid from public.households where share_token = p_share_token limit 1;
  if v_hid is null then
    raise exception 'INVALID_SHARE_TOKEN' using errcode = '28000';
  end if;

  insert into public.settings (
    household_id, electricity_tariffs, gas_unit_rate_p,
    gas_standing_charge_p, gas_m3_to_kwh_factor, smart_meter_start_date
  )
  values (
    v_hid,
    coalesce(p_electricity_tariffs, '[]'::jsonb),
    p_gas_unit_rate_p,
    p_gas_standing_charge_p,
    p_gas_m3_to_kwh_factor,
    coalesce(p_smart_meter_start_date, '2026-10-22'::date)
  )
  on conflict (household_id) do update set
    electricity_tariffs = excluded.electricity_tariffs,
    gas_unit_rate_p = excluded.gas_unit_rate_p,
    gas_standing_charge_p = excluded.gas_standing_charge_p,
    gas_m3_to_kwh_factor = excluded.gas_m3_to_kwh_factor,
    smart_meter_start_date = excluded.smart_meter_start_date,
    updated_at = now()
  returning * into v_row;

  return to_jsonb(v_row);
end;
$$;

grant execute on function public.keepalive_ping() to anon, authenticated;
grant execute on function public.create_household(text) to anon, authenticated;
grant execute on function public.get_household_data(text) to anon, authenticated;
grant execute on function public.upsert_electricity_record(text, date, numeric, numeric, integer, integer, text, text, text) to anon, authenticated;
grant execute on function public.delete_electricity_record(text, uuid) to anon, authenticated;
grant execute on function public.upsert_gas_record(text, date, numeric, numeric, numeric, integer, integer, text, text, text) to anon, authenticated;
grant execute on function public.delete_gas_record(text, uuid) to anon, authenticated;
grant execute on function public.update_settings(text, jsonb, numeric, numeric, numeric, date) to anon, authenticated;
grant execute on function public.current_share_household_id() to anon, authenticated;

-- 4. Private Storage bucket: meter-photos (JPEG/PNG, max 5 MB)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'meter-photos',
  'meter-photos',
  false,
  5242880,
  array['image/jpeg', 'image/png']
)
on conflict (id) do update set
  public = false,
  file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg', 'image/png'];

-- Scoped Storage policies using x-share-token header matching household_id path prefix
drop policy if exists "meter_photos_select_by_share" on storage.objects;
create policy "meter_photos_select_by_share"
  on storage.objects for select
  using (
    bucket_id = 'meter-photos'
    and split_part(name, '/', 1) = public.current_share_household_id()::text
  );

drop policy if exists "meter_photos_insert_by_share" on storage.objects;
create policy "meter_photos_insert_by_share"
  on storage.objects for insert
  with check (
    bucket_id = 'meter-photos'
    and split_part(name, '/', 1) = public.current_share_household_id()::text
  );

drop policy if exists "meter_photos_delete_by_share" on storage.objects;
create policy "meter_photos_delete_by_share"
  on storage.objects for delete
  using (
    bucket_id = 'meter-photos'
    and split_part(name, '/', 1) = public.current_share_household_id()::text
  );
