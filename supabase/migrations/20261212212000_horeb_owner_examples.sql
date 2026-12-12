alter table public.horeb_owner
  add column examples_removed_at timestamptz;

create function public.horeb_remove_owner_examples()
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.horeb_owner where user_id = (select auth.uid())) then
    raise insufficient_privilege using message = 'Solo la cuenta propietaria puede retirar la vista de ejemplo.';
  end if;

  update public.horeb_owner
    set examples_removed_at = now()
    where user_id = (select auth.uid()) and examples_removed_at is null;

  return found;
end;
$$;

revoke all on function public.horeb_remove_owner_examples() from public, anon, authenticated, service_role;
grant execute on function public.horeb_remove_owner_examples() to authenticated;
