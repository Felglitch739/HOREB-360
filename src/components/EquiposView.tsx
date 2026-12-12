import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Activity, CheckCircle2, ChevronRight, Edit3, Plus, Trash2, Unlock, WashingMachine, Wrench, X } from 'lucide-react';
import { getBranchDisplayName, getBranchMachines } from '../domain/rules';
import { buildMockThinqPreviewFeed, formatThinqStateLabel } from '../domain/telemetry';
import type { BranchRole } from '../domain/sharedState';
import type { BranchId, DemoState, Machine, MachineKind, MachineStatus } from '../domain/types';
import { CustomSelect } from './CustomSelect';

import './EquiposView.css';

const TYPICAL_CYCLE_MINUTES = 45;

interface EquiposViewProps {
  state: DemoState;
  branchId: BranchId;
  role: BranchRole;
  onUpsertMachine: (
    branchId: BranchId,
    machine: {
      id?: string;
      code: string;
      name: string;
      kind: MachineKind;
      model?: string;
      serialNumber?: string;
      capacityKg?: number;
    },
  ) => Promise<{ ok: boolean; error?: string }>;
  onDeleteMachine: (
    branchId: BranchId,
    machineId: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  onSeedSampleMachines: (branchId: BranchId) => Promise<{ ok: boolean; error?: string }>;
  onSetMachineStatus: (
    branchId: BranchId,
    machineId: string,
    status: Extract<MachineStatus, 'disponible' | 'fuera_de_servicio'>,
    reason?: string,
  ) => Promise<{ ok: boolean; error?: string }>;
}

const STATUS_LABEL: Record<MachineStatus, string> = {
  disponible: 'Disponible',
  en_uso: 'En uso',
  fuera_de_servicio: 'Fuera de servicio',
};

function cycleEstimate(machine: Machine, now: number) {
  const start = Date.parse(machine.updatedAt);
  if (machine.status !== 'en_uso' || !Number.isFinite(start)) return null;
  const elapsed = Math.max(0, Math.floor((now - start) / 60000));
  const remaining = TYPICAL_CYCLE_MINUTES - elapsed;
  return {
    elapsed,
    percent: Math.min(100, Math.round(elapsed * 100 / TYPICAL_CYCLE_MINUTES)),
    label: remaining > 0 ? '~' + remaining + ' min rest.' : 'Tiempo estimado cumplido',
  };
}

function specifications(machine: Machine) {
  return [machine.model, machine.capacityKg && machine.capacityKg + ' kg'].filter(Boolean).join(' · ');
}

function MachineState({ status }: { status: MachineStatus }) {
  return <span className="equipment-state" data-status={status}>{STATUS_LABEL[status]}</span>;
}

export function EquiposView({
  state,
  branchId,
  role,
  onUpsertMachine,
  onDeleteMachine,
  onSeedSampleMachines,
  onSetMachineStatus,
}: EquiposViewProps) {
  const isSupervisor = role === 'supervisor';
  const branchName = getBranchDisplayName(state, branchId);
  const machines = getBranchMachines(state, branchId);

  const [statusFilter, setStatusFilter] = useState<'todos' | MachineStatus>('todos');
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<MachineKind>('lavadora');
  const [model, setModel] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [capacityInput, setCapacityInput] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<'offline' | 'delete' | null>(null);
  const [reason, setReason] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const filters = useRef<HTMLDivElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);
  const selected = machines.find((machine) => machine.id === selectedId);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);

  const filteredMachines =
    statusFilter === 'todos' ? machines : machines.filter((m) => m.status === statusFilter);
  const washers = filteredMachines.filter((m) => m.kind === 'lavadora');
  const dryers = filteredMachines.filter((m) => m.kind === 'secadora');
  const estimate = selected && cycleEstimate(selected, nowMs);
  const options = [
    { id: 'todos', label: 'Todas', count: machines.length },
    { id: 'disponible', label: 'Disponibles', count: machines.filter((m) => m.status === 'disponible').length },
    { id: 'en_uso', label: 'En uso', count: machines.filter((m) => m.status === 'en_uso').length },
    { id: 'fuera_de_servicio', label: 'Fuera de servicio', count: machines.filter((m) => m.status === 'fuera_de_servicio').length },
  ] as const;

  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    if (selectedId && selected) {
      if (!modal.open) modal.showModal();
    } else if (modal.open) {
      modal.close();
      if (trigger.current?.isConnected) trigger.current.focus();
      else filters.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
      setSelectedId(null);
    }
  }, [selectedId, selected]);

  useLayoutEffect(() => {
    if (showAddForm) codeInput.current?.focus();
  }, [showAddForm, editingId]);

  function closeDetail() {
    setSelectedId(null);
    setFeedback(null);
  }

  function startEdit(machine: Machine) {
    closeDetail();
    setEditingId(machine.id);
    setCode(machine.code);
    setName(machine.name);
    setKind(machine.kind);
    setModel(machine.model ?? '');
    setSerialNumber(machine.serialNumber ?? '');
    setCapacityInput(machine.capacityKg ? String(machine.capacityKg) : '');
    setShowAddForm(true);
    setFeedback(null);
  }

  function resetForm() {
    setEditingId(undefined);
    setCode('');
    setName('');
    setKind('lavadora');
    setModel('');
    setSerialNumber('');
    setCapacityInput('');
    setShowAddForm(false);
  }

  async function handleSaveMachine(event: React.FormEvent) {
    event.preventDefault();
    if (!isSupervisor || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const parsedCap = capacityInput.trim() ? Number.parseFloat(capacityInput) : undefined;
      const res = await onUpsertMachine(branchId, {
        id: editingId,
        code,
        name,
        kind,
        model: model.trim() || undefined,
        serialNumber: serialNumber.trim() || undefined,
        capacityKg: parsedCap && Number.isFinite(parsedCap) ? parsedCap : undefined,
      });
      if (!res.ok) {
        setFeedback({ type: 'error', text: res.error ?? 'No se pudo guardar el equipo.' });
        return;
      }
      setFeedback({
        type: 'success',
        text: editingId ? `Equipo ${code.toUpperCase()} actualizado.` : `Equipo ${code.toUpperCase()} agregado a ${branchName}.`,
      });
      resetForm();
    } finally {
      setBusy(false);
    }
  }

  async function applyAction(machine: Machine, action: 'delete' | 'disponible' | 'fuera_de_servicio') {
    if (busy || (action === 'delete' && (!isSupervisor || machine.status === 'en_uso'))) return;
    setBusy(true);
    setFeedback(null);
    try {
      const result = action === 'delete'
        ? await onDeleteMachine(branchId, machine.id)
        : await onSetMachineStatus(branchId, machine.id, action, action === 'fuera_de_servicio' ? reason.trim() || undefined : undefined);
      if (!result.ok) {
        setFeedback({ type: 'error', text: result.error ?? 'No se pudo actualizar el equipo.' });
        return;
      }
      setSelectedId(null);
      const message = action === 'delete' ? 'eliminado' : STATUS_LABEL[action].toLowerCase();
      setFeedback({ type: 'success', text: machine.code + ' · ' + message });
    } catch {
      setFeedback({ type: 'error', text: 'No se pudo actualizar el equipo. Intenta de nuevo.' });
    } finally {
      setBusy(false);
    }
  }

  function renderMachineGrid(list: Machine[], title: string) {
    if (!list.length) return null;
    return (
      <section className="equipment-group" aria-label={title}>
        <h2>{title} <span>{list.length}</span></h2>
        <div className="machine-grid equipment-grid">
          {list.map((machine) => {
            const cycle = cycleEstimate(machine, nowMs);
            const summary = machine.status === 'en_uso'
              ? machine.currentOrderFolio || 'Sin folio asignado'
              : machine.status === 'fuera_de_servicio'
                ? machine.outOfServiceReason || 'Sin motivo registrado'
                : specifications(machine) || machine.name;
            return (
              <button
                key={machine.id}
                type="button"
                className="equipment-tile"
                aria-haspopup="dialog"
                onClick={(event) => {
                  trigger.current = event.currentTarget;
                  setFeedback(null);
                  setConfirmation(null);
                  setReason('');
                  setSelectedId(machine.id);
                }}
              >
                <span className="equipment-row">
                  <strong>{machine.code}</strong>
                  <MachineState status={machine.status} />
                </span>
                <span className="equipment-row equipment-summary">
                  <span>{summary}</span>
                  {cycle ? <span>{cycle.label}</span> : <ChevronRight size={18} aria-hidden="true" />}
                </span>
                {cycle && (
                  <span className="equipment-meter" aria-hidden="true">
                    <span style={{ width: cycle.percent + '%' }} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <div className="equipment-view">
      <div className="equipos-toolbar">
        <div ref={filters} className="equipment-filters" data-tour-id="floor-summary" role="group" aria-label="Filtrar equipos por estado">
          {options.map(({ id, label, count }) => (
            <button
              key={id}
              type="button"
              data-tour-id={'floor-filter-' + id}
              aria-pressed={statusFilter === id}
              onClick={() => setStatusFilter(id)}
            >
              {label} · {count}
            </button>
          ))}
        </div>
        {isSupervisor && (
          <div className="card-title-actions">
            <button
              type="button"
              className={`btn ${showAddForm ? 'btn-secondary' : 'btn-primary'} btn-sm`}
              data-tour-id="floor-add-machine-btn"
              aria-expanded={showAddForm}
              onClick={() => {
                if (showAddForm) resetForm();
                else setShowAddForm(true);
              }}
            >
              {showAddForm ? <X size={15} aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />}
              {showAddForm ? 'Cerrar formulario' : 'Agregar equipo'}
            </button>
          </div>
        )}
      </div>

      {!selected && feedback && (
        <div
          className={`alert alert-${feedback.type}`}
          role={feedback.type === 'error' ? 'alert' : 'status'}
        >
          {feedback.text}
        </div>
      )}

      {machines.length === 0 && (
        <div className="card">
          <h2 className="card-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <WashingMachine size={18} aria-hidden="true" />
              Inventario de equipos
            </span>
          </h2>
          <p className="muted" style={{ marginTop: 0 }}>
            Aún no hay equipos en {branchName}. Supervisión puede agregarlos.
          </p>
          {import.meta.env.DEV && isSupervisor && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const res = await onSeedSampleMachines(branchId);
                setBusy(false);
                if (!res.ok && res.error) setFeedback({ type: 'error', text: res.error });
              }}
            >
              Cargar equipos de prueba (desarrollo)
            </button>
          )}
        </div>
      )}

      {isSupervisor && showAddForm && (
        <form className="card" onSubmit={handleSaveMachine}>
          <h2 className="card-title">
            <span>{editingId ? 'Editar equipo del padrón' : `Agregar equipo al padrón · ${branchName}`}</span>
          </h2>
          <div className="cash-controls">
            <label className="field" style={{ maxWidth: 120 }}>
              Código *
              <input
                className="input"
                ref={codeInput}
                placeholder="Ej. L1, S1"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
                maxLength={12}
              />
            </label>
            <label className="field">
              Nombre *
              <input
                className="input"
                placeholder="Ej. Lavadora #1"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={50}
              />
            </label>
            <div className="field">
              <label>Tipo</label>
              <CustomSelect
                ariaLabel="Tipo de equipo"
                value={kind}
                options={[
                  { value: 'lavadora', label: 'Lavadora' },
                  { value: 'secadora', label: 'Secadora' },
                ]}
                onChange={setKind}
              />
            </div>
            <label className="field">
              Modelo (opcional)
              <input
                className="input"
                placeholder="Ej. LG Giant C Max"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                maxLength={60}
              />
            </label>
            <label className="field" style={{ maxWidth: 120 }}>
              Cap. kg (opc.)
              <input
                className="input"
                inputMode="decimal"
                placeholder="Ej. 15"
                value={capacityInput}
                onChange={(e) => setCapacityInput(e.target.value)}
              />
            </label>
            <label className="field">
              No. de serie (opcional)
              <input
                className="input"
                placeholder="Serie de fábrica"
                value={serialNumber}
                onChange={(e) => setSerialNumber(e.target.value)}
                maxLength={50}
              />
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              <Plus size={16} />
              {editingId ? 'Guardar cambios' : 'Agregar equipo'}
            </button>
            <button type="button" className="btn btn-secondary" onClick={resetForm}>
              Cancelar
            </button>
          </div>
        </form>
      )}

      {machines.length > 0 && (
        <p className="equipment-hint">
          {branchName} · {filteredMachines.length
            ? filteredMachines.length + (filteredMachines.length === 1 ? ' equipo' : ' equipos')
            : 'No hay equipos con este estado.'}
        </p>
      )}
      {renderMachineGrid(washers, 'Lavadoras')}
      {renderMachineGrid(dryers, 'Secadoras')}

      <dialog
        className="equipment-dialog"
        ref={dialog}
        aria-labelledby="equipment-title"
        onCancel={(event) => {
          event.preventDefault();
          if (!busy) closeDetail();
        }}
      >
        {selected && (
          <>
            <div className="equipment-row">
              <h2 id="equipment-title">{selected.kind === 'lavadora' ? 'Lavadora' : 'Secadora'} {selected.code}</h2>
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={closeDetail}>
                Cerrar
              </button>
            </div>
            <ul>
              <li><MachineState status={selected.status} /></li>
              <li>{selected.currentOrderFolio ? 'Orden asignada: ' + selected.currentOrderFolio : 'Sin orden asignada'}</li>
              <li>{[selected.name, specifications(selected)].filter(Boolean).join(' · ')}</li>
              {selected.serialNumber && <li>Serie: {selected.serialNumber}</li>}
              {estimate && (
                <li>
                  {estimate.elapsed} min transcurridos · {estimate.label}
                  <small>Estimación basada en un ciclo de {TYPICAL_CYCLE_MINUTES} min.</small>
                </li>
              )}
              {selected.status === 'fuera_de_servicio' && (
                <li>Motivo: {selected.outOfServiceReason || 'Sin registrar'}</li>
              )}
              <li>Ciclos registrados: {selected.cycles}</li>
            </ul>
            {feedback && <p role="alert" className="alert alert-error">{feedback.text}</p>}
            {confirmation === 'offline' && selected.status === 'disponible' ? (
              <form onSubmit={(event) => {
                event.preventDefault();
                void applyAction(selected, 'fuera_de_servicio');
              }}>
                <label>
                  Motivo (opcional)
                  <input
                    autoFocus
                    className="input"
                    placeholder="Ej. Revisión de válvula"
                    value={reason}
                    disabled={busy}
                    onChange={(event) => setReason(event.target.value)}
                    maxLength={100}
                  />
                </label>
                <div className="equipment-actions">
                  <button type="submit" className="btn btn-primary" disabled={busy}>Confirmar fuera de servicio</button>
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirmation(null)}>Cancelar</button>
                </div>
              </form>
            ) : confirmation === 'delete' && isSupervisor && selected.status !== 'en_uso' ? (
              <>
                <p>¿Eliminar {selected.code} del padrón de {branchName}?</p>
                <div className="equipment-actions">
                  <button type="button" className="btn btn-secondary" autoFocus disabled={busy} onClick={() => setConfirmation(null)}>Cancelar</button>
                  <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void applyAction(selected, 'delete')}>Confirmar eliminación</button>
                </div>
              </>
            ) : (
              <div className="equipment-actions">
                {selected.status === 'disponible' ? (
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirmation('offline')}>
                    <Wrench size={16} aria-hidden="true" /> Poner fuera de servicio
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void applyAction(selected, 'disponible')}>
                    {selected.status === 'en_uso'
                      ? <><Unlock size={16} aria-hidden="true" /> Liberar equipo</>
                      : <><CheckCircle2 size={16} aria-hidden="true" /> Marcar disponible</>}
                  </button>
                )}
                {isSupervisor && (
                  <>
                    <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => startEdit(selected)}>
                      <Edit3 size={16} aria-hidden="true" /> Editar
                    </button>
                    {selected.status !== 'en_uso' && (
                      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirmation('delete')}>
                        <Trash2 size={16} aria-hidden="true" /> Eliminar
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </>
        )}
      </dialog>

      {import.meta.env.DEV && (
        <details className="card workspace-disclosure">
          <summary><Activity size={17} aria-hidden="true" /> LG ThinQ de prueba</summary>
          <p className="muted">Datos simulados. Los equipos siguen en control manual.</p>
          <div className="machine-grid">
            {buildMockThinqPreviewFeed(
              machines,
              state.orders.filter((o) => o.branchId === branchId),
            ).map((snap) => (
              <article key={snap.machineId} className="machine-card">
                <div className="machine-card-head">
                  <div>
                    <strong className="machine-code">{snap.code}</strong>
                    <span className="machine-name">{snap.name} · {snap.deviceProfile}</span>
                  </div>
                </div>
                <div className="machine-card-meta">
                  <span>
                    Estado ThinQ: <strong>{formatThinqStateLabel(snap)}</strong>
                  </span>
                  <span className="muted">
                    {snap.remainingMinutes > 0
                      ? `Tiempo restante estimado: ${snap.remainingMinutes} min`
                      : 'Sin ciclo activo'}
                    {snap.linkedFolio ? ` · Folio ${snap.linkedFolio}` : ''}
                  </span>
                </div>
              </article>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
