-- =====================================================================
-- Asset Management System — Supabase schema
-- DSV is the combined management view; AS and CL are independent inventories.
-- Run in the Supabase SQL editor or with `supabase db push`.
-- =====================================================================

-- ---------- Types ----------------------------------------------------
create type public.app_role       as enum ('admin', 'viewer');
create type public.asset_status   as enum ('available', 'assigned', 'in_repair', 'damaged', 'lost', 'retired');
create type public.movement_type  as enum ('received', 'assigned', 'returned', 'transferred', 'status_changed', 'updated', 'audited');
create type public.audit_status   as enum ('in_progress', 'completed', 'cancelled');
create type public.audit_result   as enum ('pending', 'verified', 'missing', 'damaged', 'wrong_location', 'unexpected');

-- ---------- Reference tables -----------------------------------------
create table public.companies (
  code        text primary key check (code ~ '^[A-Z0-9]{2,10}$'),
  name        text not null,
  created_at  timestamptz not null default now()
);

create table public.categories (
  id                   uuid primary key default gen_random_uuid(),
  name                 text not null unique,
  code                 text not null unique check (code ~ '^[A-Z0-9]{2,6}$'),
  requires_serial      boolean not null default false,
  low_stock_threshold  integer not null default 0 check (low_stock_threshold >= 0),
  created_at           timestamptz not null default now()
);

create table public.locations (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  created_at  timestamptz not null default now()
);

create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  email       text,
  full_name   text,
  role        public.app_role not null default 'viewer',
  created_at  timestamptz not null default now()
);

create table public.employees (
  id            uuid primary key default gen_random_uuid(),
  email         text not null unique check (email = lower(email)),
  full_name     text,
  department    text,
  company_code  text references public.companies (code),
  created_at    timestamptz not null default now()
);

-- ---------- Assets ---------------------------------------------------
create table public.assets (
  id                 uuid primary key default gen_random_uuid(),
  asset_tag          text not null unique,
  company_code       text not null references public.companies (code),
  category_id        uuid not null references public.categories (id),
  brand              text,
  model              text,
  serial_number      text,
  status             public.asset_status not null default 'available',
  location_id        uuid references public.locations (id),
  employee_id        uuid references public.employees (id),
  assigned_at        timestamptz,
  status_changed_at  timestamptz not null default now(),
  purchase_date      date,
  purchase_cost      numeric(12, 2),
  supplier           text,
  warranty_end       date,
  notes              text,
  created_by         uuid default auth.uid(),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint assets_assignment_consistent check ((status = 'assigned') = (employee_id is not null))
);

create unique index assets_serial_unique on public.assets (category_id, lower(serial_number)) where serial_number is not null;
create index assets_company_status_idx on public.assets (company_code, status);
create index assets_category_idx on public.assets (category_id);
create index assets_employee_idx on public.assets (employee_id);
create index assets_location_idx on public.assets (location_id);

create table public.asset_tag_counters (
  company_code  text not null references public.companies (code),
  category_id   uuid not null references public.categories (id) on delete cascade,
  last_value    integer not null default 0,
  primary key (company_code, category_id)
);

-- ---------- Audits ---------------------------------------------------
create table public.audits (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  company_code  text references public.companies (code),
  location_id   uuid references public.locations (id),
  category_id   uuid references public.categories (id),
  include_assigned boolean not null default false,
  status        public.audit_status not null default 'in_progress',
  notes         text,
  started_at    timestamptz not null default now(),
  completed_at  timestamptz,
  created_by    uuid default auth.uid(),
  completed_by  uuid
);

create table public.audit_items (
  id                    bigint generated always as identity primary key,
  audit_id              uuid not null references public.audits (id) on delete cascade,
  asset_id              uuid not null references public.assets (id) on delete cascade,
  expected_status       public.asset_status,
  expected_location_id  uuid references public.locations (id),
  expected_employee_id  uuid references public.employees (id),
  result                public.audit_result not null default 'pending',
  found_location_id     uuid references public.locations (id),
  notes                 text,
  checked_at            timestamptz,
  checked_by            uuid,
  unique (audit_id, asset_id)
);
create index audit_items_audit_idx on public.audit_items (audit_id, result);

