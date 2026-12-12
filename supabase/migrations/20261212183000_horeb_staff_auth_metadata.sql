-- Auth Admin can attach app metadata after inserting the user, inside the same signup.
create trigger horeb_provision_staff_metadata
after update of raw_app_meta_data on auth.users
for each row when (
  new.raw_app_meta_data ? 'horeb_initial_permissions'
  and not coalesce(old.raw_app_meta_data ? 'horeb_initial_permissions', false)
)
execute function public.horeb_provision_staff();
