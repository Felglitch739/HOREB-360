import { Button } from '@heroui/react/button';
import { Input } from '@heroui/react/input';
import { Suspense, lazy, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { createClient, FunctionsHttpError, type Session } from '@supabase/supabase-js';
import { Eye, EyeOff, WashingMachine } from 'lucide-react';
import { operate, type Operation } from './domain/operations';
import { BRANCHES, getEligibleRaffleTickets, runManualRaffleDraw } from './domain/rules';
import { createTrainingSandboxState } from './domain/sandboxManual';
import {
  enqueueOfflineOperation,
  flushOfflineQueue,
  readOfflineQueue,
  readOfflineRejections,
  saveOfflineRejections,
  readOfflineSnapshot,
  replayOfflineQueue,
  writeOfflineQueue,
  writeOfflineSnapshot,
  type OfflineRejectedItem,
  type QueuedOperation,
  type RemoteInvokeOutcome,
} from './domain/offlineQueue';
import {
  combineBranches,
  mapDbCustomer,
  mapDbLoyaltyEvent,
  mapDbNightClosing,
  mapDbRaffleDraw,
  mapDbRaffleTicket,
  type BranchRole,
  type BranchRow,
  type DbCustomerRow,
  type DbLoyaltyEventRow,
  type DbNightClosingRow,
  type DbRaffleDrawRow,
  type DbRaffleTicketRow,
  type GlobalRecordsBundle,
} from './domain/sharedState';
import type { BranchId, Customer, DemoState, Order } from './domain/types';
import { useBrandTheme } from './theme';
import { StaffPanel } from './components/StaffPanel';

const ACTIVE_BRANCH_IDS = new Set<BranchId>(BRANCHES.map((b) => b.id));
function readLegacyOfflineEdits(userId: string): string | null {
  try {
    const raw = localStorage.getItem('horeb_local_expenses_v1_' + userId);
    if (!raw) return null;
    const edits = JSON.parse(raw) as Record<string, unknown>;
    return Object.values(edits).some((items) => Array.isArray(items) && items.length > 0) ? raw : null;
  } catch {
    return null;
  }
}

const App = lazy(() => import('./App').then((module) => ({ default: module.App })));
const AdminPortal = lazy(() =>
  import('./components/AdminPortal').then((module) => ({ default: module.AdminPortal })),
);

const LiveRaffle = lazy(() => import('./components/RafflesView').then((module) => ({ default: module.LiveRaffle })));
const raffleQuery = new URLSearchParams(window.location.search);
const liveYear = Number(raffleQuery.get('sorteo'));
const practiceRequested = raffleQuery.get('practica') === '1';

const url = import.meta.env.VITE_SUPABASE_URL || 'https://mekjctargwhadpyezqjc.supabase.co';
const key =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  'sb_publishable_u2CIBe8MXfvEQprucn0pHQ_fKbUtW0E';
const client = createClient(url, key);

interface Membership {
  branch_id: BranchId;
  role: BranchRole;
}

interface OperationResponse {
  row?: BranchRow;
  order?: Order;
  customer?: Customer;
  paymentLineIds?: string[];
  global?: GlobalRecordsBundle;
  error?: string;
}

export interface SharedWorkspace {
  state: ReturnType<typeof combineBranches>;
  roles: Partial<Record<BranchId, BranchRole>>;
  userEmail?: string;
  isOnline: boolean;
  pendingSyncCount: number;
  syncing: boolean;
  syncWarning?: string;
  syncRejections?: OfflineRejectedItem[];
  legacyOfflineEdits?: string;
  isPracticeMode?: boolean;
  ownerExamples?: { open: () => void; remove: () => Promise<boolean> };
  startPractice?: () => void;
  exitPractice?: () => void;
  resetPractice?: () => void;
  applyPracticeState?: (updater: (prev: DemoState) => DemoState) => void;
  updatePassword?: (newPassword: string) => Promise<{ ok: boolean; error?: string }>;
  execute: (
    branch: BranchId,
    operation: Operation,
  ) => Promise<{ ok: boolean; error?: string; order?: Order; customer?: Customer }>;
  reload: () => Promise<'updated' | 'partial' | 'unavailable'>;
  syncNow: () => Promise<void>;
  signOut: () => void;
}

export function Root() {
  const { theme, setTheme } = useBrandTheme();
  const [owner, setOwner] = useState<{ id: string; examplesRemoved: boolean }>();
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [rows, setRows] = useState<BranchRow[] | null>(null);
  const [globalRecords, setGlobalRecords] = useState<GlobalRecordsBundle>({});
  const [pendingQueue, setPendingQueue] = useState<QueuedOperation[]>([]);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [syncing, setSyncing] = useState(false);
  const [syncWarning, setSyncWarning] = useState('');
  const [syncRejections, setSyncRejections] = useState<OfflineRejectedItem[]>([]);
  const [errorKind, setErrorKind] = useState<'none' | 'credentials' | 'offline' | 'no-branch'>('none');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [workspaceMode, setWorkspaceMode] = useState<'admin' | 'pos'>('admin');
  const [practiceMode, setPracticeMode] = useState(false);
  const [practiceState, setPracticeState] = useState<DemoState | null>(null);
  const [pendingTourFlowId, setPendingTourFlowId] = useState<string | null>(null);
  const interacting = useRef(false);
  const syncingRef = useRef(false);

  const persistSnapshot = useCallback(
    (
      userId: string,
      nextMemberships: Membership[],
      nextRows: BranchRow[],
      nextGlobal: GlobalRecordsBundle,
    ) => {
      writeOfflineSnapshot({
        userId,
        cachedAt: new Date().toISOString(),
        memberships: nextMemberships,
        rows: nextRows,
        globalRecords: nextGlobal,
      });
    },
    [],
  );

  useEffect(() => {
    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => subscription.unsubscribe();
  }, []);

  const fetchRemoteState = useCallback(async () => {
    const [access, data, custRes, loyaltyRes, ticketsRes, drawsRes, ncRes] = await Promise.all([
      client.from('horeb_memberships').select('branch_id,role'),
      client.from('horeb_branch_state').select('branch_id,version,updated_at,state').order('branch_id'),
      client.from('horeb_customers').select('*').order('name'),
      client.from('horeb_loyalty_events').select('*').order('created_at', { ascending: false }).limit(400),
      client.from('horeb_raffle_tickets').select('*').order('issued_at', { ascending: false }),
      client.from('horeb_raffle_draws').select('*').order('drawn_at', { ascending: false }),
      client.from('horeb_night_closings').select('*').order('closing_date', { ascending: false }),
    ]);
    if (access.error || data.error) {
      return null;
    }
    const nextMemberships = (access.data as Membership[]).filter((m) =>
      ACTIVE_BRANCH_IDS.has(m.branch_id),
    );
    const nextRows = (data.data as BranchRow[]).filter((r) =>
      ACTIVE_BRANCH_IDS.has(r.branch_id),
    );
    const nextGlobal: GlobalRecordsBundle = {};
    if (custRes.data) nextGlobal.customers = (custRes.data as DbCustomerRow[]).map(mapDbCustomer);
    if (loyaltyRes.data) nextGlobal.loyaltyEvents = (loyaltyRes.data as DbLoyaltyEventRow[]).map(mapDbLoyaltyEvent);
    if (ticketsRes.data) {
      nextGlobal.raffleTickets = (ticketsRes.data as DbRaffleTicketRow[])
        .map(mapDbRaffleTicket)
        .filter((t) => ACTIVE_BRANCH_IDS.has(t.branchId));
    }
    if (drawsRes.data) nextGlobal.raffleDraws = (drawsRes.data as DbRaffleDrawRow[]).map(mapDbRaffleDraw);
    if (ncRes.data) {
      nextGlobal.nightClosings = (ncRes.data as DbNightClosingRow[])
        .map(mapDbNightClosing)
        .filter((n) => ACTIVE_BRANCH_IDS.has(n.branchId));
    }
    const complete = [custRes, loyaltyRes, ticketsRes, drawsRes, ncRes].every((result) => result.data !== null);
    return { memberships: nextMemberships, rows: nextRows, globalRecords: nextGlobal, complete };
  }, []);

  const reload = useCallback<SharedWorkspace['reload']>(async () => {
    const userId = session?.user.id;
    if (!userId) return 'unavailable';
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsOnline(false);
      return 'unavailable';
    }
    try {
      const fresh = await fetchRemoteState();
      if (!fresh) {
        setIsOnline(false);
        const cached = readOfflineSnapshot(userId);
        if (!cached) {
          setErrorKind('offline');
          setError('Sin conexión con el servidor. Revisa tu internet y vuelve a intentar.');
        }
        return 'unavailable';
      }
      setIsOnline(true);
      setError('');
      setMemberships(fresh.memberships);
      if (fresh.memberships.length === 0) {
        setErrorKind('no-branch');
      } else {
        setErrorKind('none');
      }
      setRows((prior) =>
        fresh.rows.map((freshRow) => {
          const current = prior?.find((row) => row.branch_id === freshRow.branch_id);
          return current && current.version > freshRow.version ? current : freshRow;
        }),
      );
      setGlobalRecords((prior) => ({ ...prior, ...fresh.globalRecords }));
      const cachedGlobal = fresh.complete ? undefined : readOfflineSnapshot(userId)?.globalRecords;
      persistSnapshot(userId, fresh.memberships, fresh.rows, { ...cachedGlobal, ...fresh.globalRecords });
      return fresh.complete ? 'updated' : 'partial';
    } catch {
      setIsOnline(false);
      if (!readOfflineSnapshot(userId)) {
        setErrorKind('offline');
        setError('Sin conexión con el servidor. Revisa tu internet y vuelve a intentar.');
      }
      return 'unavailable';
    }
  }, [fetchRemoteState, persistSnapshot, session?.user.id]);

  const invokeSingleRemote = useCallback(
    async (
      branch: BranchId,
      version: number,
      operationId: string,
      operation: Operation,
    ): Promise<RemoteInvokeOutcome> => {
      const body = { branch, version, operationId, operation };
      try {
        let response = await client.functions.invoke<OperationResponse>('horeb-operation', { body });
        if (response.error && !(response.error instanceof FunctionsHttpError)) {
          response = await client.functions.invoke<OperationResponse>('horeb-operation', { body });
        }
        if (response.error instanceof FunctionsHttpError) {
          const context = response.error.context as Response;
          const message = (await context.json().catch(() => ({}))) as OperationResponse;
          if (context.status === 409) {
            return {
              status: 'conflict',
              row: message.row,
              error: message.error ?? 'La sucursal cambió en otro equipo.',
            };
          }
          return {
            status: context.status >= 500 || context.status === 429 ? 'network_error' : 'rejected',
            error: message.error ?? 'No se pudo completar la operación en Supabase.',
          };
        }
        if (response.error || !response.data?.row) {
          return {
            status: 'network_error',
            error: 'Sin conexión estable con Supabase.',
          };
        }
        return {
          status: 'ok',
          row: response.data.row,
          order: response.data.order,
          customer: response.data.customer,
          paymentLineIds: response.data.paymentLineIds,
          global: response.data.global,
        };
      } catch {
        return {
          status: 'network_error',
          error: 'Sin conexión con el servidor.',
        };
      }
    },
    [],
  );

  const syncNow = useCallback(async () => {
    const userId = session?.user.id;
    if (!userId || !rows?.length || syncingRef.current || interacting.current) return;
    const queue = readOfflineQueue(userId);
    if (queue.length === 0) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsOnline(false);
      return;
    }

    syncingRef.current = true;
    setSyncing(true);
    try {
      const flushed = await flushOfflineQueue({
        queue,
        baseRows: rows,
        baseGlobal: globalRecords,
        invokeRemote: invokeSingleRemote,
        reloadRemote: async () => {
          const fresh = await fetchRemoteState();
          return fresh ? { rows: fresh.rows, globalRecords: { ...globalRecords, ...fresh.globalRecords } } : null;
        },
      });
      if (flushed.rejected.length > 0) {
        const archived = saveOfflineRejections(userId, flushed.rejected);
        if (!archived) {
          setSyncWarning('No se pudo guardar el historial de errores. La cola sigue pendiente en este navegador.');
          return;
        }
        setSyncRejections(archived);
      }
      if (!writeOfflineQueue(userId, flushed.queue)) {
        setSyncWarning('No se pudo actualizar la cola local. Deja este navegador abierto y vuelve a sincronizar.');
        return;
      }
      setPendingQueue(flushed.queue);
      setRows(flushed.rows);
      setGlobalRecords(flushed.globalRecords);
      persistSnapshot(userId, memberships, flushed.rows, flushed.globalRecords);

      if (flushed.stoppedOffline) {
        setIsOnline(false);
      } else {
        setIsOnline(true);
      }

      if (flushed.rejected.length > 0) {
        setSyncWarning(
          'Hay operaciones que requieren revisión después de recuperar la conexión.',
        );
      } else if (flushed.syncedCount > 0) {
        setSyncWarning('');
      }
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [fetchRemoteState, globalRecords, invokeSingleRemote, memberships, persistSnapshot, rows, session?.user.id]);

  useEffect(() => {
    const onOffline = () => {
      setIsOnline(false);
      if (!rows?.length) {
        setErrorKind('offline');
        setError('Sin conexión con el servidor. Revisa tu conexión a internet e intenta de nuevo.');
      }
    };
    const onOnline = () => {
      setIsOnline(true);
      setErrorKind((prev) => (prev === 'offline' ? 'none' : prev));
      setError((prev) => (prev.startsWith('Sin conexión') ? '' : prev));
      void syncNow().then(() => reload());
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, [reload, rows?.length, syncNow]);

  const refreshWorkspace = useEffectEvent((userId: string) => {
    if (interacting.current || syncingRef.current) return;
    if (readOfflineQueue(userId).length > 0) {
      void syncNow();
    } else {
      void reload();
    }
  });

  useEffect(() => {
    setRows(null);
    setMemberships([]);
    setGlobalRecords({});
    setPendingQueue([]);
    setSyncWarning('');
    setSyncRejections([]);
    const userId = session?.user.id;
    if (!userId) return;

    setSyncRejections(readOfflineRejections(userId));
    const cachedQueue = readOfflineQueue(userId);
    setPendingQueue(cachedQueue);

    const cachedSnapshot = readOfflineSnapshot(userId);
    const filteredCachedRows = cachedSnapshot?.rows.filter((r) => ACTIVE_BRANCH_IDS.has(r.branch_id)) ?? [];
    const filteredCachedMemberships =
      cachedSnapshot?.memberships.filter((m) => ACTIVE_BRANCH_IDS.has(m.branch_id)) ?? [];
    if (cachedSnapshot && filteredCachedRows.length > 0 && filteredCachedMemberships.length > 0) {
      setMemberships(filteredCachedMemberships);
      setRows(filteredCachedRows);
      setGlobalRecords(cachedSnapshot.globalRecords);
      setErrorKind('none');
      setError('');
    }

    void reload();
    let current = true;
    async function refreshOwner() {
      const { data, error: failure } = await client.from('horeb_owner')
        .select('user_id,examples_removed_at').eq('user_id', userId!).maybeSingle();
      if (!current || failure) return;
      setOwner((previous) => data ? {
        id: data.user_id,
        examplesRemoved: data.examples_removed_at !== null ||
          (previous?.id === data.user_id && previous?.examplesRemoved === true),
      } : undefined);
    }

    void refreshOwner();
    const interval = window.setInterval(() => {
      refreshWorkspace(userId);
      void refreshOwner();
    }, 8000);
    return () => {
      current = false;
      setOwner(undefined);
      window.clearInterval(interval);
    };
  }, [reload, session?.user.id]);

  function merge(row: BranchRow) {
    setRows((prior) => {
      const next =
        prior?.map((item) =>
          item.branch_id === row.branch_id && item.version <= row.version ? row : item,
        ) ?? null;
      if (next && session?.user.id) {
        persistSnapshot(session.user.id, memberships, next, globalRecords);
      }
      return next;
    });
  }

  function runLocallyOffline(branch: BranchId, operation: Operation, operationId: string) {
    const userId = session?.user.id;
    if (!userId || !rows?.length) {
      return { ok: false, error: 'Sin caché local disponible para operar sin internet.' };
    }
    const rolesMap = Object.fromEntries(memberships.map((entry) => [entry.branch_id, entry.role]));
    const actorLabel = session.user.email ?? userId;
    const queued = enqueueOfflineOperation({
      baseRows: rows,
      baseGlobal: globalRecords,
      queue: pendingQueue,
      roles: rolesMap,
      branchId: branch,
      operation,
      operationId,
      actorLabel,
    });
    if (!queued.ok) return queued;
    if (!writeOfflineQueue(userId, queued.nextQueue)) {
      return { ok: false, error: 'El navegador no pudo guardar la operación. Libera espacio o restablece la conexión y vuelve a intentar.' };
    }
    setPendingQueue(queued.nextQueue);
    return { ok: true, order: queued.order, customer: queued.customer };
  }

  async function execute(branch: BranchId, operation: Operation) {
    const base = rows?.find((row) => row.branch_id === branch);
    if (!base) return { ok: false, error: 'Esta sucursal no está disponible para tu cuenta.' };
    if (operation.action === 'seedSampleMachines' || operation.action === 'seedSampleCustomers') {
      return { ok: false, error: 'Carga datos de ejemplo en Modo Práctica.' };
    }
    if (operation.action === 'runNightClosing' && (operation.closingDate || operation.enforce2300Rule === false)) {
      return { ok: false, error: 'La simulación de cierre solo está disponible en Modo Práctica.' };
    }
    if (interacting.current || syncingRef.current) {
      return { ok: false, error: 'Espera a que termine la operación anterior.' };
    }
    interacting.current = true;
    try {
      const operationId = crypto.randomUUID();
      const browserOffline = typeof navigator !== 'undefined' && !navigator.onLine;
      if (browserOffline || !isOnline || pendingQueue.length > 0) {
        return runLocallyOffline(branch, operation, operationId);
      }

      const outcome = await invokeSingleRemote(branch, base.version, operationId, operation);
      if (outcome.status === 'network_error') {
        setIsOnline(false);
        return runLocallyOffline(branch, operation, operationId);
      }
      if (outcome.status === 'conflict') {
        if (outcome.row) merge(outcome.row);
        else await reload();
        return { ok: false, error: outcome.error };
      }
      if (outcome.status === 'rejected') {
        return { ok: false, error: outcome.error };
      }

      const nextGlobal = outcome.global ?? globalRecords;
      if (outcome.global) {
        setGlobalRecords(outcome.global);
      }
      setRows((prior) => {
        const nextRows =
          prior?.map((item) =>
            item.branch_id === outcome.row.branch_id && item.version <= outcome.row.version
              ? outcome.row
              : item,
          ) ?? null;
        if (nextRows && session?.user.id) {
          persistSnapshot(session.user.id, memberships, nextRows, nextGlobal);
        }
        return nextRows;
      });
      const order =
        outcome.order ??
        (operation.action === 'create'
          ? outcome.row.state.orders?.find(
              (item) => item.folio === operation.input.folio?.trim().toUpperCase(),
            )
          : undefined);
      return { ok: true, order, customer: outcome.customer };
    } finally {
      interacting.current = false;
    }
  }

  async function signInWithCredentials(email: string, password: string) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setErrorKind('offline');
      setError('Sin conexión con el servidor. Revisa tu internet e intenta de nuevo.');
      return;
    }
    setLoading(true);
    setError('');
    setErrorKind('none');
    try {
      const { error: authError } = await client.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (authError) {
        const msg = authError.message.toLowerCase();
        if (msg.includes('fetch') || msg.includes('network') || authError.status === 0) {
          setErrorKind('offline');
          setError('Sin conexión con el servidor. Revisa tu internet e intenta de nuevo.');
        } else {
          setErrorKind('credentials');
          setError('Correo o contraseña incorrectos. Verifica tus datos o contacta a tu supervisor.');
        }
      }
    } catch {
      setErrorKind('offline');
      setError('Sin conexión con el servidor. Revisa tu internet e intenta de nuevo.');
    } finally {
      setLoading(false);
    }
  }

  async function signIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    await signInWithCredentials(
      String(fields.get('email') ?? ''),
      String(fields.get('password') ?? ''),
    );
  }

  async function signOut() {
    const { error: signOutError } = await client.auth.signOut({ scope: 'local' });
    if (signOutError) setError('No se pudo cerrar la sesión. Vuelve a intentar.');
    else {
      setWorkspaceMode('admin');
      setPracticeMode(false);
      setPracticeState(null);
    }
  }

  const showOwnerExamples = owner?.id === session?.user.id && owner?.examplesRemoved === false;

  function startPractice() {
    if (!import.meta.env.DEV && !showOwnerExamples) return;
    setPracticeState((prev) => prev ?? createTrainingSandboxState());
    setPracticeMode(true);
  }

  function exitPractice() {
    setPracticeMode(false);
    setPracticeState(null);
  }

  function resetPractice() {
    setPracticeState(createTrainingSandboxState());
  }

  function applyPracticeState(updater: (prev: DemoState) => DemoState) {
    setPracticeState((prev) => updater(prev ?? createTrainingSandboxState()));
  }

  async function updatePassword(newPassword: string): Promise<{ ok: boolean; error?: string }> {
    if ((import.meta.env.DEV || showOwnerExamples) && practiceMode) {
      return { ok: false, error: 'Sal del Modo Práctica para cambiar tu contraseña real.' };
    }
    if (newPassword.length < 8) {
      return { ok: false, error: 'La contraseña debe tener al menos 8 caracteres.' };
    }
    try {
      const { error: updateErr } = await client.auth.updateUser({ password: newPassword });
      if (updateErr) {
        return { ok: false, error: updateErr.message || 'No se pudo actualizar la contraseña.' };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: 'Error de conexión al actualizar la contraseña.' };
    }
  }

  if (session && rows?.length && memberships.length > 0) {
    const roles: Partial<Record<BranchId, BranchRole>> = Object.fromEntries(
      memberships.map((entry) => [entry.branch_id, entry.role]),
    );
    const hasSupervisorRole = Object.values(roles).some((role) => role === 'supervisor');
    const effective =
      pendingQueue.length > 0
        ? replayOfflineQueue(
            rows,
            globalRecords,
            pendingQueue,
            roles,
            session.user.email ?? session.user.id,
          )
        : { combinedState: combineBranches(rows, globalRecords) };

    const activePractice = (import.meta.env.DEV || showOwnerExamples) && practiceMode && practiceState !== null;

    const executePractice: SharedWorkspace['execute'] = async (branch, operation) => {
      const current = practiceState ?? createTrainingSandboxState();
      const result = operate(current, branch, operation, {
        role: roles[branch] ?? 'supervisor',
        actorLabel: 'Modo Práctica',
      });
      if (!result.ok) {
        return { ok: false, error: result.error };
      }
      setPracticeState(result.state);
      return { ok: true, order: result.order, customer: result.customer };
    };

    const sharedProps: SharedWorkspace = {
      state: activePractice ? practiceState : effective.combinedState,
      roles,
      userEmail: session.user.email ?? undefined,
      isOnline,
      pendingSyncCount: activePractice ? 0 : pendingQueue.length,
      syncing: activePractice ? false : syncing,
      syncWarning: activePractice ? undefined : syncWarning || undefined,
      syncRejections: activePractice ? undefined : syncRejections,
      legacyOfflineEdits: !activePractice && hasSupervisorRole
        ? readLegacyOfflineEdits(session.user.id) ?? undefined
        : undefined,
      isPracticeMode: activePractice,
      ownerExamples: showOwnerExamples ? {
        open: startPractice,
        remove: async () => {
          const { error: failure } = await client.rpc('horeb_remove_owner_examples');
          if (failure) return false;
          setOwner({ id: session.user.id, examplesRemoved: true });
          exitPractice();
          return true;
        },
      } : undefined,
      startPractice,
      exitPractice,
      resetPractice,
      applyPracticeState,
      updatePassword,
      execute: activePractice ? executePractice : execute,
      reload,
      syncNow,
      signOut: () => void signOut(),
    };

    if (Number.isInteger(liveYear) && liveYear >= 2025 && liveYear <= 2100) {
      if (!hasSupervisorRole) {
        return <main className="auth-panel"><p>Solo Dirección puede abrir el sorteo.</p></main>;
      }
      if (practiceRequested && !import.meta.env.DEV && !showOwnerExamples) {
        return (
          <main className="auth-panel">
            <p>Este enlace de ejemplo ya no está disponible.</p>
            <a className="btn btn-primary" href={window.location.pathname}>Volver a HOREB 360</a>
          </main>
        );
      }
      const practiceDraw = practiceRequested;
      const raffleState = practiceDraw ? practiceState ?? createTrainingSandboxState() : effective.combinedState;
      const tickets = getEligibleRaffleTickets(raffleState, liveYear).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      const supervisorBranch = BRANCHES.find((branch) => roles[branch.id] === 'supervisor');

      return (
        <Suspense fallback={<main className="auth-panel"><p role="status">Cargando sorteo…</p></main>}>
          <LiveRaffle
            year={liveYear}
            tickets={tickets}
            practice={practiceDraw}
            online={isOnline}
            reload={reload}
            draw={async (ids, request) => {
              if (practiceDraw && supervisorBranch) {
                const result = runManualRaffleDraw(raffleState, supervisorBranch.id, { year: liveYear });
                return result.ok ? { result: result.data } : { error: result.error };
              }
              const { data, error: failure } = await client.rpc('horeb_live_raffle', {
                p_year: liveYear, p_tickets: ids, p_request: request,
              });
              if (failure?.code === 'P0001') return { error: failure.message };
              if (failure?.code === '42501') return { error: 'Tu cuenta no puede realizar el sorteo.' };
              if (failure || !data) {
                return { error: 'No se pudo confirmar el sorteo. Reintenta para consultar la misma solicitud.', retrySame: true };
              }
              return { result: mapDbRaffleDraw(data as DbRaffleDrawRow) };
            }}
          />
        </Suspense>
      );
    }

    if (hasSupervisorRole && workspaceMode === 'admin') {
      return (
        <Suspense fallback={<main className="auth-panel"><p role="status">Cargando portal de administración…</p></main>}>
          <AdminPortal
            shared={sharedProps}
            sharedNotice={error}
            staffPanel={owner?.id === session.user.id && !activePractice
              ? <StaffPanel client={client} />
              : undefined}
            theme={theme}
            onSetTheme={setTheme}
            onSwitchToEmployeeView={() => setWorkspaceMode('pos')}
            initialTourFlowId={pendingTourFlowId}
            onClearInitialTourFlow={() => setPendingTourFlowId(null)}
            onLaunchPosFlow={(flowId) => {
              startPractice();
              setPendingTourFlowId(flowId);
              setWorkspaceMode('pos');
            }}
          />
        </Suspense>
      );
    }

    return (
      <Suspense fallback={<main className="auth-panel"><p role="status">Cargando panel…</p></main>}>
        <App
          shared={sharedProps}
          sharedNotice={error}
          theme={theme}
          onSetTheme={setTheme}
          onSwitchToAdminView={hasSupervisorRole ? () => setWorkspaceMode('admin') : undefined}
          initialTourFlowId={pendingTourFlowId}
          onClearInitialTourFlow={() => setPendingTourFlowId(null)}
          onLaunchAdminFlow={
            hasSupervisorRole
              ? (flowId) => {
                  startPractice();
                  setPendingTourFlowId(flowId);
                  setWorkspaceMode('admin');
                }
              : undefined
          }
        />
      </Suspense>
    );
  }

  return (
    <main className="auth-layout">
      <section className="auth-showcase" aria-label="Lavandería Horeb">
        <div className="auth-showcase-bg" aria-hidden="true" />
        <div className="auth-showcase-inner">
          <div className="auth-brand auth-showcase-badge">
            <span className="brand-mark">
              <WashingMachine size={24} aria-hidden="true" />
            </span>
            <div>
              <strong>
                HOREB <span>360</span>
              </strong>
              <small>Órdenes, equipos y caja</small>
            </div>
          </div>
        </div>
      </section>

      <section className="auth-panel" aria-label="Inicia sesión">
        <div className="auth-form-wrap">
          <div className="auth-panel-header">
            <div className="auth-mobile-brand">
              <span className="brand-mark">
                <WashingMachine size={22} aria-hidden="true" />
              </span>
              <strong>HOREB 360</strong>
            </div>
            <h1>Inicia sesión</h1>
            <p>Lavandería Horeb</p>
          </div>

          {error && (
            <div className="alert alert-error" role="alert" data-error-kind={errorKind}>
              {error}
            </div>
          )}

          {!session && session !== undefined && (
            <>
              <form className="auth-form" onSubmit={signIn}>
                <label className="field">
                  Correo
                  <Input
                    name="email"
                    className="input"
                    type="email"
                    autoComplete="username"
                    placeholder="nombre@horeb.mx"
                    required
                  />
                </label>

                <div className="field">
                  <label htmlFor="login-password">Contraseña</label>
                  <div className="password-input-wrap">
                    <Input
                      id="login-password"
                      name="password"
                      className="input"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      placeholder="••••••••"
                      required
                    />
                    <Button
                      type="button"
                      className="password-toggle-btn"
                      aria-label={showPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
                      onPress={() => setShowPassword((prev) => !prev)}
                    >
                      {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                    </Button>
                  </div>
                </div>

                <Button type="submit" className="btn btn-primary btn-full" isDisabled={loading}>
                  {loading ? 'Validando…' : 'Entrar'}
                </Button>
              </form>
              <p className="auth-help-text">Si olvidaste tu contraseña, pide ayuda a Supervisión.</p>
            </>
          )}

          {session === undefined && <p role="status">Comprobando sesión…</p>}
          {session && !rows && !error && <p role="status">Cargando tus sucursales…</p>}
          {session && rows && (rows.length === 0 || memberships.length === 0) && (
            <div className="alert alert-error" role="alert" data-error-kind="no-branch">
              Tu cuenta aún no tiene una sucursal asignada. Contacta a tu supervisor para habilitar tu acceso.
            </div>
          )}
          {session && (
            <div className="order-actions">
              <Button type="button" className="btn btn-secondary" onPress={() => void reload()}>
                Actualizar
              </Button>
              <Button type="button" className="btn btn-secondary" onPress={() => void signOut()}>
                Cerrar sesión
              </Button>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
