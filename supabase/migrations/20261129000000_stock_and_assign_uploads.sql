-- Bulk upload split into two separate steps:
--   1. bulk_import_stock  — adds items to stock. Only company, category, brand, model and
--      serial_number are used, and any of those cells may be blank.
--   2. bulk_assign_stock  — assigns items that are already in stock to employees.

-- ---------------------------------------------------------------------
-- Serial numbers: stock uploads may leave them blank, even for laptops.
-- The check now runs only on manual inserts and when an existing serial
-- is cleared, so assigning/returning a serial-less item never fails.
-- ---------------------------------------------------------------------
create or replace function public.assets_before_write()
returns trigger language plpgsql set search_path = public as $$
begin
  new.serial_number := nullif(btrim(new.serial_number), '');
  new.asset_tag     := upper(nullif(btrim(new.asset_tag), ''));

  if new.asset_tag is null then
    new.asset_tag := public.next_asset_tag(new.company_code, new.category_id);
  end if;

  if new.serial_number is null
     and (
       (tg_op = 'INSERT' and coalesce(current_setting('app.allow_blank_serial', true), '') <> 'on')
       or (tg_op = 'UPDATE' and old.serial_number is not null)
     )
     and exists (select 1 from public.categories c where c.id = new.category_id and c.requires_serial)
  then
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

-- ---------------------------------------------------------------------
-- Finds a category by name or code. Blank → "Other". Unknown names are
-- created (serial not required) so a stock row is never rejected for it.
-- ---------------------------------------------------------------------
create or replace function public.find_or_create_category(p_name text)
returns uuid language plpgsql set search_path = public as $$
declare
  v_name text := coalesce(nullif(btrim(p_name), ''), 'Other');
  v_id   uuid;
  v_base text;
  v_code text;
  n      integer := 0;
begin
  select id into v_id from public.categories
   where lower(name) = lower(v_name) or code = upper(v_name)
   limit 1;
  if v_id is not null then return v_id; end if;

  v_base := left(regexp_replace(upper(v_name), '[^A-Z0-9]', '', 'g'), 3);
  if length(v_base) < 2 then v_base := rpad(v_base, 2, 'X'); end if;
  v_code := v_base;
  while exists (select 1 from public.categories where code = v_code) loop
    n := n + 1;
    v_code := v_base || n;
  end loop;

  insert into public.categories (name, code, requires_serial, low_stock_threshold)
  values (v_name, v_code, false, 0)
  returning id into v_id;
  return v_id;
end $$;

-- ---------------------------------------------------------------------
-- Stock upload. Keys: company, category, brand, model, serial_number,
-- optional asset_tag, location, notes, _row. Everything lands as available.
-- ---------------------------------------------------------------------
create or replace function public.bulk_import_stock(p_rows jsonb)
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
  v_asset   public.assets;
begin
  perform public.require_admin();
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'Expected an array of rows'; end if;

  for r in select value from jsonb_array_elements(p_rows) loop
    i := i + 1;
    v_row := coalesce((r ->> '_row')::integer, i);
    begin
      v_company := upper(nullif(btrim(r ->> 'company'), ''));
      if v_company is null or not exists (select 1 from public.companies where code = v_company) then
        raise exception 'Unknown company "%"', coalesce(r ->> 'company', '');
      end if;

      v_cat := public.find_or_create_category(r ->> 'category');

      v_loc := null;
      v_locname := nullif(btrim(r ->> 'location'), '');
      if v_locname is not null then
        select id into v_loc from public.locations where lower(name) = lower(v_locname);
        if v_loc is null then
          insert into public.locations (name) values (v_locname) returning id into v_loc;
        end if;
      end if;

      perform set_config('app.allow_blank_serial', 'on', true);
      insert into public.assets (asset_tag, company_code, category_id, brand, model, serial_number, location_id, notes)
      values (
        r ->> 'asset_tag', v_company, v_cat,
        nullif(btrim(r ->> 'brand'), ''), nullif(btrim(r ->> 'model'), ''), r ->> 'serial_number',
        v_loc, nullif(btrim(r ->> 'notes'), '')
      ) returning * into v_asset;
      perform set_config('app.allow_blank_serial', 'off', true);

      v_results := v_results || jsonb_build_object('row', v_row, 'ok', true, 'asset_tag', v_asset.asset_tag);
    exception
      when unique_violation then
        perform set_config('app.allow_blank_serial', 'off', true);
        v_results := v_results || jsonb_build_object('row', v_row, 'ok', false,
          'error', case when sqlerrm like '%serial%' then 'Serial number already exists in this category' else 'Asset ID already exists' end);
      when others then
        perform set_config('app.allow_blank_serial', 'off', true);
        v_results := v_results || jsonb_build_object('row', v_row, 'ok', false, 'error', sqlerrm);
    end;
  end loop;
  return v_results;
