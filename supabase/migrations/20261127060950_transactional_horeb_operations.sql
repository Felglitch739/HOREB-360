-- Gastos e insumos comparten la auditoría transaccional del POS.
alter table public.horeb_audit_logs drop constraint horeb_audit_logs_category_check;
alter table public.horeb_audit_logs add constraint horeb_audit_logs_category_check
  check (category in (
    'precio', 'pago', 'ticket', 'caja', 'operacion', 'equipo', 'aviso',
    'lealtad', 'rifa', 'cierre_nocturno', 'conciliacion', 'gasto'
  ));


-- Keep the existing RPC available while the updated Edge Functions are rolled out.
alter table public.horeb_operations add column result jsonb;

create function public.horeb_commit_operation_with_records(
  p_branch_id text, p_expected_version integer, p_state jsonb,
  p_operation_id uuid, p_actor_id uuid, p_action text,
  p_records jsonb, p_result jsonb
) returns table (branch_row jsonb, operation_result jsonb)
language plpgsql security invoker set search_path = ''
as $$
declare
  current_row public.horeb_branch_state;
  recorded public.horeb_operations;
  customer_change jsonb;
  customer_row public.horeb_customers;
  expected_update timestamptz;
begin
  if p_branch_id not in ('lomas', 'trevino') or p_branch_id is null then return; end if;
  if p_actor_id is null and p_action is distinct from 'runNightClosing' then return; end if;

  select * into current_row from public.horeb_branch_state b
    where b.branch_id = p_branch_id for update;
  if not found then return; end if;

  select * into recorded from public.horeb_operations o where o.operation_id = p_operation_id;
  if found then
    if recorded.branch_id = p_branch_id and recorded.actor_id is not distinct from p_actor_id then
      return query select to_jsonb(current_row), recorded.result;
    end if;
    return;
  end if;

  if p_actor_id is null then
    if current_row.version <> p_expected_version then return; end if;
    update public.horeb_branch_state b set state = p_state, version = b.version + 1, updated_at = now()
      where b.branch_id = p_branch_id returning b.* into current_row;
    insert into public.horeb_operations (operation_id, branch_id, action, version)
      values (p_operation_id, p_branch_id, p_action, current_row.version);
  else
    if p_action in ('upsertSupplyItem', 'deleteSupplyItem', 'upsertExpense', 'deleteExpense')
      and not exists (
        select 1 from public.horeb_memberships m where m.branch_id = p_branch_id
          and m.user_id = p_actor_id and m.role = 'supervisor'
      ) then return; end if;

    select * into current_row from public.horeb_commit_operation(
      p_branch_id, p_expected_version, p_state, p_operation_id, p_actor_id, p_action
    );
    if not found then return; end if;
  end if;

  -- Branch versions cannot protect a customer shared by two branches.
  for customer_change in
    select value from jsonb_array_elements(coalesce(p_records->'customers', '[]'::jsonb))
    order by value->'row'->>'id'
  loop
    customer_row := jsonb_populate_record(null::public.horeb_customers, customer_change->'row');
    expected_update := (customer_change->>'expectedUpdatedAt')::timestamptz;
    if expected_update is null then
      insert into public.horeb_customers
        (id, name, phone, contact_consent, combos_toward_free, free_combos_available, created_branch_id, created_at)
      values (customer_row.id, customer_row.name, customer_row.phone, customer_row.contact_consent,
        customer_row.combos_toward_free, customer_row.free_combos_available,
        customer_row.created_branch_id, customer_row.created_at);
    else
      update public.horeb_customers c set name = customer_row.name, phone = customer_row.phone,
        contact_consent = customer_row.contact_consent, combos_toward_free = customer_row.combos_toward_free,
        free_combos_available = customer_row.free_combos_available, updated_at = clock_timestamp()
      where c.id = customer_row.id and c.updated_at = expected_update;
      if not found then
        raise exception using errcode = '40001', message = 'Customer changed before commit';
      end if;
    end if;
  end loop;

  insert into public.horeb_loyalty_events
    select * from jsonb_populate_recordset(null::public.horeb_loyalty_events,
      coalesce(p_records->'loyaltyEvents', '[]'::jsonb));
  insert into public.horeb_raffle_tickets
    select * from jsonb_populate_recordset(null::public.horeb_raffle_tickets,
      coalesce(p_records->'raffleTickets', '[]'::jsonb));
  insert into public.horeb_raffle_draws
    select * from jsonb_populate_recordset(null::public.horeb_raffle_draws,
      coalesce(p_records->'raffleDraws', '[]'::jsonb));
  insert into public.horeb_night_closings
    select * from jsonb_populate_recordset(null::public.horeb_night_closings,
      coalesce(p_records->'nightClosings', '[]'::jsonb));

  if p_records ? 'audit' then
    insert into public.horeb_audit_logs (branch_id, actor_id, actor_label, category, action, summary)
    values (p_branch_id, p_actor_id, p_records->'audit'->>'actorLabel',
      p_records->'audit'->>'category', p_action, p_records->'audit'->>'summary');
  end if;

  update public.horeb_operations set result = p_result where operation_id = p_operation_id;
  return query select to_jsonb(current_row), p_result;
end;
$$;

grant update (result) on public.horeb_operations to service_role;
revoke all on function public.horeb_commit_operation_with_records(text, integer, jsonb, uuid, uuid, text, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.horeb_commit_operation_with_records(text, integer, jsonb, uuid, uuid, text, jsonb, jsonb)
  to service_role;
