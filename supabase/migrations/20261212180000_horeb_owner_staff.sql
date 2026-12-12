-- Only one Auth user can manage staff. Assign the owner from the database.
create table public.horeb_owner (
  singleton boolean primary key default true check (singleton),
  user_id uuid not null unique references auth.users(id)
);

create table public.horeb_suspended_staff (
  user_id uuid primary key references auth.users(id) on delete cascade
);

alter table public.horeb_owner enable row level security;
alter table public.horeb_suspended_staff enable row level security;
revoke all on public.horeb_owner, public.horeb_suspended_staff from public, anon, authenticated, service_role;
grant select on public.horeb_owner to authenticated, service_role;
create policy horeb_owner_self on public.horeb_owner
  for select to authenticated using ((select auth.uid()) = user_id);

create function public.horeb_staff_directory()
returns table (user_id uuid, email text, permissions jsonb)
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.horeb_owner o where o.user_id = (select auth.uid())) then
    raise insufficient_privilege using message = 'Solo la cuenta propietaria puede administrar usuarios.';
  end if;

  return query
    select u.id, u.email::text,
      coalesce(jsonb_object_agg(m.branch_id, m.role) filter (where m.branch_id is not null), '{}'::jsonb)
    from auth.users u
    left join public.horeb_memberships m on m.user_id = u.id and m.branch_id in ('lomas', 'trevino')
    left join public.horeb_suspended_staff s on s.user_id = u.id
    where u.id <> (select auth.uid()) and u.email is not null
      and (m.user_id is not null or s.user_id is not null)
    group by u.id, u.email
    order by u.email;
end;
$$;

create function public.horeb_apply_staff_permissions(p_target uuid, p_permissions jsonb)
returns void language plpgsql set search_path = ''
as $$
begin
  if jsonb_typeof(p_permissions) is distinct from 'object' or exists (
    select 1 from jsonb_each(p_permissions) as entry(branch_id, role)
    where branch_id not in ('lomas', 'trevino')
      or role not in ('"operator"'::jsonb, '"supervisor"'::jsonb)
  ) then
    raise invalid_parameter_value using message = 'Selecciona un permiso válido por sucursal.';
  end if;

  delete from public.horeb_memberships where user_id = p_target
    and (branch_id in ('lomas', 'trevino') or p_permissions = '{}'::jsonb);

  if p_permissions = '{}'::jsonb then
    insert into public.horeb_suspended_staff(user_id) values (p_target) on conflict do nothing;
  else
    delete from public.horeb_suspended_staff where user_id = p_target;
    insert into public.horeb_memberships(user_id, branch_id, role)
      select p_target, branch_id, role from jsonb_each_text(p_permissions) as entry(branch_id, role);
  end if;
end;
$$;

create function public.horeb_update_staff(p_target uuid, p_permissions jsonb)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.horeb_owner o where o.user_id = (select auth.uid())) then
    raise insufficient_privilege using message = 'Solo la cuenta propietaria puede administrar usuarios.';
  end if;
  if p_target = (select auth.uid()) then
    raise insufficient_privilege using message = 'La cuenta propietaria se administra por separado.';
  end if;

  perform 1 from auth.users u where u.id = p_target and u.email is not null for update;
  if not found or not (
    exists (select 1 from public.horeb_memberships m where m.user_id = p_target and m.branch_id in ('lomas', 'trevino'))
    or exists (select 1 from public.horeb_suspended_staff s where s.user_id = p_target)
  ) then
    raise no_data_found using message = 'No se encontró una cuenta del equipo.';
  end if;

  perform public.horeb_apply_staff_permissions(p_target, p_permissions);
end;
$$;

create function public.horeb_provision_staff()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.horeb_owner o
    where o.user_id::text = new.raw_app_meta_data->>'horeb_created_by'
  ) then
    raise insufficient_privilege;
  end if;
  if new.raw_app_meta_data->'horeb_initial_permissions' = '{}'::jsonb then
    raise invalid_parameter_value;
  end if;
  perform public.horeb_apply_staff_permissions(new.id, new.raw_app_meta_data->'horeb_initial_permissions');
  return new;
end;
$$;

-- Supabase Auth inserts the login and its permissions in one transaction.
create trigger horeb_provision_staff
after insert on auth.users
for each row when (new.raw_app_meta_data ? 'horeb_initial_permissions')
execute function public.horeb_provision_staff();

revoke all on function public.horeb_staff_directory(), public.horeb_update_staff(uuid, jsonb),
  public.horeb_apply_staff_permissions(uuid, jsonb), public.horeb_provision_staff()
  from public, anon, authenticated, service_role;
grant execute on function public.horeb_staff_directory(), public.horeb_update_staff(uuid, jsonb) to authenticated;
