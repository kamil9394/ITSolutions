-- Every status (available, assigned, in_repair, damaged, lost, retired) can be set
-- from the stock upload and from bulk edit.

-- ---------------------------------------------------------------------
-- Move an asset to any status, recording history.
--   assigned  → needs p_email; the employee is created if new. An asset held by
--               someone else is returned first, then assigned.
--   other     → an assigned asset is returned (unassigned) into that status.
-- ---------------------------------------------------------------------
create or replace function public.change_asset_status(
  p_asset_id  uuid,
  p_status    public.asset_status,
  p_email     text default null,
  p_full_name text default null,
  p_notes     text default null
) returns public.assets language plpgsql set search_path = public as $$
declare
  v       public.assets;
  v_new   public.assets;
  v_email text := nullif(lower(btrim(p_email)), '');
  v_emp   uuid;
  v_step  public.asset_status;
begin
  perform public.require_admin();
  select * into v from public.assets where id = p_asset_id for update;
  if not found then raise exception 'Asset not found'; end if;

  if p_status = 'assigned' then
    if v_email is null then raise exception 'An employee email is required to assign %', v.asset_tag; end if;
    if v.status = 'assigned' then
      select id into v_emp from public.employees where email = v_email;
      if v_emp is not distinct from v.employee_id then return v; end if;   -- already with this person
    end if;
  elsif p_status = v.status then
    return v;
  end if;

  -- Status to pass through before assigning, or the final status otherwise
  v_step := case when p_status = 'assigned' then 'available' else p_status end;

  perform set_config('app.asset_rpc', 'on', true);
  if v.status = 'assigned' then
    update public.assets
       set status = v_step, employee_id = null, assigned_at = null, status_changed_at = now()
     where id = v.id returning * into v_new;
    insert into public.asset_movements (asset_id, movement_type, company_code, from_status, to_status, from_location_id, to_location_id, employee_id, notes)
    values (v.id, 'returned', v.company_code, 'assigned', v_step, v.location_id, v.location_id, v.employee_id, coalesce(p_notes, 'Status changed'));
    v := v_new;
  elsif v.status <> v_step then
    update public.assets
       set status = v_step, status_changed_at = now()
     where id = v.id returning * into v_new;
    insert into public.asset_movements (asset_id, movement_type, company_code, from_status, to_status, notes)
    values (v.id, 'status_changed', v.company_code, v.status, v_step, coalesce(p_notes, 'Status changed'));
    v := v_new;
  end if;
  perform set_config('app.asset_rpc', 'off', true);

  if p_status = 'assigned' then
    v := public.assign_asset(v.id, v_email, p_full_name, p_notes);
  end if;
  return v;
end $$;

-- Parses "Retired", "In repair", "in-repair", "IN_REPAIR" … into the status type
create or replace function public.parse_asset_status(p_text text)
returns public.asset_status language plpgsql immutable as $$
declare
  v text := nullif(regexp_replace(lower(btrim(coalesce(p_text, ''))), '[\s-]+', '_', 'g'), '');
begin
  if v is null then return null; end if;
  return v::public.asset_status;
exception when invalid_text_representation then
  raise exception 'Unknown status "%". Use available, assigned, in repair, damaged, lost or retired', p_text;
end $$;