-- ---------- Movement history (append-only) ---------------------------
create table public.asset_movements (
  id               bigint generated always as identity primary key,
  asset_id         uuid not null references public.assets (id) on delete cascade,
  movement_type    public.movement_type not null,
  company_code     text not null references public.companies (code),
  from_status      public.asset_status,
  to_status        public.asset_status,
  from_company     text references public.companies (code),
  to_company       text references public.companies (code),
  from_location_id uuid references public.locations (id),
  to_location_id   uuid references public.locations (id),
  employee_id      uuid references public.employees (id),
  audit_id         uuid references public.audits (id) on delete set null,
  notes            text,
  performed_by     uuid default auth.uid(),
  created_at       timestamptz not null default now()
);
create index movements_asset_idx on public.asset_movements (asset_id, created_at desc);
create index movements_created_idx on public.asset_movements (created_at desc);
create index movements_employee_idx on public.asset_movements (employee_id);

-- ---------- Seed reference data --------------------------------------
insert into public.companies (code, name) values ('AS', 'AS'), ('CL', 'CL');

insert into public.categories (name, code, requires_serial, low_stock_threshold) values
  ('Laptop',          'LAP', true,  5),
  ('Docking Station', 'DOC', true,  3),
  ('Monitor',         'MON', true,  3),
  ('Headset',         'HDS', false, 5),
  ('Bag',             'BAG', false, 5),
  ('Mouse',           'MOU', false, 10),
  ('Keyboard',        'KBD', false, 10);

insert into public.locations (name) values ('Main Store');

-- =====================================================================
-- Helper functions
-- =====================================================================
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

create or replace function public.require_admin()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Only administrators can perform this action' using errcode = '42501';
  end if;
end $$;

-- Generates IDs like AS-LAP-00001
create or replace function public.next_asset_tag(p_company text, p_category uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_num  integer;
  v_code text;
  v_tag  text;
begin
  select code into v_code from public.categories where id = p_category;
  if v_code is null then raise exception 'Unknown category'; end if;
  loop
    insert into public.asset_tag_counters as c (company_code, category_id, last_value)
    values (p_company, p_category, 1)
    on conflict (company_code, category_id) do update set last_value = c.last_value + 1
    returning last_value into v_num;
    v_tag := p_company || '-' || v_code || '-' || lpad(v_num::text, 5, '0');
    exit when not exists (select 1 from public.assets where asset_tag = v_tag);
  end loop;
  return v_tag;
end $$;

create or replace function public.in_asset_rpc()
returns boolean language sql stable as $$
  select coalesce(current_setting('app.asset_rpc', true), '') = 'on';
$$;

-- New auth users get a profile. The very first user becomes admin.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, role)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)),
    case when exists (select 1 from public.profiles) then 'viewer'::public.app_role else 'admin'::public.app_role end
  );
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- =====================================================================
-- Asset integrity triggers
-- =====================================================================
create or replace function public.assets_before_write()
returns trigger language plpgsql set search_path = public as $$
begin
  new.serial_number := nullif(btrim(new.serial_number), '');
  new.asset_tag     := upper(nullif(btrim(new.asset_tag), ''));

  if new.asset_tag is null then
    new.asset_tag := public.next_asset_tag(new.company_code, new.category_id);
  end if;

  if new.serial_number is null and exists (
    select 1 from public.categories c where c.id = new.category_id and c.requires_serial
  ) then
    raise exception 'Serial number is required for % assets',
      (select name from public.categories where id = new.category_id) using errcode = '23514';
  end if;

  if tg_op = 'INSERT' then
    if not public.in_asset_rpc() and (new.status <> 'available' or new.employee_id is not null) then
      raise exception 'New assets must be created as available. Use the assign action afterwards.';
    end if;
  else
    if not public.in_asset_rpc() and (
         new.status       is distinct from old.status
      or new.company_code is distinct from old.company_code
      or new.employee_id  is distinct from old.employee_id
      or new.location_id  is distinct from old.location_id
    ) then
      raise exception 'Use the assign / return / transfer / status actions to change status, company, location or assignee';
    end if;
    new.updated_at := now();
  end if;
  return new;
end $$;

create trigger assets_before_write
  before insert or update on public.assets
  for each row execute function public.assets_before_write();

create or replace function public.assets_after_write()
returns trigger language plpgsql set search_path = public as $$
declare
  v_changes text[] := '{}';
