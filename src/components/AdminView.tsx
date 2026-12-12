import { useState } from 'react';
import { Download, FileSpreadsheet } from 'lucide-react';
import {
  exportAdminConsolidatedToExcel,
  exportOrdersToExcel,
} from '../domain/excelExport';
import { formatMxn, formatMxnCurrency } from '../domain/money';
import {
  getBranchDisplayName,
  getOpenShift,
  getOrderPendingCents,
} from '../domain/rules';
import type { BranchId, DemoState } from '../domain/types';

type ReportDatePreset = 'todo' | 'hoy' | '7dias' | 'mes' | 'rango';
type ReportServiceFilter = 'todos' | 'autoservicio' | 'encargo';

interface AdminViewProps {
  state: DemoState;
  branches: BranchId[];
  activeBranchId: BranchId;
}

function matchesReportDate(
  iso: string,
  preset: ReportDatePreset,
  customFrom: string,
  customTo: string,
): boolean {
  if (preset === 'todo') return true;
  const date = new Date(iso);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (preset === 'hoy') {
    return date >= startToday;
  }
  if (preset === '7dias') {
    const startWeek = new Date(startToday);
    startWeek.setDate(startWeek.getDate() - 6);
    return date >= startWeek;
  }
  if (preset === 'mes') {
    const startMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    return date >= startMonth;
  }
  // custom range
  const dayStr = iso.slice(0, 10);
  if (customFrom && dayStr < customFrom) return false;
  if (customTo && dayStr > customTo) return false;
  return true;
}

