-- DSV is the combined app scope. AS and CL are the actual inventory companies.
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

insert into public.companies (code, name)
values ('AS', 'AS'), ('CL', 'CL')
on conflict (code) do update set name = excluded.name;

-- Merge legacy DSV stock into AS, retaining existing asset tags and history.
do $$
begin
  update public.asset_tag_counters as target
  set last_value = greatest(target.last_value, source.last_value)
  from public.asset_tag_counters as source
  where source.company_code = 'DSV'
    and target.company_code = 'AS'
    and target.category_id = source.category_id;

  delete from public.asset_tag_counters as source
  where source.company_code = 'DSV'
    and exists (
      select 1
      from public.asset_tag_counters as target
      where target.company_code = 'AS'
        and target.category_id = source.category_id
    );

  update public.asset_tag_counters set company_code = 'AS' where company_code = 'DSV';
  update public.employees set company_code = 'AS' where company_code = 'DSV';

  perform set_config('app.asset_rpc', 'on', true);
  update public.assets set company_code = 'AS' where company_code = 'DSV';
  perform set_config('app.asset_rpc', 'off', true);

  update public.audits set company_code = 'AS' where company_code = 'DSV';
  update public.asset_movements
  set company_code = case when company_code = 'DSV' then 'AS' else company_code end,
      from_company = case when from_company = 'DSV' then 'AS' else from_company end,
      to_company = case when to_company = 'DSV' then 'AS' else to_company end
  where company_code = 'DSV' or from_company = 'DSV' or to_company = 'DSV';
end $$;

delete from public.companies where code = 'DSV';

-- Ensure Kamil's existing Auth account has an admin profile, creating one if needed.
do $$
declare
  target_user auth.users%rowtype;
begin
  select * into target_user
  from auth.users
  where lower(email) = lower('kamilismail9394@gmail.com');

  if not found then
    raise exception 'No Supabase Auth account found for kamilismail9394@gmail.com';
  end if;

  insert into public.profiles (id, email, full_name, role)
  values (
    target_user.id,
    target_user.email,
    coalesce(target_user.raw_user_meta_data ->> 'full_name', split_part(target_user.email, '@', 1)),
    'admin'::public.app_role
  )
  on conflict (id) do update
  set role = 'admin'::public.app_role,
      email = excluded.email,
      full_name = coalesce(public.profiles.full_name, excluded.full_name);
end $$;