begin
  if tg_op = 'INSERT' then
    insert into public.asset_movements (asset_id, movement_type, company_code, to_status, to_company, to_location_id, notes)
    values (new.id, 'received', new.company_code, new.status, new.company_code, new.location_id, 'Asset received into stock');
  elsif not public.in_asset_rpc() then
    if new.asset_tag      is distinct from old.asset_tag      then v_changes := array_append(v_changes, format('asset ID %s → %s', old.asset_tag, new.asset_tag)); end if;
    if new.serial_number  is distinct from old.serial_number  then v_changes := array_append(v_changes, format('serial %s → %s', coalesce(old.serial_number, '—'), coalesce(new.serial_number, '—'))); end if;
    if new.category_id    is distinct from old.category_id    then v_changes := array_append(v_changes, 'category'); end if;
    if new.brand          is distinct from old.brand          then v_changes := array_append(v_changes, 'brand'); end if;
    if new.model          is distinct from old.model          then v_changes := array_append(v_changes, 'model'); end if;
    if new.purchase_date  is distinct from old.purchase_date  then v_changes := array_append(v_changes, 'purchase date'); end if;
    if new.purchase_cost  is distinct from old.purchase_cost  then v_changes := array_append(v_changes, 'purchase cost'); end if;
    if new.supplier       is distinct from old.supplier       then v_changes := array_append(v_changes, 'supplier'); end if;
    if new.warranty_end   is distinct from old.warranty_end   then v_changes := array_append(v_changes, 'warranty'); end if;
    if new.notes          is distinct from old.notes          then v_changes := array_append(v_changes, 'notes'); end if;
    if array_length(v_changes, 1) > 0 then
      insert into public.asset_movements (asset_id, movement_type, company_code, from_status, to_status, notes)
      values (new.id, 'updated', new.company_code, new.status, new.status, 'Updated: ' || array_to_string(v_changes, ', '));
    end if;
  end if;
  return null;
end $$;

create trigger assets_after_write
  after insert or update on public.assets
  for each row execute function public.assets_after_write();

-- =====================================================================
-- Stock actions (RPC)
-- =====================================================================

-- Assign an available asset to an employee (employee is created from the email if new)
create or replace function public.assign_asset(
  p_asset_id   uuid,
  p_email      text,
  p_full_name  text default null,
  p_notes      text default null,
  p_department text default null
) returns public.assets language plpgsql set search_path = public as $$
declare
  v_asset public.assets;
  v_emp   uuid;
  v_email text := lower(btrim(p_email));
begin
  perform public.require_admin();
  if v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'A valid employee email address is required';
  end if;

  select * into v_asset from public.assets where id = p_asset_id for update;
  if not found then raise exception 'Asset not found'; end if;
  if v_asset.status <> 'available' then
    raise exception 'Asset % is not available (current status: %)', v_asset.asset_tag, v_asset.status;
  end if;

  insert into public.employees (email, full_name, department, company_code)
  values (v_email, nullif(btrim(p_full_name), ''), nullif(btrim(p_department), ''), v_asset.company_code)
  on conflict (email) do update
    set full_name  = coalesce(excluded.full_name, public.employees.full_name),
        department = coalesce(excluded.department, public.employees.department)
  returning id into v_emp;

  perform set_config('app.asset_rpc', 'on', true);
  update public.assets
     set status = 'assigned', employee_id = v_emp, assigned_at = now(), status_changed_at = now()
   where id = p_asset_id
  returning * into v_asset;

  insert into public.asset_movements (asset_id, movement_type, company_code, from_status, to_status, from_location_id, employee_id, notes)
  values (v_asset.id, 'assigned', v_asset.company_code, 'available', 'assigned', v_asset.location_id, v_emp, p_notes);
  perform set_config('app.asset_rpc', 'off', true);
  return v_asset;
end $$;

-- Return an assigned asset back to stock
create or replace function public.return_asset(
  p_asset_id    uuid,
  p_condition   text default 'good',      -- good | damaged | in_repair
  p_location_id uuid default null,
  p_notes       text default null
) returns public.assets language plpgsql set search_path = public as $$
declare
  v_asset  public.assets;
  v_emp    uuid;
  v_status public.asset_status;
  v_loc    uuid;