end $$;

-- ---------------------------------------------------------------------
-- Assignment upload. Keys: employee_email (required), employee_name,
-- department, notes, and one way to pick the item:
--   asset_tag            → that exact asset
--   serial_number        → that exact asset (category/company narrow it down)
--   company + category   → the oldest available item of that category
-- ---------------------------------------------------------------------
create or replace function public.bulk_assign_stock(p_rows jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  r         jsonb;
  i         integer := 0;
  v_row     integer;
  v_results jsonb := '[]'::jsonb;
  v_email   text;
  v_tag     text;
  v_serial  text;
  v_company text;
  v_catname text;
  v_cat     uuid;
  v_id      uuid;
  v_n       integer;
  v_asset   public.assets;
begin
  perform public.require_admin();
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'Expected an array of rows'; end if;

  for r in select value from jsonb_array_elements(p_rows) loop
    i := i + 1;
    v_row := coalesce((r ->> '_row')::integer, i);
    begin
      v_email   := nullif(lower(btrim(r ->> 'employee_email')), '');
      v_tag     := upper(nullif(btrim(r ->> 'asset_tag'), ''));
      v_serial  := nullif(btrim(r ->> 'serial_number'), '');
      v_company := upper(nullif(btrim(r ->> 'company'), ''));
      v_catname := nullif(btrim(r ->> 'category'), '');
      if v_email is null then raise exception 'Employee email is required'; end if;

      if v_company is not null and not exists (select 1 from public.companies where code = v_company) then
        raise exception 'Unknown company "%"', v_company;
      end if;
      v_cat := null;
      if v_catname is not null then
        select id into v_cat from public.categories
         where lower(name) = lower(v_catname) or code = upper(v_catname) limit 1;
        if v_cat is null then raise exception 'Unknown category "%"', v_catname; end if;
      end if;

      v_id := null;
      if v_tag is not null then
        select id into v_id from public.assets where asset_tag = v_tag;
        if v_id is null then raise exception 'Asset ID % not found', v_tag; end if;
      elsif v_serial is not null then
        select count(*), min(id::text)::uuid into v_n, v_id from public.assets
         where lower(serial_number) = lower(v_serial)
           and (v_cat is null or category_id = v_cat)
           and (v_company is null or company_code = v_company);
        if v_n = 0 then raise exception 'Serial % not found', v_serial; end if;
        if v_n > 1 then raise exception 'Serial % matches % assets, add the category to pick one', v_serial, v_n; end if;
      elsif v_cat is not null then
        if v_company is null then raise exception 'Company is required to pick from stock by category'; end if;
        select id into v_id from public.assets
         where company_code = v_company and category_id = v_cat and status = 'available'
         order by created_at, asset_tag
         limit 1
         for update skip locked;
        if v_id is null then raise exception 'No available % left in % stock', v_catname, v_company; end if;
      else
        raise exception 'Give an asset ID, a serial number, or a category';
      end if;

      v_asset := public.assign_asset(
        v_id, v_email,
        nullif(btrim(r ->> 'employee_name'), ''),
        coalesce(nullif(btrim(r ->> 'notes'), ''), 'Assigned by bulk upload'),
        nullif(btrim(r ->> 'department'), '')
      );
      v_results := v_results || jsonb_build_object('row', v_row, 'ok', true, 'asset_tag', v_asset.asset_tag, 'employee_email', v_email);
    exception when others then
      perform set_config('app.asset_rpc', 'off', true);
      v_results := v_results || jsonb_build_object('row', v_row, 'ok', false, 'error', sqlerrm);
    end;
  end loop;
  return v_results;
end $$;

revoke execute on function public.find_or_create_category(text) from public, anon;
revoke execute on function public.bulk_import_stock(jsonb)       from public, anon;
revoke execute on function public.bulk_assign_stock(jsonb)       from public, anon;
grant  execute on function public.find_or_create_category(text) to authenticated;
grant  execute on function public.bulk_import_stock(jsonb)       to authenticated;
grant  execute on function public.bulk_assign_stock(jsonb)       to authenticated;

-- Make the API see the new functions immediately
notify pgrst, 'reload schema';
