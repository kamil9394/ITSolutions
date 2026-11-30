-- Fix: security_invoker views require SELECT access for authenticated users
-- on both the views and all underlying tables. RLS still restricts row access.

grant usage on schema public to authenticated;

grant select on public.companies, public.categories, public.locations, public.profiles,
                public.employees, public.assets, public.asset_movements, public.audits,
                public.audit_items to authenticated;

grant select on public.v_assets, public.v_movements, public.v_audits,
                public.v_audit_items, public.v_employees to authenticated;

-- Direct writes used by the app are also controlled by the table RLS policies.
grant insert, update, delete on public.companies, public.categories, public.locations,
                                public.employees, public.assets, public.audits,
                                public.audit_items, public.profiles to authenticated;
grant insert on public.asset_movements to authenticated;

insert into public.companies (code, name)
values ('AS', 'AS')
on conflict (code) do update set name = excluded.name;

update public.profiles
set role = 'admin'::public.app_role
where lower(email) = lower('kamilismail9394@gmail.com');
