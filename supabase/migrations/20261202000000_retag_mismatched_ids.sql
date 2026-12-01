-- Asset IDs that no longer match their asset's company/category get renumbered.
--
-- Before 20261201000000, changing an asset's category or company kept its ID, so
-- some assets carry IDs like CL-OTH-00004 while actually being AS laptops. The
-- earlier rule only renumbered IDs that matched the *current* category/company,
-- so those stale IDs looked custom and were never fixed.
--
-- Now an ID counts as auto-generated when it has the form COMPANY-CATEGORY-number
-- with a real company code and category code. Such an ID is renumbered when:
--   * the asset's category or company changes, or
--   * the asset is saved from the edit form or bulk edit and its ID doesn't match.
-- Assign / return / status changes never renumber. Custom IDs (e.g. MYTAG-1) are kept.

create or replace function public.is_auto_tag(p_tag text)
returns boolean language sql stable set search_path = public as $$
  select coalesce(
    p_tag ~ '^[A-Z0-9]{2,10}-[A-Z0-9]{2,6}-[0-9]+$'
    and exists (select 1 from public.companies  where code = split_part(p_tag, '-', 1))
    and exists (select 1 from public.categories where code = split_part(p_tag, '-', 2)),
    false);
$$;

create or replace function public.tag_matches(p_tag text, p_company text, p_category uuid)
returns boolean language sql stable set search_path = public as $$
  select coalesce(p_tag like p_company || '-' || (select code from public.categories where id = p_category) || '-%', false);
$$;

create or replace function public.assets_before_write()
returns trigger language plpgsql set search_path = public as $$
begin
  new.serial_number := nullif(btrim(new.serial_number), '');
  new.asset_tag     := upper(nullif(btrim(new.asset_tag), ''));

  if tg_op = 'UPDATE'
     and new.asset_tag is not distinct from old.asset_tag
     and (
          new.category_id  is distinct from old.category_id
       or new.company_code is distinct from old.company_code
       or not public.in_asset_rpc()                                         -- saved from the edit form
       or coalesce(current_setting('app.retag', true), '') = 'on'          -- bulk edit
     )
     and public.is_auto_tag(old.asset_tag)
     and not public.tag_matches(old.asset_tag, new.company_code, new.category_id)
  then
    new.asset_tag := null;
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

-- Bulk edit also fixes mismatched IDs of the selected assets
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
      perform set_config('app.retag', 'on', true);
      v_new := public.apply_asset_changes(v_id, p_changes, 'Bulk edit');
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

revoke execute on function public.is_auto_tag(text)              from public, anon;
revoke execute on function public.tag_matches(text, text, uuid)  from public, anon;
grant  execute on function public.is_auto_tag(text)              to authenticated;
grant  execute on function public.tag_matches(text, text, uuid)  to authenticated;

notify pgrst, 'reload schema';
