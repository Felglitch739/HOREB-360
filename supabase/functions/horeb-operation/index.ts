import { closingRecord } from '../_shared/closingRecord.ts';
import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import { operationRequestSchema } from '../_shared/operationSchema.ts';
import { operate, requiresSupervisor } from '../../../src/domain/operations.ts';
import {
  combineBranches,
  mapDbCustomer,
  mapDbLoyaltyEvent,
  mapDbNightClosing,
  mapDbRaffleDraw,
  mapDbRaffleTicket,
  type BranchRow,
  type DbCustomerRow,
  type DbLoyaltyEventRow,
  type DbNightClosingRow,
  type DbRaffleDrawRow,
  type DbRaffleTicketRow,
} from '../../../src/domain/sharedState.ts';
import { canReprintTicket, getBranchInfo } from '../../../src/domain/rules.ts';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const url = Deno.env.get('SUPABASE_URL')!;
const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
interface SavedResult {
  orderId?: string;
  customerId?: string;
  paymentLineIds?: string[];
}

function buildOperationResponse(row: BranchRow, saved: SavedResult | null, customers: ReturnType<typeof mapDbCustomer>[]) {
  return {
    row,
    order: row.state.orders?.find((o) => o.id === saved?.orderId),
    customer: customers.find((c) => c.id === saved?.customerId),
    paymentLineIds: saved?.paymentLineIds,
  };
}

