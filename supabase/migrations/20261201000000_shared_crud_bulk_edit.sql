-- Shared company, asset/user/employee CRUD, bulk edit with re-tagging, and
-- stock import that updates existing items instead of rejecting them.

-- =====================================================================
-- 1. Shared company (assets that belong to neither AS nor CL)
-- =====================================================================
insert into public.companies (code, name) values ('SHARED', 'Shared')
on conflict (code) do update set name = excluded.name;

-- =====================================================================
-- 2. Asset ID follows the category and company.
--    When the category or company of an asset changes and its ID is an
--    auto-generated one (e.g. AS-LAP-00001), it gets a new ID for the new
--    category/company (e.g. AS-MON-00004). Custom IDs are left alone.
-- =====================================================================
create or replace function public.assets_before_write()
returns trigger language plpgsql set search_path = public as $$
declare
  v_old_code text;
begin
  new.serial_number := nullif(btrim(new.serial_number), '');
  new.asset_tag     := upper(nullif(btrim(new.asset_tag), ''));

  if tg_op = 'UPDATE'
     and (new.category_id is distinct from old.category_id or new.company_code is distinct from old.company_code)
     and new.asset_tag is not distinct from old.asset_tag
  then
    select code into v_old_code from public.categories where id = old.category_id;
    if old.asset_tag ~ ('^' || old.company_code || '-' || v_old_code || '-[0-9]+$') then
      new.asset_tag := null;
    end if;
  end if;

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

-- =====================================================================
-- 3. Apply a set of field changes to one asset and record them in history.
--    p_changes keys (present = change it): company_code, category_id,
--    location_id, brand, model, serial_number, supplier, notes,
--    purchase_date, purchase_cost, warranty_end. Blank text clears a field;
--    blank company/category is ignored.
-- =====================================================================
create or replace function public.apply_asset_changes(p_asset_id uuid, p_changes jsonb, p_source text default 'Edited')
returns public.assets language plpgsql set search_path = public as $$
declare
  v_old     public.assets;
  v_new     public.assets;
  v_company text;
  v_cat     uuid;
  v_loc     uuid;
  v_notes   text[] := '{}';
  c         jsonb := coalesce(p_changes, '{}'::jsonb);
begin
  perform public.require_admin();
  select * into v_old from public.assets where id = p_asset_id for update;
  if not found then raise exception 'Asset not found'; end if;

  v_company := coalesce(upper(nullif(btrim(c ->> 'company_code'), '')), v_old.company_code);
  if not exists (select 1 from public.companies where code = v_company) then
    raise exception 'Unknown company "%"', v_company;
  end if;
  v_cat := coalesce(nullif(btrim(c ->> 'category_id'), '')::uuid, v_old.category_id);
  v_loc := case when c ? 'location_id' then nullif(btrim(c ->> 'location_id'), '')::uuid else v_old.location_id end;

  if v_company <> v_old.company_code and v_old.status in ('assigned', 'lost', 'retired') then
    raise exception '% cannot move to another company while %', v_old.asset_tag, v_old.status;
  end if;

  perform set_config('app.asset_rpc', 'on', true);
  update public.assets set
    company_code  = v_company,
    category_id   = v_cat,
    location_id   = v_loc,
    brand         = case when c ? 'brand'         then nullif(btrim(c ->> 'brand'), '')         else brand end,
    model         = case when c ? 'model'         then nullif(btrim(c ->> 'model'), '')         else model end,
    serial_number = case when c ? 'serial_number' then nullif(btrim(c ->> 'serial_number'), '') else serial_number end,
    supplier      = case when c ? 'supplier'      then nullif(btrim(c ->> 'supplier'), '')      else supplier end,
    notes         = case when c ? 'notes'         then nullif(btrim(c ->> 'notes'), '')         else notes end,
    purchase_date = case when c ? 'purchase_date' then nullif(btrim(c ->> 'purchase_date'), '')::date    else purchase_date end,
    purchase_cost = case when c ? 'purchase_cost' then nullif(btrim(c ->> 'purchase_cost'), '')::numeric else purchase_cost end,
    warranty_end  = case when c ? 'warranty_end'  then nullif(btrim(c ->> 'warranty_end'), '')::date     else warranty_end end,
    updated_at    = now()
  where id = p_asset_id
  returning * into v_new;

  if v_new.asset_tag     is distinct from v_old.asset_tag     then v_notes := array_append(v_notes, format('asset ID %s → %s', v_old.asset_tag, v_new.asset_tag)); end if;
  if v_new.category_id   is distinct from v_old.category_id   then
    v_notes := array_append(v_notes, format('category %s → %s',
      (select name from public.categories where id = v_old.category_id), (select name from public.categories where id = v_new.category_id)));
  end if;
  if v_new.brand         is distinct from v_old.brand         then v_notes := array_append(v_notes, 'brand'::text); end if;
  if v_new.model         is distinct from v_old.model         then v_notes := array_append(v_notes, 'model'::text); end if;
  if v_new.serial_number is distinct from v_old.serial_number then v_notes := array_append(v_notes, format('serial %s → %s', coalesce(v_old.serial_number, '—'), coalesce(v_new.serial_number, '—'))); end if;
  if v_new.supplier      is distinct from v_old.supplier      then v_notes := array_append(v_notes, 'supplier'::text); end if;
  if v_new.notes         is distinct from v_old.notes         then v_notes := array_append(v_notes, 'notes'::text); end if;
  if v_new.purchase_date is distinct from v_old.purchase_date then v_notes := array_append(v_notes, 'purchase date'::text); end if;
  if v_new.purchase_cost is distinct from v_old.purchase_cost then v_notes := array_append(v_notes, 'purchase cost'::text); end if;
  if v_new.warranty_end  is distinct from v_old.warranty_end  then v_notes := array_append(v_notes, 'warranty'::text); end if;

  if v_new.company_code <> v_old.company_code or v_new.location_id is distinct from v_old.location_id then
    insert into public.asset_movements (asset_id, movement_type, company_code, from_status, to_status,
                                        from_company, to_company, from_location_id, to_location_id, notes)
    values (v_new.id, 'transferred', v_old.company_code, v_old.status, v_new.status,
            v_old.company_code, v_new.company_code, v_old.location_id, v_new.location_id, p_source);
  end if;
  if array_length(v_notes, 1) > 0 then
    insert into public.asset_movements (asset_id, movement_type, company_code, from_status, to_status, notes)
    values (v_new.id, 'updated', v_new.company_code, v_new.status, v_new.status, p_source || ': ' || array_to_string(v_notes, ', '));
  end if;
  perform set_config('app.asset_rpc', 'off', true);
  return v_new;
