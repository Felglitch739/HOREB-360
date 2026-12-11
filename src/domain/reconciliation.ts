import { formatMxn, parsePesosToCents } from './money.ts';
import {
  closeShift,
  confirmPaymentLine,
  getBranchInfo,
  getOpenShift,
  getOrderPendingCents,
  getShiftMetrics,
} from './rules.ts';
import type {
  BranchId,
  DemoState,
  NightClosingReport,
  Order,
  PaymentLine,
} from './types.ts';

export interface PendingTransferItem {
  line: PaymentLine;
  order: Order;
}

export interface CsvMatchResult {
  rowNumber: number;
  fecha: string;
  referencia: string;
  concepto: string;
  amountCents: number;
  status: 'exact' | 'ambiguous' | 'unmatched';
  matchedLineId?: string;
  matchedFolio?: string;
  candidateFolios: string[];
  reason: string;
}

export interface CsvParseSummary {
  ok: true;
  rows: CsvMatchResult[];
}

export type CsvParseResult = CsvParseSummary | { ok: false; error: string };

export function getMatamorosDateAndHour(nowIso: string): { localDate: string; hour: number } {
  const date = new Date(nowIso);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Matamoros',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  const localDate = `${get('year')}-${get('month')}-${get('day')}`;
  const rawHour = Number.parseInt(get('hour'), 10);
  const hour = rawHour === 24 ? 0 : rawHour;
  return { localDate, hour };
}