function addedRecords<T extends { id: string }>(previous: T[], next: T[]): T[] {
  const previousIds = new Set(previous.map((item) => item.id));
  return next.filter((item) => !previousIds.has(item.id));
}

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { headers });
  if (request.method !== 'POST') return reply({ error: 'Método inválido.' }, 405);
  const auth = request.headers.get('Authorization');
  if (!auth?.startsWith('Bearer ')) return reply({ error: 'Inicia sesión para continuar.' }, 401);
  const { data: authData } = await admin.auth.getUser(auth.slice(7));
  if (!authData.user) return reply({ error: 'Tu sesión ya no es válida.' }, 401);

  const raw = await request.text();
  if (raw.length > 32_768) return reply({ error: 'La solicitud es demasiado grande.' }, 413);
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return reply({ error: 'Operación inválida.' }, 400); }
  const parsed = operationRequestSchema.safeParse(body);
  if (!parsed.success) return reply({ error: 'Revisa los datos de la operación.' }, 400);
  const { branch, operation, version, operationId } = parsed.data;
  if (operation.action === 'seedSampleMachines' || operation.action === 'seedSampleCustomers') {
    return reply({ error: 'Carga datos de ejemplo en Modo Práctica.' }, 422);
  }
  if (operation.action === 'runNightClosing' && (operation.closingDate || operation.enforce2300Rule === false)) {
    return reply({ error: 'La simulación de cierre solo está disponible en Modo Práctica.' }, 422);
  }
  const actor = authData.user.id;
  const actorLabel = authData.user.email ?? actor;

  const { data: membership, error: membershipError } = await admin.from('horeb_memberships')
    .select('role').eq('user_id', actor).eq('branch_id', branch).maybeSingle();
  if (membershipError) return reply({ error: 'No se pudo validar tu acceso.' }, 503);
  if (!membership || (requiresSupervisor(operation.action) && membership.role !== 'supervisor')) {
    return reply({ error: 'Tu cuenta no puede realizar esta operación en la sucursal.' }, 403);
  }

  const [previousRes, currentRes, custRes, loyaltyRes, ticketsRes, drawsRes, ncRes] = await Promise.all([
    admin.from('horeb_operations').select('result').eq('operation_id', operationId).eq('branch_id', branch).eq('actor_id', actor).maybeSingle(),
    admin.from('horeb_branch_state').select('branch_id,version,updated_at,state').eq('branch_id', branch).single(),
    admin.from('horeb_customers').select('*'),
    admin.from('horeb_loyalty_events').select('*'),
    admin.from('horeb_raffle_tickets').select('*'),
    admin.from('horeb_raffle_draws').select('*').order('drawn_at', { ascending: false }),
    admin.from('horeb_night_closings').select('*').order('closing_date', { ascending: false }),
  ]);

  const current = currentRes.data;
  if (!current || currentRes.error || previousRes.error || custRes.error || loyaltyRes.error || ticketsRes.error || drawsRes.error || ncRes.error) {
    return reply({ error: 'No se pudo cargar la sucursal.' }, 503);
  }
  const dbCustomers = custRes.data as Array<DbCustomerRow & { updated_at: string }>;
  const prevCustomers = dbCustomers.map(mapDbCustomer);
  if (previousRes.data) return reply(buildOperationResponse(
    current as BranchRow, previousRes.data.result as SavedResult | null, prevCustomers,
  ));
  if (current.version !== version) {
    return reply({ row: current, error: 'Otro equipo actualizó la sucursal. Revisa el estado y vuelve a intentar.' }, 409);
  }

  const prevLoyalty = (loyaltyRes.data as DbLoyaltyEventRow[]).map(mapDbLoyaltyEvent);
  const prevTickets = (ticketsRes.data as DbRaffleTicketRow[]).map(mapDbRaffleTicket);
  const prevDraws = (drawsRes.data as DbRaffleDrawRow[]).map(mapDbRaffleDraw);
  const prevClosings = (ncRes.data as DbNightClosingRow[]).map(mapDbNightClosing);

  const combined = combineBranches([current as BranchRow], {
    customers: prevCustomers,
    loyaltyEvents: prevLoyalty,
    raffleTickets: prevTickets,
    raffleDraws: prevDraws,
    nightClosings: prevClosings,
  });

  if (operation.action === 'reprint') {
    const targetOrder = combined.orders.find((o) => o.id === operation.orderId);
    if (!targetOrder) return reply({ error: 'Orden no encontrada.' }, 404);
    if (!canReprintTicket(combined, targetOrder, membership.role as 'operator' | 'supervisor')) {
      return reply({ error: 'La reimpresión de comprobantes requiere autorización de Supervisión.' }, 403);
    }
  }

  if (operation.action === 'create' && operation.input.folio) {
    const prefix = getBranchInfo(branch).folioPrefix;
    if (!new RegExp('^' + prefix + '-[0-9]{1,12}$').test(operation.input.folio.toUpperCase())) {
      return reply({ error: 'Usa el prefijo ' + prefix + ' y números para el folio.' }, 422);
    }
  }

  const result = operate(combined, branch, operation, {
    role: membership.role as 'operator' | 'supervisor',
    actorLabel,
  });
  if (!result.ok) return reply(result, 422);

  // Guardamos solo estado propio de la sucursal en JSONB; clientes, lealtad y rifa viven en sus tablas globales
  const {
    customers: nextCustomers = [],
    loyaltyEvents: nextLoyalty = [],
    raffleTickets: nextTickets = [],
    raffleDraws: nextDraws = [],
    nightClosings: nextClosings = [],
    ...branchOnlyState
  } = result.state;

  const previousCustomers = new Map(prevCustomers.map((customer) => [customer.id, JSON.stringify(customer)]));
  const customerVersions = new Map(dbCustomers.map((customer) => [customer.id, customer.updated_at]));
  const previousPayments = new Set(combined.paymentLines.map((line) => line.id));
  const latestAudit = branchOnlyState.auditLogs?.[0];
  const previousAudit = combined.auditLogs?.[0];

  const records = {
    customers: nextCustomers.filter((c) => previousCustomers.get(c.id) !== JSON.stringify(c)).map((c) => ({
      expectedUpdatedAt: customerVersions.get(c.id) ?? null,
      row: {
        id: c.id, name: c.name, phone: c.phone, contact_consent: c.contactConsent,
        combos_toward_free: c.combosTowardFree, free_combos_available: c.freeCombosAvailable,
        created_branch_id: c.createdBranchId ?? branch, created_at: c.createdAt,
      },
    })),
    loyaltyEvents: addedRecords(prevLoyalty, nextLoyalty).map((e) => ({
      id: e.id, customer_id: e.customerId, order_id: e.orderId, branch_id: e.branchId,
      event_type: e.eventType, delta: e.delta, note: e.note ?? null, created_at: e.createdAt,
    })),
    raffleTickets: addedRecords(prevTickets, nextTickets).map((t) => ({
      id: t.id, ticket_code: t.ticketCode, year: t.year, customer_id: t.customerId,
      customer_name: t.customerName, customer_phone: t.customerPhone, order_id: t.orderId,
      order_folio: t.orderFolio, branch_id: t.branchId, issued_at: t.issuedAt,
    })),
    raffleDraws: addedRecords(prevDraws, nextDraws).map((d) => ({
      id: d.id, year: d.year, drawn_at: d.drawnAt, drawn_by: d.drawnBy,
      winner_ticket_id: d.winnerTicketId, winner_ticket_code: d.winnerTicketCode,
      winner_customer_id: d.winnerCustomerId, winner_customer_name: d.winnerCustomerName,
      winner_customer_phone: d.winnerCustomerPhone, eligible_tickets_count: d.eligibleTicketsCount,
      notes: d.notes ?? null,
    })),
    nightClosings: addedRecords(prevClosings, nextClosings).map(closingRecord),
    audit: {
      actorLabel,
      category: latestAudit && latestAudit.id !== previousAudit?.id ? latestAudit.category : 'operacion',
      summary: operation.action,
    },
  };
  const saved: SavedResult = {
    orderId: result.order?.id,
    customerId: result.customer?.id,
    paymentLineIds: branchOnlyState.paymentLines.filter((line) => !previousPayments.has(line.id)).map((line) => line.id),
  };
  const { data, error } = await admin.rpc('horeb_commit_operation_with_records', {
    p_branch_id: branch,
    p_expected_version: version,
    p_state: branchOnlyState,
    p_operation_id: operationId,
    p_actor_id: actor,
    p_action: operation.action,
    p_records: records,
    p_result: saved,
  }).maybeSingle<{ branch_row: BranchRow; operation_result: SavedResult | null }>();
  if (error?.code === '40001' || error?.code === '23505' || (!error && !data)) {
    return reply({ error: 'Los datos cambiaron antes de guardar. Actualiza y vuelve a intentar.' }, 409);
  }
  if (error || !data) return reply({ error: 'No se pudo guardar la operación.' }, 503);
  const stored = data.operation_result;
  if (stored?.orderId !== saved.orderId || stored?.customerId !== saved.customerId ||
      data.branch_row.version !== version + 1 ||
      JSON.stringify(stored?.paymentLineIds) !== JSON.stringify(saved.paymentLineIds)) {
    const { data: customers } = await admin.from('horeb_customers').select('*');
    return reply(buildOperationResponse(
      data.branch_row, stored, ((customers ?? []) as DbCustomerRow[]).map(mapDbCustomer),
    ));
  }

  return reply({
    ...buildOperationResponse(data.branch_row, stored, nextCustomers),
    global: {
      customers: nextCustomers,
      loyaltyEvents: nextLoyalty,
      raffleTickets: nextTickets,
      raffleDraws: nextDraws,
      nightClosings: nextClosings,
    },
  });
});