export function AdminView({
  state,
  branches,
  activeBranchId,
}: AdminViewProps) {
  const [datePreset, setDatePreset] = useState<ReportDatePreset>('todo');
  const [serviceFilter, setServiceFilter] = useState<ReportServiceFilter>('todos');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');

  const filteredOrders = state.orders.filter((order) => {
    if (!branches.includes(order.branchId)) return false;
    if (serviceFilter !== 'todos' && order.serviceType !== serviceFilter) return false;
    return matchesReportDate(order.createdAt, datePreset, customFrom, customTo);
  });

  const byBranch = branches.map((branchId) => {
    const branchOrders = filteredOrders.filter((o) => o.branchId === branchId);
    const orderIds = new Set(branchOrders.map((o) => o.id));
    const confirmed = { efectivo: 0, tarjeta: 0, transferencia: 0 };
    let pendingCents = branchOrders.reduce((sum, o) => sum + getOrderPendingCents(state, o.id), 0);

    for (const line of state.paymentLines) {
      if (line.status !== 'confirmado' || !orderIds.has(line.orderId)) continue;
      confirmed[line.method] += line.amountCents;
    }

    const openShift = getOpenShift(state, branchId);
    return {
      branchId,
      branchName: getBranchDisplayName(state, branchId),
      cashCents: confirmed.efectivo,
      cardCents: confirmed.tarjeta,
      transferCents: confirmed.transferencia,
      pendingCents,
      totalConfirmedCents: confirmed.efectivo + confirmed.tarjeta + confirmed.transferencia,
      orderCount: branchOrders.length,
      openShiftNumber: openShift?.number ?? null,
    };
  });

  const totals = byBranch.reduce(
    (acc, row) => ({
      cashCents: acc.cashCents + row.cashCents,
      cardCents: acc.cardCents + row.cardCents,
      transferCents: acc.transferCents + row.transferCents,
      pendingCents: acc.pendingCents + row.pendingCents,
      totalConfirmedCents: acc.totalConfirmedCents + row.totalConfirmedCents,
      orderCount: acc.orderCount + row.orderCount,
    }),
    {
      cashCents: 0,
      cardCents: 0,
      transferCents: 0,
      pendingCents: 0,
      totalConfirmedCents: 0,
      orderCount: 0,
    },
  );

  const hasFilters = datePreset !== 'todo' || serviceFilter !== 'todos';

  function exportReport() {
    const header = 'Sucursal,Folios,Efectivo MXN,Tarjeta MXN,Transferencia MXN,Pendiente MXN,Total confirmado MXN';
    const money = (cents: number) => (cents / 100).toFixed(2);
    const rows = byBranch.map((row) => [
      row.branchName, row.orderCount, money(row.cashCents), money(row.cardCents),
      money(row.transferCents), money(row.pendingCents), money(row.totalConfirmedCents),
    ].join(','));
    const csv = new Blob(['\uFEFF', [header, ...rows].join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(csv);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `horeb360-reporte-${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }} data-tour="admin-panel">
        <section className="card">
          <h2 className="card-title">
            <span>
              {branches.length > 1
                ? `Cobros consolidados (${branches.length} sucursales)`
                : `Cobros · ${getBranchDisplayName(state, branches[0] ?? activeBranchId)}`}
            </span>
            <div className="card-title-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() =>
                  hasFilters
                    ? exportOrdersToExcel(state, filteredOrders, 'reporte-filtrado')
                    : exportAdminConsolidatedToExcel(state, branches)
                }
              >
                <FileSpreadsheet size={16} aria-hidden="true" />{' '}
                {hasFilters ? 'Exportar filtro (.xlsx)' : 'Exportar Excel (.xlsx)'}
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={exportReport}>
                <Download size={15} aria-hidden="true" /> CSV
              </button>
            </div>
          </h2>

          {/* Report Filters (Date Range + Service Type) */}
          <div className="report-filters-bar">
            <div className="filter-pills-bar" style={{ marginBottom: 0 }} role="group" aria-label="Periodo del reporte">
              {(
                [
                  { id: 'todo', label: 'Todo' },
                  { id: 'hoy', label: 'Hoy' },
                  { id: '7dias', label: '7 días' },
                  { id: 'mes', label: 'Este mes' },
                  { id: 'rango', label: 'Rango' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`filter-pill${datePreset === p.id ? ' active' : ''}`}
                  aria-pressed={datePreset === p.id}
                  onClick={() => setDatePreset(p.id)}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="view-toggle-group" role="group" aria-label="Tipo de servicio">
              {(
                [
                  { id: 'todos', label: 'Todos' },
                  { id: 'autoservicio', label: 'Autoservicio' },
                  { id: 'encargo', label: 'Encargo' },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`view-toggle-btn${serviceFilter === s.id ? ' active' : ''}`}
                  aria-pressed={serviceFilter === s.id}
                  onClick={() => setServiceFilter(s.id)}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          {datePreset === 'rango' && (
            <div className="cash-controls" style={{ marginBottom: 12 }}>
              <label className="field" style={{ maxWidth: 180 }}>
                Desde
                <input
                  type="date"
                  className="input input-sm"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                />
              </label>
              <label className="field" style={{ maxWidth: 180 }}>
                Hasta
                <input
                  type="date"
                  className="input input-sm"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                />
              </label>
            </div>
          )}

          <div className="metrics-grid">
            <div className="metric-box">
              <div className="metric-label">Total confirmado</div>
              <div className="metric-value">{formatMxnCurrency(totals.totalConfirmedCents)}</div>
            </div>
            <div className="metric-box">
              <div className="metric-label">Efectivo</div>
              <div className="metric-value">{formatMxnCurrency(totals.cashCents)}</div>
            </div>
            <div className="metric-box">
              <div className="metric-label">Tarjeta</div>
              <div className="metric-value">{formatMxnCurrency(totals.cardCents)}</div>
            </div>
            <div className="metric-box">
              <div className="metric-label">Transferencia</div>
              <div className="metric-value">{formatMxnCurrency(totals.transferCents)}</div>
            </div>
            <div className="metric-box">
              <div className="metric-label">Por cobrar</div>
              <div className="metric-value" style={{ color: totals.pendingCents > 0 ? 'var(--warning)' : 'inherit' }}>
                {formatMxnCurrency(totals.pendingCents)}
              </div>
            </div>
          </div>

          <div className="table-wrap stacked-table">
            <table role="table">
              <thead role="rowgroup">
                <tr role="row">
                  <th role="columnheader">Sucursal</th>
                  <th role="columnheader">Turno activo</th>
                  <th role="columnheader" className="num">Folios</th>
                  <th role="columnheader" className="num">Efectivo</th>
                  <th role="columnheader" className="num">Tarjeta</th>
                  <th role="columnheader" className="num">Transferencia</th>
                  <th role="columnheader" className="num">Pendiente</th>
                  <th role="columnheader" className="num">Total confirmado</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {byBranch.map((row) => (
                  <tr role="row" key={row.branchId}>
                    <td role="cell" data-row-heading>
                      <strong>{row.branchName}</strong>
                    </td>
                    <td role="cell" data-label="Turno activo">
                      {row.openShiftNumber ? (
                        <span className="badge badge-success">Turno #{row.openShiftNumber}</span>
                      ) : (
                        <span className="badge badge-warning">Cerrada</span>
                      )}
                    </td>
                    <td role="cell" data-label="Folios" className="num">{row.orderCount}</td>
                    <td role="cell" data-label="Efectivo" className="num">{formatMxn(row.cashCents)}</td>
                    <td role="cell" data-label="Tarjeta" className="num">{formatMxn(row.cardCents)}</td>
                    <td role="cell" data-label="Transferencia" className="num">{formatMxn(row.transferCents)}</td>
                    <td role="cell" data-label="Pendiente" className="num">{formatMxn(row.pendingCents)}</td>
                    <td role="cell" data-label="Total confirmado" className="num">
                      <strong>{formatMxnCurrency(row.totalConfirmedCents)}</strong>
                    </td>
                  </tr>
                ))}
                {byBranch.length > 1 && (
                  <tr role="row" style={{ background: 'var(--surface-alt)', fontWeight: 800 }}>
                    <td role="cell" data-row-heading colSpan={2}>Total general</td>
                    <td role="cell" data-label="Folios" className="num">{totals.orderCount}</td>
                    <td role="cell" data-label="Efectivo" className="num">{formatMxn(totals.cashCents)}</td>
                    <td role="cell" data-label="Tarjeta" className="num">{formatMxn(totals.cardCents)}</td>
                    <td role="cell" data-label="Transferencia" className="num">{formatMxn(totals.transferCents)}</td>
                    <td role="cell" data-label="Pendiente" className="num">{formatMxn(totals.pendingCents)}</td>
                    <td role="cell" data-label="Total confirmado" className="num">{formatMxnCurrency(totals.totalConfirmedCents)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
    </div>
  );
}