end $$;

-- Bulk edit from the Assets page. Returns one result per asset.
create or replace function public.bulk_update_assets(p_ids uuid[], p_changes jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_id      uuid;
  v_old_tag text;
  v_new     public.assets;
  v_results jsonb := '[]'::jsonb;
begin
  perform public.require_admin();
  foreach v_id in array coalesce(p_ids, '{}') loop
    select asset_tag into v_old_tag from public.assets where id = v_id;
    begin
      v_new := public.apply_asset_changes(v_id, p_changes, 'Bulk edit');
      v_results := v_results || jsonb_build_object('id', v_id, 'ok', true, 'old_tag', v_old_tag, 'asset_tag', v_new.asset_tag);
    exception when others then
      perform set_config('app.asset_rpc', 'off', true);
      v_results := v_results || jsonb_build_object('id', v_id, 'ok', false, 'old_tag', v_old_tag,
        'error', case when sqlstate = '23505' then 'Serial number already exists in that category' else sqlerrm end);
    end;
  end loop;
  return v_results;
end $$;

-- =====================================================================
-- 4. Delete assets (admins). Assigned assets must be returned first.
--    Their history and audit lines are removed with them.
-- =====================================================================
drop policy if exists admin_delete on public.assets;
create policy admin_delete on public.assets for delete to authenticated using (public.is_admin());

create or replace function public.delete_assets(p_ids uuid[])
returns integer language plpgsql set search_path = public as $$
declare
  v_tags text;
  v_n    integer;
begin
  perform public.require_admin();
  select string_agg(asset_tag, ', ' order by asset_tag) into v_tags
    from public.assets where id = any(p_ids) and status = 'assigned';
  if v_tags is not null then
    raise exception 'Return these assets before deleting them: %', v_tags;
  end if;
  delete from public.assets where id = any(p_ids);
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- =====================================================================
-- 5. Stock import that updates existing items.
--    A row matches an existing asset by asset_tag, else by serial number
--    (narrowed by category when the serial exists in several categories).
--    Matched rows update only the cells that are filled in; new rows are
--    added to stock. Blank company → p_default_company for new rows only.
-- =====================================================================
drop function if exists public.bulk_import_stock(jsonb);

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
          v_asset := public.apply_asset_changes(v_match, v_changes, 'Updated by stock import');
          v_results := v_results || jsonb_build_object('row', v_row, 'ok', true,
            'action', case when (v_prev.asset_tag, v_prev.company_code, v_prev.category_id, v_prev.location_id,
                                 v_prev.brand, v_prev.model, v_prev.serial_number, v_prev.notes)
                           is distinct from
                                (v_asset.asset_tag, v_asset.company_code, v_asset.category_id, v_asset.location_id,
                                 v_asset.brand, v_asset.model, v_asset.serial_number, v_asset.notes)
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

-- =====================================================================
-- 6. Employees can be deleted. History keeps the entries without the link.
-- =====================================================================
alter table public.asset_movements drop constraint if exists asset_movements_employee_id_fkey;
alter table public.asset_movements add constraint asset_movements_employee_id_fkey
  foreign key (employee_id) references public.employees (id) on delete set null;
alter table public.audit_items drop constraint if exists audit_items_expected_employee_id_fkey;
alter table public.audit_items add constraint audit_items_expected_employee_id_fkey
  foreign key (expected_employee_id) references public.employees (id) on delete set null;

-- =====================================================================
-- 7. App users (logins): create, reset password, delete — admins only.
-- =====================================================================
create or replace function public.admin_create_user(
  p_email     text,
  p_password  text,
  p_full_name text default null,
  p_role      public.app_role default 'viewer'
) returns uuid language plpgsql security definer set search_path = public, auth as $$
declare
  v_id    uuid := gen_random_uuid();
  v_email text := lower(btrim(p_email));
begin
  perform public.require_admin();
  if v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'A valid email address is required'; end if;
  if length(coalesce(p_password, '')) < 6 then raise exception 'Password must be at least 6 characters'; end if;
  if exists (select 1 from auth.users where lower(email) = v_email) then raise exception 'A user with this email already exists'; end if;

  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                          confirmation_token, email_change, email_change_token_new, recovery_token)
  values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
          extensions.crypt(p_password, extensions.gen_salt('bf')), now(),
          '{"provider":"email","providers":["email"]}'::jsonb,
          jsonb_build_object('full_name', nullif(btrim(p_full_name), '')), now(), now(), '', '', '', '');

  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), v_id, v_id::text,
          jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true),
          'email', now(), now(), now());

  -- handle_new_user created the profile; set the requested role and name
  update public.profiles
     set role = coalesce(p_role, 'viewer'), full_name = coalesce(nullif(btrim(p_full_name), ''), full_name)
   where id = v_id;
  return v_id;