export function runNightClosingForBranch(
  state: DemoState,
  branchId: BranchId,
  options: {
    closingDate?: string;
    now?: string;
    enforce2300Rule?: boolean;
    actorLabel?: string;
  } = {},
):
  | { ok: true; state: DemoState; data: NightClosingReport; alreadyExecuted: boolean }
  | { ok: false; error: string } {
  const now = options.now ?? new Date().toISOString();
  const { localDate, hour } = getMatamorosDateAndHour(now);

  if (options.enforce2300Rule && hour < 23) {
    return {
      ok: false,
      error: `Aún son las ${String(hour).padStart(2, '0')}:00 en ${getBranchInfo(branchId).name}. El cierre automático aplica a partir de las 23:00.`,
    };
  }

  const closingDate = (options.closingDate?.trim() || localDate).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(closingDate)) {
    return { ok: false, error: 'Usa formato YYYY-MM-DD para la fecha de cierre nocturno.' };
  }

  const existing = (state.nightClosings ?? []).find(
    (nc) => nc.branchId === branchId && nc.closingDate === closingDate,
  );
  if (existing) {
    return { ok: true, state, data: existing, alreadyExecuted: true };
  }

  let workingState = state;
  const openShift = getOpenShift(workingState, branchId);
  let wasAutoClosed = false;
  let targetShift = openShift;

  if (openShift) {
    const closed = closeShift(workingState, branchId, null, now);
    if (!closed.ok) return closed;
    workingState = closed.state;
    targetShift = closed.data;
    wasAutoClosed = true;
  } else {
    targetShift = [...workingState.shifts]
      .filter((s) => s.branchId === branchId)
      .sort((a, b) => b.number - a.number)[0];
  }

  const shiftMetrics = targetShift
    ? getShiftMetrics(workingState, targetShift.id)
    : {
        expectedCashCents: 0,
        countedCashCents: null,
        differenceCents: null,
        confirmedCardCents: 0,
        confirmedTransferCents: 0,
        pendingBalanceCents: 0,
        totalConfirmedCents: 0,
      };

  const branchOrders = workingState.orders.filter((o) => o.branchId === branchId);
  const scopedClosingOrders = targetShift
    ? branchOrders.filter((o) => o.shiftId === targetShift.id)
    : branchOrders.filter((o) => o.createdAt.slice(0, 10) <= closingDate);
  const scopedOrderIds = new Set(scopedClosingOrders.map((o) => o.id));
  const pendingTransferCents = workingState.paymentLines
    .filter((p) => scopedOrderIds.has(p.orderId) && p.method === 'transferencia' && p.status === 'pendiente')
    .reduce((sum, p) => sum + p.amountCents, 0);

  const pendingDeliveryOrders = scopedClosingOrders.filter(
    (o) => o.serviceType === 'encargo' && o.encargoStage !== 'entregado',
  );
  const pendingDeliveryCount = pendingDeliveryOrders.length;
  const pendingDeliveryAmountCents = pendingDeliveryOrders.reduce(
    (sum, o) => sum + getOrderPendingCents(workingState, o.id),
    0,
  );

  const branchName = getBranchInfo(branchId).name;
  const actorLabel = options.actorLabel?.trim() || (hour >= 23 && wasAutoClosed ? 'Cierre 23:00' : 'Cierre manual');
  const isNightAuto = hour >= 23 && options.enforce2300Rule !== false;
  const executionTimeLabel = new Date(now).toLocaleTimeString('es-MX', {
    timeZone: 'America/Matamoros',
    hour: '2-digit',
    minute: '2-digit',
  });
  const headerTitle = isNightAuto
    ? 'CIERRE NOCTURNO 23:00 • HOREB 360'
    : `CIERRE DE DÍA (${executionTimeLabel}) • HOREB 360`;
  const reportText = [
    headerTitle,
    `Sucursal: ${branchName} | Fecha: ${closingDate}`,
    `Turno: ${targetShift ? `#${targetShift.number}` : 'Sin turno'} (${wasAutoClosed ? (isNightAuto ? 'Cerrado automáticamente' : 'Cerrado al corte') : 'Ya estaba cerrado manualmente'})`,
    `------------------------------------`,
    `• Efectivo esperado turno: ${formatMxn(shiftMetrics.expectedCashCents)}`,
    `• Efectivo contado: ${shiftMetrics.countedCashCents === null ? 'Sin arqueo' : formatMxn(shiftMetrics.countedCashCents)}`,
    `• Diferencia de caja: ${shiftMetrics.differenceCents === null ? '—' : formatMxn(shiftMetrics.differenceCents)}`,
    `• Tarjeta confirmada turno: ${formatMxn(shiftMetrics.confirmedCardCents)}`,
    `• Transferencia confirmada turno: ${formatMxn(shiftMetrics.confirmedTransferCents)}`,
    `• Total confirmado turno: ${formatMxn(shiftMetrics.totalConfirmedCents)}`,
    `• Transferencias pendientes del turno: ${formatMxn(pendingTransferCents)}`,
    `• Encargos del turno sin entregar: ${pendingDeliveryCount} (${formatMxn(pendingDeliveryAmountCents)})`,
  ].join('\n');

  const report: NightClosingReport = {
    id: `nc-${branchId}-${closingDate}`,
    branchId,
    closingDate,
    shiftId: targetShift?.id ?? null,
    shiftNumber: targetShift?.number ?? null,
    wasAutoClosed,
    expectedCashCents: shiftMetrics.expectedCashCents,
    countedCashCents: shiftMetrics.countedCashCents,
    confirmedCardCents: shiftMetrics.confirmedCardCents,
    confirmedTransferCents: shiftMetrics.confirmedTransferCents,
    pendingTransferCents,
    pendingBalanceCents: shiftMetrics.pendingBalanceCents,
    pendingDeliveryCount,
    pendingDeliveryAmountCents,
    totalConfirmedCents: shiftMetrics.totalConfirmedCents,
    reportText,
    executedAt: now,
    executedBy: actorLabel,
  };

  const nextAudit = [
    {
      id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      branchId,
      category: 'cierre_nocturno' as const,
      message: `Cierre nocturno ${closingDate} registrado (${wasAutoClosed ? `turno #${targetShift?.number} cerrado` : 'corte manual previo respetado'})`,
      actor: actorLabel,
      createdAt: now,
    },
    ...(workingState.auditLogs ?? []),
  ].slice(0, 120);

  return {
    ok: true,
    alreadyExecuted: false,
    data: report,
    state: {
      ...workingState,
      nightClosings: [report, ...(workingState.nightClosings ?? [])],
      auditLogs: nextAudit,
    },
  };
}