begin
  perform public.require_admin();
  select * into v_asset from public.assets where id = p_asset_id for update;
  if not found then raise exception 'Asset not found'; end if;
  if v_asset.status <> 'assigned' then
    raise exception 'Asset % is not currently assigned', v_asset.asset_tag;
  end if;

  v_status := case lower(coalesce(p_condition, 'good'))
                when 'good' then 'available'
                when 'damaged' then 'damaged'
                when 'in_repair' then 'in_repair'
                else null end;
  if v_status is null then raise exception 'Condition must be good, damaged or in_repair'; end if;

  v_emp := v_asset.employee_id;
  v_loc := coalesce(p_location_id, v_asset.location_id);

  perform set_config('app.asset_rpc', 'on', true);
  update public.assets
     set status = v_status, employee_id = null, assigned_at = null, status_changed_at = now(), location_id = v_loc
   where id = p_asset_id
  returning * into v_asset;

  insert into public.asset_movements (asset_id, movement_type, company_code, from_status, to_status, to_location_id, employee_id, notes)
  values (v_asset.id, 'returned', v_asset.company_code, 'assigned', v_status, v_loc, v_emp, p_notes);
  perform set_config('app.asset_rpc', 'off', true);
  return v_asset;
end $$;

-- Transfer between companies (DSV <-> CL) and/or locations
create or replace function public.transfer_asset(
  p_asset_id    uuid,
  p_to_company  text,
  p_to_location uuid default null,
  p_notes       text default null
) returns public.assets language plpgsql set search_path = public as $$
declare
  v_asset   public.assets;
  v_old     public.assets;
  v_company text := upper(btrim(p_to_company));
  v_loc     uuid;
begin
  perform public.require_admin();
  select * into v_old from public.assets where id = p_asset_id for update;
  if not found then raise exception 'Asset not found'; end if;
  if v_old.status in ('assigned', 'lost', 'retired') then
    raise exception 'Asset % cannot be transferred while %', v_old.asset_tag, v_old.status;
  end if;
  if not exists (select 1 from public.companies where code = v_company) then
    raise exception 'Unknown company %', p_to_company;
  end if;
  v_loc := coalesce(p_to_location, v_old.location_id);
  if v_company = v_old.company_code and v_loc is not distinct from v_old.location_id then
    raise exception 'Choose a different company or location';
  end if;

  perform set_config('app.asset_rpc', 'on', true);
  update public.assets set company_code = v_company, location_id = v_loc
   where id = p_asset_id returning * into v_asset;

  insert into public.asset_movements (asset_id, movement_type, company_code, from_status, to_status,
                                      from_company, to_company, from_location_id, to_location_id, notes)
  values (v_asset.id, 'transferred', v_old.company_code, v_old.status, v_asset.status,
          v_old.company_code, v_company, v_old.location_id, v_loc, p_notes);
  perform set_config('app.asset_rpc', 'off', true);
  return v_asset;
end $$;

-- Mark damaged / lost / in repair / retired / back to available
create or replace function public.set_asset_status(
  p_asset_id uuid,
  p_status   public.asset_status,
  p_notes    text default null
) returns public.assets language plpgsql set search_path = public as $$
declare
  v_asset public.assets;
  v_old   public.assets;
begin
  perform public.require_admin();
  if p_status = 'assigned' then raise exception 'Use the assign action to assign an asset'; end if;

  select * into v_old from public.assets where id = p_asset_id for update;
  if not found then raise exception 'Asset not found'; end if;
  if v_old.status = p_status then raise exception 'Asset is already %', p_status; end if;
  if v_old.status = 'assigned' and p_status not in ('damaged', 'lost') then
    raise exception 'Use the return action for assigned assets';
  end if;

  perform set_config('app.asset_rpc', 'on', true);
  update public.assets
     set status = p_status, employee_id = null, assigned_at = null, status_changed_at = now()
   where id = p_asset_id returning * into v_asset;

  insert into public.asset_movements (asset_id, movement_type, company_code, from_status, to_status, employee_id, notes)
  values (v_asset.id, 'status_changed', v_asset.company_code, v_old.status, p_status, v_old.employee_id, p_notes);
  perform set_config('app.asset_rpc', 'off', true);
  return v_asset;
end $$;

