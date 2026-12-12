alter table public.horeb_raffle_draws add column eligible_ticket_codes text[],
  add column eligible_ticket_ids text[];

create function public.horeb_protect_raffle_result()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if current_user = 'service_role' then
    raise insufficient_privilege using message = 'Usa el sorteo oficial para guardar un ganador.';
  end if;
  return new;
end;
$$;

create trigger horeb_protect_raffle_result
before insert or update on public.horeb_raffle_draws
for each row execute function public.horeb_protect_raffle_result();

create function public.horeb_live_raffle(p_year integer, p_tickets text[], p_request uuid)
returns public.horeb_raffle_draws
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  draw_id text := 'live-' || p_request::text;
  existing public.horeb_raffle_draws;
  ticket_ids text[];
  ticket_codes text[];
  winner public.horeb_raffle_tickets;
  total integer;
  random_value bigint;
begin
  if not exists (
    select 1 from public.horeb_memberships m
    where m.user_id = actor and m.role = 'supervisor' and m.branch_id in ('lomas', 'trevino')
  ) then
    raise insufficient_privilege using message = 'Solo Dirección puede realizar el sorteo.';
  end if;
  if p_year is null or p_year not between 2025 and 2100 or p_request is null then
    raise invalid_parameter_value using message = 'El sorteo solicitado no es válido.';
  end if;

  perform pg_advisory_xact_lock(428133, p_year);
  select * into existing from public.horeb_raffle_draws where id = draw_id;
  if found then
    if existing.year <> p_year then
      raise invalid_parameter_value using message = 'La solicitud corresponde a otro sorteo.';
    end if;
    return existing;
  end if;

  select array_agg(t.id order by t.id collate "C"), array_agg(t.ticket_code order by t.id collate "C")
  into ticket_ids, ticket_codes
  from public.horeb_raffle_tickets t
  where t.year = p_year and not exists (
    select 1 from public.horeb_raffle_draws d where d.winner_ticket_id = t.id
  );

  total := coalesce(cardinality(ticket_ids), 0);
  if total = 0 or ticket_ids is distinct from p_tickets then
    raise sqlstate 'P0001' using message = 'Cambió la lista de boletos. Actualiza antes de sortear.';
  end if;

  -- UUID v4 supplies 32 random bits in the first group. Discard the biased tail.
  loop
    random_value := ('x' || left(gen_random_uuid()::text, 8))::bit(32)::bigint;
    exit when random_value < 4294967296 - (4294967296 % total);
  end loop;
  select * into strict winner from public.horeb_raffle_tickets
    where id = ticket_ids[1 + (random_value % total)::integer];

  insert into public.horeb_raffle_draws (
    id, year, drawn_by, winner_ticket_id, winner_ticket_code, winner_customer_id,
    winner_customer_name, winner_customer_phone, eligible_tickets_count, eligible_ticket_codes, eligible_ticket_ids
  ) values (
    draw_id, p_year, coalesce((select email from auth.users where id = actor), actor::text),
    winner.id, winner.ticket_code, winner.customer_id, winner.customer_name, winner.customer_phone,
    total, ticket_codes, ticket_ids
  ) returning * into existing;
  return existing;
end;
$$;

revoke all on function public.horeb_live_raffle(integer, text[], uuid) from public, anon, authenticated, service_role;
grant execute on function public.horeb_live_raffle(integer, text[], uuid) to authenticated;