export function getPendingTransfersForBranch(state: DemoState, branchId: BranchId): PendingTransferItem[] {
  const orderMap = new Map(
    state.orders.filter((o) => o.branchId === branchId).map((o) => [o.id, o]),
  );
  return state.paymentLines
    .filter((line) => line.method === 'transferencia' && line.status === 'pendiente' && orderMap.has(line.orderId))
    .map((line) => ({ line, order: orderMap.get(line.orderId)! }))
    .sort((a, b) => b.order.createdAt.localeCompare(a.order.createdAt));
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function normalizeHeader(value: string): string {
  return value
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function matchBankTransfersCsv(
  state: DemoState,
  branchId: BranchId,
  csvText: string,
): CsvParseResult {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    return { ok: false, error: 'El archivo CSV debe incluir encabezados y al menos un movimiento.' };
  }

  const headers = splitCsvLine(lines[0]).map(normalizeHeader);
  const idxFecha = headers.findIndex((h) => h === 'fecha' || h === 'date');
  const idxRef = headers.findIndex((h) => h === 'referencia' || h === 'clave' || h === 'ref');
  const idxImporte = headers.findIndex((h) => h === 'importe' || h === 'monto' || h === 'cantidad');
  const idxConcepto = headers.findIndex((h) => h === 'concepto' || h === 'descripcion' || h === 'nota');

  if (idxFecha === -1 || idxRef === -1 || idxImporte === -1) {
    return {
      ok: false,
      error: 'Columnas requeridas: fecha, referencia, importe (opcional: concepto).',
    };
  }

  const pending = getPendingTransfersForBranch(state, branchId);
  const priorReferences = new Set(state.paymentLines
    .filter((line) => line.method === 'transferencia' && line.status === 'confirmado' && line.reference)
    .map((line) => line.reference!.trim().toUpperCase()));
  const preliminary: CsvMatchResult[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const fecha = cols[idxFecha] ?? '';
    const referencia = cols[idxRef] ?? '';
    const concepto = idxConcepto >= 0 ? (cols[idxConcepto] ?? '') : '';
    const amountCents = parsePesosToCents(cols[idxImporte] ?? '');

    if (amountCents === null || amountCents <= 0) {
      return { ok: false, error: `Importe inválido en la fila ${i + 1} (${cols[idxImporte] ?? ''}).` };
    }

    const mentionedFolios = new Set((referencia + ' ' + concepto).toUpperCase().match(/[A-Z]+-\d+/g));
    const byFolio = pending.filter((item) => mentionedFolios.has(item.order.folio.toUpperCase()));
    const byAmount = pending.filter((item) => item.line.amountCents === amountCents);
    const exact = byFolio.filter((item) => item.line.amountCents === amountCents);
    const candidates = byFolio.length > 0 ? byFolio : byAmount;
    const reference = referencia.trim().toUpperCase();
    const alreadyUsed = priorReferences.has(reference);
    const isExact = Boolean(reference) && !alreadyUsed && exact.length === 1 &&
      byFolio.every((item) => item.order.folio === exact[0].order.folio);
    let status: CsvMatchResult['status'] = 'unmatched';
    let reason = 'Sin transferencia pendiente identificable.';
    if (alreadyUsed) {
      status = 'ambiguous';
      reason = 'La referencia ya se usó en un pago confirmado. Revisa el movimiento.';
    } else if (isExact) {
      status = 'exact';
      reason = 'Coincidencia por folio e importe con referencia bancaria.';
    } else if (candidates.length > 0) {
      status = 'ambiguous';
      reason = byFolio.length > 0 && exact.length === 0
        ? 'El folio coincide pero el importe difiere. Revisa el movimiento.'
        : 'Falta una coincidencia inequívoca de folio, importe y referencia.';
    }

    preliminary.push({
      rowNumber: i + 1,
      fecha,
      referencia,
      concepto,
      amountCents,
      status,
      matchedLineId: status === 'exact' ? exact[0].line.id : undefined,
      matchedFolio: status === 'exact' ? exact[0].order.folio : undefined,
      candidateFolios: candidates.map((c) => c.order.folio),
      reason,
    });
  }

  const claimCounts = new Map<string, number>();
  const referenceCounts = new Map<string, number>();
  for (const row of preliminary) {
    const reference = row.referencia.toUpperCase();
    referenceCounts.set(reference, (referenceCounts.get(reference) ?? 0) + 1);
    if (row.matchedLineId) {
      claimCounts.set(row.matchedLineId, (claimCounts.get(row.matchedLineId) ?? 0) + 1);
    }
  }

  const finalRows = preliminary.map((row) => {
    if (row.status === 'exact' && row.matchedLineId &&
        ((claimCounts.get(row.matchedLineId) ?? 0) > 1 ||
         (referenceCounts.get(row.referencia.toUpperCase()) ?? 0) > 1)) {
      return {
        ...row,
        status: 'ambiguous' as const,
        matchedLineId: undefined,
        matchedFolio: undefined,
        reason: 'El folio o la referencia se repiten en el archivo. Revisa el movimiento.',
      };
    }
    return row;
  });

  return { ok: true, rows: finalRows };
}

export function confirmTransferBatch(
  state: DemoState,
  confirmations: Array<{ lineId: string; reference?: string }>,
  actorLabel = 'Conciliación Nu',
  now = new Date().toISOString(),
): { ok: true; state: DemoState; confirmedCount: number } | { ok: false; error: string } {
  if (confirmations.length === 0) {
    return { ok: false, error: 'Selecciona al menos una transferencia verificada para confirmar.' };
  }
  let working = state;
  let count = 0;
  for (const item of confirmations) {
    const line = working.paymentLines.find((payment) => payment.id === item.lineId);
    if (line?.method !== 'transferencia') {
      return { ok: false, error: 'La conciliación por lote requiere líneas de transferencia.' };
    }
    const res = confirmPaymentLine(working, item.lineId, now, {
      reference: item.reference,
      actorLabel,
    });
    if (!res.ok) return res;
    working = res.state;
    count += 1;
  }
  return { ok: true, state: working, confirmedCount: count };
}