-- ---------------------------------------------------------------------
-- Bulk edit: p_changes may also hold status, employee_email, employee_name.
-- A status that allows company moves is applied first, others last, so a
-- retired asset can be made available and moved in one edit.
-- ---------------------------------------------------------------------
create or replace function public.bulk_update_assets(p_ids uuid[], p_changes jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_id      uuid;
  v_old_tag text;
  v_new     public.assets;
  v_status  public.asset_status := public.parse_asset_status(p_changes ->> 'status');
  v_first   boolean;
  v_fields  jsonb := coalesce(p_changes, '{}'::jsonb) - 'status' - 'employee_email' - 'employee_name';
  v_results jsonb := '[]'::jsonb;
begin
  perform public.require_admin();
  if v_status = 'assigned' and nullif(btrim(p_changes ->> 'employee_email'), '') is null then
    raise exception 'An employee email is required to assign assets';
  end if;
  v_first := v_status in ('available', 'in_repair', 'damaged');

  foreach v_id in array coalesce(p_ids, '{}') loop
    select asset_tag into v_old_tag from public.assets where id = v_id;
    begin
      perform set_config('app.retag', 'on', true);
      if v_status is not null and v_first then
        perform public.change_asset_status(v_id, v_status, p_changes ->> 'employee_email', p_changes ->> 'employee_name', 'Bulk edit');
      end if;
      v_new := public.apply_asset_changes(v_id, v_fields, 'Bulk edit');
      if v_status is not null and not v_first then
        v_new := public.change_asset_status(v_id, v_status, p_changes ->> 'employee_email', p_changes ->> 'employee_name', 'Bulk edit');
      end if;
      perform set_config('app.retag', 'off', true);
      v_results := v_results || jsonb_build_object('id', v_id, 'ok', true, 'old_tag', v_old_tag, 'asset_tag', v_new.asset_tag);
    exception when others then
      perform set_config('app.retag', 'off', true);
      perform set_config('app.asset_rpc', 'off', true);
      v_results := v_results || jsonb_build_object('id', v_id, 'ok', false, 'old_tag', v_old_tag,
        'error', case when sqlstate = '23505' then 'Serial number already exists in that category' else sqlerrm end);
    end;
  end loop;
  return v_results;
end $$;

-- ---------------------------------------------------------------------
-- Stock upload with status. Extra keys: status, employee_email, employee_name.
--   status blank → new items are available, existing items keep their status
--   employee_email with a blank status → assigned
-- ---------------------------------------------------------------------
create or replace function public.bulk_import_stock(
  p_rows             jsonb,
  p_default_company  text    default null,
  p_update_existing  boolean default true
) returns jsonb language plpgsql set search_path = public as $$
declare
  r         jsonb;
  i         integer := 0;
  v_row     integer;
  v_results jsonb := '[]'::jsonb;
  v_company text;
  v_catname text;
  v_cat     uuid;
  v_loc     uuid;
  v_locname text;
  v_tag     text;
  v_serial  text;
  v_status  public.asset_status;
  v_email   text;
  v_name    text;
  v_first   boolean;
  v_n       integer;
  v_match   uuid;
  v_old_tag text;
  v_changes jsonb;
  v_asset   public.assets;
  v_prev    public.assets;
begin
  perform public.require_admin();
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'Expected an array of rows'; end if;

  for r in select value from jsonb_array_elements(p_rows) loop
    i := i + 1;
    v_row := coalesce((r ->> '_row')::integer, i);
    begin
      v_company := upper(nullif(btrim(r ->> 'company'), ''));
      if v_company is not null and not exists (select 1 from public.companies where code = v_company) then
        raise exception 'Unknown company "%"', v_company;
      end if;
      v_catname := nullif(btrim(r ->> 'category'), '');
      v_tag     := upper(nullif(btrim(r ->> 'asset_tag'), ''));
      v_serial  := nullif(btrim(r ->> 'serial_number'), '');
      v_status  := public.parse_asset_status(r ->> 'status');
      v_email   := nullif(lower(btrim(r ->> 'employee_email')), '');
      v_name    := nullif(btrim(r ->> 'employee_name'), '');
      if v_email is not null and v_status is null then v_status := 'assigned'; end if;
      if v_status = 'assigned' and v_email is null then raise exception 'Employee email is required for assigned items'; end if;
      if v_email is not null and v_status <> 'assigned' then raise exception 'Only assigned items can have an employee email'; end if;
      v_first := v_status in ('available', 'in_repair', 'damaged');

      v_loc := null;
      v_locname := nullif(btrim(r ->> 'location'), '');
      if v_locname is not null then
        select id into v_loc from public.locations where lower(name) = lower(v_locname);
        if v_loc is null then
          insert into public.locations (name) values (v_locname) returning id into v_loc;
        end if;
      end if;

      -- Find an existing asset for this row
      v_match := null;
      if v_tag is not null then
        select id into v_match from public.assets where asset_tag = v_tag;
      end if;
      if v_match is null and v_serial is not null then
        select count(*) into v_n from public.assets where lower(serial_number) = lower(v_serial);
        if v_n = 1 then
          select id into v_match from public.assets where lower(serial_number) = lower(v_serial);
        elsif v_n > 1 then
          select a.id into v_match from public.assets a join public.categories c on c.id = a.category_id
           where lower(a.serial_number) = lower(v_serial)
             and v_catname is not null and (lower(c.name) = lower(v_catname) or c.code = upper(v_catname))
           limit 1;
          if v_match is null then
            raise exception 'Serial % exists in % categories, fill in the category to pick one', v_serial, v_n;
          end if;
        end if;
      end if;

      if v_match is not null then
        select asset_tag into v_old_tag from public.assets where id = v_match;
        if not p_update_existing then
          v_results := v_results || jsonb_build_object('row', v_row, 'ok', true, 'action', 'skipped', 'asset_tag', v_old_tag);
        else
          v_changes := '{}'::jsonb;
          if v_company is not null then v_changes := v_changes || jsonb_build_object('company_code', v_company); end if;
          if v_catname is not null then v_changes := v_changes || jsonb_build_object('category_id', public.find_or_create_category(v_catname)); end if;
          if v_loc     is not null then v_changes := v_changes || jsonb_build_object('location_id', v_loc); end if;
          if v_serial  is not null then v_changes := v_changes || jsonb_build_object('serial_number', v_serial); end if;
          if nullif(btrim(r ->> 'brand'), '') is not null then v_changes := v_changes || jsonb_build_object('brand', r ->> 'brand'); end if;
          if nullif(btrim(r ->> 'model'), '') is not null then v_changes := v_changes || jsonb_build_object('model', r ->> 'model'); end if;
          if nullif(btrim(r ->> 'notes'), '') is not null then v_changes := v_changes || jsonb_build_object('notes', r ->> 'notes'); end if;

          select * into v_prev from public.assets where id = v_match;
          if v_status is not null and v_first then
            perform public.change_asset_status(v_match, v_status, v_email, v_name, 'Stock import');
          end if;
          v_asset := public.apply_asset_changes(v_match, v_changes, 'Updated by stock import');
          if v_status is not null and not v_first then
            v_asset := public.change_asset_status(v_match, v_status, v_email, v_name, 'Stock import');
          end if;
          v_results := v_results || jsonb_build_object('row', v_row, 'ok', true,
            'action', case when (v_prev.asset_tag, v_prev.company_code, v_prev.category_id, v_prev.location_id,
                                 v_prev.brand, v_prev.model, v_prev.serial_number, v_prev.notes, v_prev.status, v_prev.employee_id)
                           is distinct from
                                (v_asset.asset_tag, v_asset.company_code, v_asset.category_id, v_asset.location_id,
                                 v_asset.brand, v_asset.model, v_asset.serial_number, v_asset.notes, v_asset.status, v_asset.employee_id)
                           then 'updated' else 'unchanged' end,
            'old_tag', v_old_tag, 'asset_tag', v_asset.asset_tag);
        end if;
      else
        v_company := coalesce(v_company, upper(nullif(btrim(p_default_company), '')));
        if v_company is null or not exists (select 1 from public.companies where code = v_company) then
          raise exception 'Company is required for new items';
        end if;
        v_cat := public.find_or_create_category(v_catname);

        perform set_config('app.allow_blank_serial', 'on', true);
        insert into public.assets (asset_tag, company_code, category_id, brand, model, serial_number, location_id, notes)
        values (
          v_tag, v_company, v_cat,
          nullif(btrim(r ->> 'brand'), ''), nullif(btrim(r ->> 'model'), ''), v_serial,
          v_loc, nullif(btrim(r ->> 'notes'), '')
        ) returning * into v_asset;
        perform set_config('app.allow_blank_serial', 'off', true);
        if v_status is not null and v_status <> 'available' then
          v_asset := public.change_asset_status(v_asset.id, v_status, v_email, v_name, 'Stock import');
        end if;
        v_results := v_results || jsonb_build_object('row', v_row, 'ok', true, 'action', 'added', 'asset_tag', v_asset.asset_tag);
      end if;
    exception
      when unique_violation then
        perform set_config('app.allow_blank_serial', 'off', true);
        perform set_config('app.asset_rpc', 'off', true);
        v_results := v_results || jsonb_build_object('row', v_row, 'ok', false,
          'error', case when sqlerrm like '%serial%' then 'Serial number already exists in that category' else 'Asset ID already exists' end);
      when others then
        perform set_config('app.allow_blank_serial', 'off', true);
        perform set_config('app.asset_rpc', 'off', true);
        v_results := v_results || jsonb_build_object('row', v_row, 'ok', false, 'error', sqlerrm);
    end;
  end loop;
  return v_results;
end $$;

revoke execute on function public.change_asset_status(uuid, public.asset_status, text, text, text) from public, anon;
revoke execute on function public.parse_asset_status(text)                                          from public, anon;
grant  execute on function public.change_asset_status(uuid, public.asset_status, text, text, text) to authenticated;
grant  execute on function public.parse_asset_status(text)                                          to authenticated;

notify pgrst, 'reload schema';