-- Bulk import from Excel/CSV rows (array of JSON objects)
-- Keys: asset_tag, company, category, brand, model, serial_number, status, location,
--       purchase_date, purchase_cost, supplier, warranty_end, notes,
--       assigned_to_email, assigned_to_name, _row
create or replace function public.bulk_import_assets(p_rows jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  r         jsonb;
  i         integer := 0;
  v_row     integer;
  v_results jsonb := '[]'::jsonb;
  v_company text;
  v_cat     uuid;
  v_loc     uuid;
  v_locname text;
  v_status  public.asset_status;
  v_email   text;
  v_asset   public.assets;
begin
  perform public.require_admin();
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'Expected an array of rows'; end if;

  for r in select value from jsonb_array_elements(p_rows) loop
    i := i + 1;
    v_row := coalesce((r ->> '_row')::integer, i);
    begin
      v_company := upper(btrim(r ->> 'company'));
      if v_company is null or not exists (select 1 from public.companies where code = v_company) then
        raise exception 'Unknown company "%"', coalesce(r ->> 'company', '');
      end if;

      v_cat := null;
      select id into v_cat from public.categories
       where lower(name) = lower(btrim(r ->> 'category')) or code = upper(btrim(r ->> 'category'))
       limit 1;
      if v_cat is null then raise exception 'Unknown category "%"', coalesce(r ->> 'category', ''); end if;

      v_loc := null;
      v_locname := nullif(btrim(r ->> 'location'), '');
      if v_locname is not null then
        select id into v_loc from public.locations where lower(name) = lower(v_locname);
        if v_loc is null then
          insert into public.locations (name) values (v_locname) returning id into v_loc;
        end if;
      end if;

      v_email := nullif(lower(btrim(r ->> 'assigned_to_email')), '');
      begin
        v_status := coalesce(nullif(lower(btrim(r ->> 'status')), ''), case when v_email is not null then 'assigned' else 'available' end)::public.asset_status;
      exception when invalid_text_representation then
        raise exception 'Invalid status "%"', r ->> 'status';
      end;
      if v_status in ('lost', 'retired') then raise exception 'Status "%" cannot be imported', v_status; end if;
      if v_status = 'assigned' and v_email is null then raise exception 'assigned_to_email is required for assigned assets'; end if;
      if v_email is not null and v_status <> 'assigned' then raise exception 'Only assigned assets can have assigned_to_email'; end if;

      perform set_config('app.asset_rpc', 'on', true);
      insert into public.assets (asset_tag, company_code, category_id, brand, model, serial_number, status, location_id,
                                 purchase_date, purchase_cost, supplier, warranty_end, notes)
      values (
        r ->> 'asset_tag', v_company, v_cat,
        nullif(btrim(r ->> 'brand'), ''), nullif(btrim(r ->> 'model'), ''), r ->> 'serial_number',
        case when v_status = 'assigned' then 'available'::public.asset_status else v_status end,
        v_loc,
        nullif(btrim(r ->> 'purchase_date'), '')::date,
        nullif(btrim(r ->> 'purchase_cost'), '')::numeric,
        nullif(btrim(r ->> 'supplier'), ''),
        nullif(btrim(r ->> 'warranty_end'), '')::date,
        nullif(btrim(r ->> 'notes'), '')
      ) returning * into v_asset;
      perform set_config('app.asset_rpc', 'off', true);

      if v_status = 'assigned' then
        v_asset := public.assign_asset(v_asset.id, v_email, r ->> 'assigned_to_name', 'Assigned during bulk import');
      end if;

      v_results := v_results || jsonb_build_object('row', v_row, 'ok', true, 'asset_tag', v_asset.asset_tag);
    exception
      when unique_violation then
        perform set_config('app.asset_rpc', 'off', true);
        v_results := v_results || jsonb_build_object('row', v_row, 'ok', false,
          'error', case when sqlerrm like '%serial%' then 'Duplicate serial number' else 'Duplicate asset ID' end);
      when others then
        perform set_config('app.asset_rpc', 'off', true);
        v_results := v_results || jsonb_build_object('row', v_row, 'ok', false, 'error', sqlerrm);
    end;
  end loop;
  return v_results;
end $$;

-- =====================================================================
-- Audits
-- =====================================================================
create or replace function public.start_audit(
  p_name             text,
  p_company          text default null,
  p_location_id      uuid default null,
  p_category_id      uuid default null,
  p_include_assigned boolean default false,
  p_notes            text default null
) returns uuid language plpgsql set search_path = public as $$
declare
  v_id uuid;
begin
  perform public.require_admin();
  if nullif(btrim(p_name), '') is null then raise exception 'Audit name is required'; end if;

  insert into public.audits (name, company_code, location_id, category_id, include_assigned, notes)
  values (btrim(p_name), nullif(upper(btrim(p_company)), ''), p_location_id, p_category_id, p_include_assigned, p_notes)
  returning id into v_id;

  insert into public.audit_items (audit_id, asset_id, expected_status, expected_location_id, expected_employee_id)
  select v_id, a.id, a.status, a.location_id, a.employee_id
    from public.assets a
   where a.status not in ('lost', 'retired')
     and (p_include_assigned or a.status <> 'assigned')
     and (nullif(btrim(p_company), '') is null or a.company_code = upper(btrim(p_company)))
     and (p_location_id is null or a.location_id = p_location_id)
     and (p_category_id is null or a.category_id = p_category_id);
  return v_id;
end $$;

-- Record a scan/check by asset ID or serial number
create or replace function public.record_audit_check(
  p_audit_id          uuid,
  p_code              text,
  p_result            public.audit_result default 'verified',
  p_found_location_id uuid default null,
  p_notes             text default null
) returns jsonb language plpgsql set search_path = public as $$
declare
  v_audit  public.audits;
  v_asset  public.assets;
  v_item   public.audit_items;
  v_result public.audit_result := p_result;
  v_code   text := btrim(p_code);
begin
  perform public.require_admin();
  select * into v_audit from public.audits where id = p_audit_id;
  if not found then raise exception 'Audit not found'; end if;
  if v_audit.status <> 'in_progress' then raise exception 'Audit is already %', v_audit.status; end if;
  if v_result = 'pending' then raise exception 'Choose a result'; end if;

  select * into v_asset from public.assets
   where asset_tag = upper(v_code) or lower(serial_number) = lower(v_code)
   order by (asset_tag = upper(v_code)) desc
   limit 1;
  if not found then raise exception 'No asset found with ID or serial "%"', v_code; end if;

  select * into v_item from public.audit_items where audit_id = p_audit_id and asset_id = v_asset.id;

  if found then
    if v_result = 'verified' and p_found_location_id is not null
       and v_item.expected_location_id is distinct from p_found_location_id then
      v_result := 'wrong_location';
    end if;
    update public.audit_items
       set result = v_result, found_location_id = coalesce(p_found_location_id, found_location_id),
           notes = coalesce(nullif(btrim(p_notes), ''), notes), checked_at = now(), checked_by = auth.uid()
     where id = v_item.id;
  else
    v_result := 'unexpected';
    insert into public.audit_items (audit_id, asset_id, expected_status, expected_location_id, expected_employee_id,
                                    result, found_location_id, notes, checked_at, checked_by)
    values (p_audit_id, v_asset.id, v_asset.status, v_asset.location_id, v_asset.employee_id,
            'unexpected', p_found_location_id, coalesce(nullif(btrim(p_notes), ''), 'Found but not in audit scope'), now(), auth.uid());
  end if;

  return jsonb_build_object('asset_id', v_asset.id, 'asset_tag', v_asset.asset_tag, 'result', v_result);
end $$;

-- Complete an audit. Pending items become "missing".
-- With p_reconcile = true: missing -> lost, damaged -> damaged, wrong location -> location updated.
create or replace function public.complete_audit(p_audit_id uuid, p_reconcile boolean default false)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_audit public.audits;
  it      record;
  v_new_status public.asset_status;
  v_new_loc    uuid;
  v_note  text;
begin
  perform public.require_admin();
  select * into v_audit from public.audits where id = p_audit_id for update;
  if not found then raise exception 'Audit not found'; end if;
  if v_audit.status <> 'in_progress' then raise exception 'Audit is already %', v_audit.status; end if;

  update public.audit_items set result = 'missing', checked_at = now(), checked_by = auth.uid()
   where audit_id = p_audit_id and result = 'pending';

  perform set_config('app.asset_rpc', 'on', true);
  for it in
    select ai.*, a.status as cur_status, a.location_id as cur_location, a.company_code, a.employee_id as cur_employee
      from public.audit_items ai join public.assets a on a.id = ai.asset_id
     where ai.audit_id = p_audit_id
     for update of a
  loop
    v_new_status := it.cur_status;
    v_new_loc    := it.cur_location;
    v_note       := format('Audit "%s": %s', v_audit.name, replace(it.result::text, '_', ' '));

    if p_reconcile then
      if it.result = 'missing' and it.cur_status <> 'lost' then
        v_new_status := 'lost';
        v_note := v_note || ' — marked lost';
      elsif it.result = 'damaged' and it.cur_status not in ('damaged', 'assigned') then
        v_new_status := 'damaged';
        v_note := v_note || ' — marked damaged';
      elsif it.result in ('wrong_location', 'unexpected') and it.found_location_id is not null
            and it.found_location_id is distinct from it.cur_location then
        v_new_loc := it.found_location_id;
        v_note := v_note || ' — location updated';
      end if;

      if v_new_status is distinct from it.cur_status or v_new_loc is distinct from it.cur_location then
        update public.assets
           set status = v_new_status, location_id = v_new_loc,
               employee_id = case when v_new_status = 'assigned' then employee_id else null end,
               assigned_at = case when v_new_status = 'assigned' then assigned_at else null end,
               status_changed_at = case when v_new_status is distinct from it.cur_status then now() else status_changed_at end
         where id = it.asset_id;
      end if;
    end if;

    insert into public.asset_movements (asset_id, movement_type, company_code, from_status, to_status,
                                        from_location_id, to_location_id, employee_id, audit_id, notes)
    values (it.asset_id, 'audited', it.company_code, it.cur_status, v_new_status,
            it.cur_location, v_new_loc, it.cur_employee, p_audit_id, v_note);
  end loop;
  perform set_config('app.asset_rpc', 'off', true);

  update public.audits set status = 'completed', completed_at = now(), completed_by = auth.uid()
   where id = p_audit_id;

  return (select jsonb_object_agg(result, n) from (
    select result::text, count(*) n from public.audit_items where audit_id = p_audit_id group by result) s);
end $$;

-- =====================================================================
-- Views (security_invoker so RLS applies)
-- =====================================================================
create view public.v_assets with (security_invoker = true) as
select a.*,
       co.name          as company_name,
       c.name           as category_name,
       c.code           as category_code,
       c.requires_serial,
       l.name           as location_name,
       e.email          as employee_email,
       e.full_name      as employee_name,
       e.department     as employee_department
  from public.assets a
  join public.companies co on co.code = a.company_code
  join public.categories c on c.id = a.category_id
  left join public.locations l on l.id = a.location_id
  left join public.employees e on e.id = a.employee_id;

create view public.v_movements with (security_invoker = true) as
select m.*,
       a.asset_tag, a.serial_number, a.brand, a.model, a.category_id,
       c.name        as category_name,
       a.location_id as current_location_id,
       e.email       as employee_email,
       e.full_name   as employee_name,
       fl.name       as from_location_name,
       tl.name       as to_location_name,
       p.email       as performed_by_email,
       au.name       as audit_name
  from public.asset_movements m
  join public.assets a on a.id = m.asset_id
  join public.categories c on c.id = a.category_id
  left join public.employees e on e.id = m.employee_id
  left join public.locations fl on fl.id = m.from_location_id
  left join public.locations tl on tl.id = m.to_location_id
  left join public.profiles p on p.id = m.performed_by
  left join public.audits au on au.id = m.audit_id;

create view public.v_audits with (security_invoker = true) as
select au.*,
       l.name as location_name,
       c.name as category_name,
       p.email as created_by_email,
       coalesce(s.total, 0)          as total_items,
       coalesce(s.pending, 0)        as pending_items,
       coalesce(s.verified, 0)       as verified_items,
       coalesce(s.missing, 0)        as missing_items,
       coalesce(s.damaged, 0)        as damaged_items,
       coalesce(s.wrong_location, 0) as wrong_location_items,
       coalesce(s.unexpected, 0)     as unexpected_items
  from public.audits au
  left join public.locations l on l.id = au.location_id
  left join public.categories c on c.id = au.category_id
  left join public.profiles p on p.id = au.created_by
  left join lateral (
    select count(*) total,
           count(*) filter (where result = 'pending') pending,
           count(*) filter (where result = 'verified') verified,
           count(*) filter (where result = 'missing') missing,
           count(*) filter (where result = 'damaged') damaged,
           count(*) filter (where result = 'wrong_location') wrong_location,
           count(*) filter (where result = 'unexpected') unexpected
      from public.audit_items ai where ai.audit_id = au.id
  ) s on true;

create view public.v_audit_items with (security_invoker = true) as
select ai.*,
       au.name as audit_name, au.status as audit_status, au.started_at as audit_started_at,
       au.completed_at as audit_completed_at,
       a.asset_tag, a.serial_number, a.brand, a.model, a.company_code, a.category_id, a.status as current_status,
       c.name  as category_name,
       el.name as expected_location_name,
       fl.name as found_location_name,
       e.email as expected_employee_email,
       e.full_name as expected_employee_name
  from public.audit_items ai
  join public.audits au on au.id = ai.audit_id
  join public.assets a on a.id = ai.asset_id
  join public.categories c on c.id = a.category_id
  left join public.locations el on el.id = ai.expected_location_id
  left join public.locations fl on fl.id = ai.found_location_id
  left join public.employees e on e.id = ai.expected_employee_id;

create view public.v_employees with (security_invoker = true) as
select e.*,
       (select count(*) from public.assets a where a.employee_id = e.id) as assigned_count,
       (select max(m.created_at) from public.asset_movements m where m.employee_id = e.id) as last_activity
  from public.employees e;

-- security_invoker views and the app's read-only queries require table/view grants.
-- RLS policies below still determine exactly which rows each signed-in user may see.
grant usage on schema public to authenticated;
grant select on public.companies, public.categories, public.locations, public.profiles,
                public.employees, public.assets, public.asset_movements, public.audits,
                public.audit_items to authenticated;
grant select on public.v_assets, public.v_movements, public.v_audits,
                public.v_audit_items, public.v_employees to authenticated;

grant insert, update, delete on public.companies, public.categories, public.locations,
                                public.employees, public.assets, public.audits,
                                public.audit_items, public.profiles to authenticated;
grant insert on public.asset_movements to authenticated;

-- =====================================================================
-- Row Level Security
-- =====================================================================
alter table public.companies          enable row level security;
alter table public.categories         enable row level security;
alter table public.locations          enable row level security;
alter table public.profiles           enable row level security;
alter table public.employees          enable row level security;
alter table public.assets             enable row level security;
alter table public.asset_tag_counters enable row level security;
alter table public.audits             enable row level security;
alter table public.audit_items        enable row level security;
alter table public.asset_movements    enable row level security;

-- Everyone signed in can read
create policy read_all on public.companies       for select to authenticated using (true);
create policy read_all on public.categories      for select to authenticated using (true);
create policy read_all on public.locations       for select to authenticated using (true);
create policy read_all on public.profiles        for select to authenticated using (true);
create policy read_all on public.employees       for select to authenticated using (true);
create policy read_all on public.assets          for select to authenticated using (true);
create policy read_all on public.audits          for select to authenticated using (true);
create policy read_all on public.audit_items     for select to authenticated using (true);
create policy read_all on public.asset_movements for select to authenticated using (true);

-- Admins write
create policy admin_write on public.companies   for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_write on public.categories  for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_write on public.locations   for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_write on public.employees   for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_write on public.audits      for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_write on public.audit_items for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_insert on public.assets for insert to authenticated with check (public.is_admin());
create policy admin_update on public.assets for update to authenticated using (public.is_admin()) with check (public.is_admin());
-- Movement history is append-only
create policy admin_insert on public.asset_movements for insert to authenticated with check (public.is_admin());
-- Admins manage roles
create policy admin_update on public.profiles for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- Asset/stock actions should only be callable by signed-in users
revoke execute on function public.assign_asset(uuid, text, text, text, text)          from public, anon;
revoke execute on function public.return_asset(uuid, text, uuid, text)                from public, anon;
revoke execute on function public.transfer_asset(uuid, text, uuid, text)              from public, anon;
revoke execute on function public.set_asset_status(uuid, public.asset_status, text)   from public, anon;
revoke execute on function public.bulk_import_assets(jsonb)                           from public, anon;
revoke execute on function public.start_audit(text, text, uuid, uuid, boolean, text)  from public, anon;
revoke execute on function public.record_audit_check(uuid, text, public.audit_result, uuid, text) from public, anon;
revoke execute on function public.complete_audit(uuid, boolean)                       from public, anon;
grant execute on function public.assign_asset(uuid, text, text, text, text)          to authenticated;
grant execute on function public.return_asset(uuid, text, uuid, text)                to authenticated;
grant execute on function public.transfer_asset(uuid, text, uuid, text)              to authenticated;
grant execute on function public.set_asset_status(uuid, public.asset_status, text)   to authenticated;
grant execute on function public.bulk_import_assets(jsonb)                           to authenticated;
grant execute on function public.start_audit(text, text, uuid, uuid, boolean, text)  to authenticated;
grant execute on function public.record_audit_check(uuid, text, public.audit_result, uuid, text) to authenticated;
grant execute on function public.complete_audit(uuid, boolean)                       to authenticated;

-- =====================================================================
-- Realtime (live dashboard & reports)
-- =====================================================================
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.assets, public.asset_movements, public.audits, public.audit_items;
  end if;
end $$;