end $$;

create or replace function public.admin_set_password(p_user_id uuid, p_password text)
returns void language plpgsql security definer set search_path = public, auth as $$
begin
  perform public.require_admin();
  if length(coalesce(p_password, '')) < 6 then raise exception 'Password must be at least 6 characters'; end if;
  update auth.users
     set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')),
         email_confirmed_at = coalesce(email_confirmed_at, now()),
         updated_at = now()
   where id = p_user_id;
  if not found then raise exception 'User not found'; end if;
end $$;

create or replace function public.admin_delete_user(p_user_id uuid)
returns void language plpgsql security definer set search_path = public, auth as $$
begin
  perform public.require_admin();
  if p_user_id = auth.uid() then raise exception 'You cannot delete your own account'; end if;
  delete from auth.users where id = p_user_id;
  if not found then raise exception 'User not found'; end if;
end $$;

-- =====================================================================
-- Permissions
-- =====================================================================
revoke execute on function public.apply_asset_changes(uuid, jsonb, text)            from public, anon;
revoke execute on function public.bulk_update_assets(uuid[], jsonb)                 from public, anon;
revoke execute on function public.delete_assets(uuid[])                             from public, anon;
revoke execute on function public.bulk_import_stock(jsonb, text, boolean)           from public, anon;
revoke execute on function public.admin_create_user(text, text, text, public.app_role) from public, anon;
revoke execute on function public.admin_set_password(uuid, text)                    from public, anon;
revoke execute on function public.admin_delete_user(uuid)                           from public, anon;
grant execute on function public.apply_asset_changes(uuid, jsonb, text)            to authenticated;
grant execute on function public.bulk_update_assets(uuid[], jsonb)                 to authenticated;
grant execute on function public.delete_assets(uuid[])                             to authenticated;
grant execute on function public.bulk_import_stock(jsonb, text, boolean)           to authenticated;
grant execute on function public.admin_create_user(text, text, text, public.app_role) to authenticated;
grant execute on function public.admin_set_password(uuid, text)                    to authenticated;
grant execute on function public.admin_delete_user(uuid)                           to authenticated;

notify pgrst, 'reload schema';
