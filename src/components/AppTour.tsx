import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Maximize2,
  Minimize2,
  MoveVertical,
  Pause,
  Play,
  RotateCcw,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import {
  WALKTHROUGH_FLOWS,
  type AdminTourTabId,
  type GuidedAction,
  type TourTabId,
  type WalkthroughFlow,
  type WalkthroughStep,
} from '../domain/sandboxManual';
import type { BranchId, DemoState } from '../domain/types';
import './AppTour.css';
import {
  buildStepNarrationText,
  createBrowserTourNarrator,
  type NarrationSnapshot,
  type TourNarratorController,
} from './tourNarration';
import { useModalFocus } from './useModalFocus';

export type { TourTabId };

export type TourDock = 'bottom-right' | 'bottom-left' | 'top-left' | 'top-right';
const DOCK_CYCLE: TourDock[] = ['bottom-right', 'bottom-left', 'top-left', 'top-right'];
const DEFAULT_CARD_SIZE = { width: 344, height: 272 };

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface AppTourProps {
  mode?: 'pos' | 'admin';
  branchId: BranchId;
  initialFlowId?: string | null;
  onClearInitialFlow?: () => void;
  onSwitchModeAndLaunch?: (flowId: string) => void;
  isPracticeMode?: boolean;
  onStartPractice?: () => void;
  onExitPractice?: () => void;
  onResetPractice?: () => void;
  onSimulateStep?: (updater: (prev: DemoState) => DemoState) => void;
  onNavigate: (tab: TourTabId) => void;
  onNavigateAdmin?: (tab: AdminTourTabId) => void;
  onClose: () => void;
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function canExecuteTourAction(isPracticeMode: boolean, aborted: boolean): boolean {
  return Boolean(isPracticeMode) && !aborted;
}

export function getVisibleCatalogFlows(
  flows: readonly WalkthroughFlow[],
  mode: 'pos' | 'admin',
  canSwitchMode: boolean,
): {
  generalFlow: WalkthroughFlow | undefined;
  sameViewFlows: WalkthroughFlow[];
  otherViewFlows: WalkthroughFlow[];
} {
  const generalFlow =
    flows.find((f) => f.featured && f.scope === mode) ??
    (canSwitchMode ? flows.find((f) => f.featured) : undefined);

  const sameViewFlows = flows.filter(
    (f) => !f.featured && (f.scope === mode || f.scope === 'both'),
  );

  const otherViewFlows = canSwitchMode
    ? flows.filter((f) => f.scope !== mode && f.scope !== 'both')
    : [];

  return { generalFlow, sameViewFlows, otherViewFlows };
}

export function resolveStepSelectors(step: WalkthroughStep, mode: 'pos' | 'admin'): string[] {
  const candidates: string[] = [];
  const primary = mode === 'admin' && step.adminSelector ? step.adminSelector : step.selector;
  if (primary) {
    candidates.push(primary);
  }
  if (mode === 'admin') {
    const adminTab = step.adminTab ?? 'resumen';
    candidates.push(`[data-tour-page="${adminTab}"]`);
    if (adminTab === 'ajustes') {
      candidates.push('[data-tour="settings-panel"]');
    }
  } else {
    candidates.push(`[data-tour-page="${step.tab}"]`);
    if (step.tab === 'ajustes') {
      candidates.push('[data-tour="settings-panel"]');
    }
  }
  return Array.from(new Set(candidates));
}

function intersectionArea(
  a: { left: number; top: number; right: number; bottom: number },
  b: { left: number; top: number; right: number; bottom: number },
): number {
  const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return x * y;
}

export function chooseBestTourDock(
  target: RectLike,
  cardSize: { width: number; height: number },
  viewport: { width: number; height: number },
): TourDock {
  const vw = Math.max(320, viewport.width);
  const vh = Math.max(240, viewport.height);
  const pad = 10;
  const paddedTarget = {
    left: Math.max(0, target.left - pad),
    top: Math.max(0, target.top - pad),
    right: Math.min(vw, target.right + pad),
    bottom: Math.min(vh, target.bottom + pad),
  };

  if (vw <= 640) {
    const marginX = 12;
    const marginY = 12;
    const candH = Math.min(Math.max(120, cardSize.height || 240), Math.round(vh * 0.4), 296);
    const candidates: Array<{ dock: TourDock; rect: { left: number; top: number; right: number; bottom: number } }> = [
      {
        dock: 'top-right',
        rect: { left: marginX, top: marginY, right: vw - marginX, bottom: Math.min(vh - marginY, marginY + candH) },
      },
      {
        dock: 'bottom-right',
        rect: { left: marginX, top: Math.max(marginY, vh - marginY - candH), right: vw - marginX, bottom: vh - marginY },
      },
    ];
    const targetCenterY = (paddedTarget.top + paddedTarget.bottom) / 2;
    const ordered = targetCenterY < vh * 0.45 ? [candidates[1], candidates[0]] : candidates;
    let best = ordered[0];
    let bestOverlap = intersectionArea(ordered[0].rect, paddedTarget);
    for (const candidate of ordered.slice(1)) {
      const area = intersectionArea(candidate.rect, paddedTarget);
      if (area < bestOverlap) {
        best = candidate;
        bestOverlap = area;
      }
    }
    return best.dock;
  }

  const margin = 14;
  const candW = Math.max(200, Math.min(cardSize.width || DEFAULT_CARD_SIZE.width, vw - margin * 2));
  const candH = Math.max(120, Math.min(cardSize.height || DEFAULT_CARD_SIZE.height, vh - margin * 2));
  const candidates: Array<{ dock: TourDock; rect: { left: number; top: number; right: number; bottom: number } }> = [
    {
      dock: 'bottom-right',
      rect: { left: vw - margin - candW, top: vh - margin - candH, right: vw - margin, bottom: vh - margin },
    },
    {
      dock: 'bottom-left',
      rect: { left: margin, top: vh - margin - candH, right: margin + candW, bottom: vh - margin },
    },
    {
      dock: 'top-right',
      rect: { left: vw - margin - candW, top: margin, right: vw - margin, bottom: margin + candH },
    },
    {
      dock: 'top-left',
      rect: { left: margin, top: margin, right: margin + candW, bottom: margin + candH },
    },
  ];

  let best = candidates[0];
  let bestOverlap = intersectionArea(candidates[0].rect, paddedTarget);
  for (const candidate of candidates.slice(1)) {
    const area = intersectionArea(candidate.rect, paddedTarget);
    if (area < bestOverlap) {
      best = candidate;
      bestOverlap = area;
    }
  }
  return best.dock;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = window.setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

async function waitForElement(selector: string, signal: AbortSignal, timeoutMs = 2000): Promise<HTMLElement | null> {
  const start = performance.now();
  while (!signal.aborted && performance.now() - start < timeoutMs) {
    const el = document.querySelector<HTMLElement>(selector);
    if (el && el.getClientRects().length > 0) return el;
    await sleep(60, signal);
  }
  return null;
}

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  if (descriptor?.set) {
    descriptor.set.call(input, value);
  } else {
    input.value = value;
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

export function AppTour({
  mode = 'pos',
  branchId,
  initialFlowId = null,
  onClearInitialFlow,
  onSwitchModeAndLaunch,
  isPracticeMode = false,
  onStartPractice,
  onExitPractice,
  onResetPractice,
  onSimulateStep,
  onNavigate,
  onNavigateAdmin,
  onClose,
}: AppTourProps) {
  const [activeFlowId, setActiveFlowId] = useState<string | null>(() => {
    if (!initialFlowId) return null;
    const found = WALKTHROUGH_FLOWS.find((f) => f.id === initialFlowId);
    if (!found) return null;
    const incompatible = (found.scope === 'pos' && mode === 'admin') || (found.scope === 'admin' && mode === 'pos');
    return incompatible && !onSwitchModeAndLaunch ? null : initialFlowId;
  });
  const [stepIndex, setStepIndex] = useState(0);
  const [autoDock, setAutoDock] = useState<TourDock>('bottom-right');
  const [manualDock, setManualDock] = useState<TourDock | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [simulatedKey, setSimulatedKey] = useState<string | null>(null);
  const [acting, setActing] = useState(false);
  const [liveCaption, setLiveCaption] = useState<string | null>(null);
  const [practiceInterrupted, setPracticeInterrupted] = useState(false);
  const [targetFallbackNote, setTargetFallbackNote] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<React.CSSProperties>();
  const [narration, setNarration] = useState<NarrationSnapshot>({
    status: 'idle',
    voiceQuality: 'none',
    voiceName: null,
    fallbackText: null,
    hasLastText: false,
  });

  const dialogRef = useModalFocus(activeFlowId === null, onClose);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const narratorRef = useRef<TourNarratorController | null>(null);
  const navigatePos = useEffectEvent(onNavigate);
  const navigateAdmin = useEffectEvent((tab: AdminTourTabId) => onNavigateAdmin?.(tab));
  const ensurePractice = useEffectEvent(() => onStartPractice?.());
  const clearInitial = useEffectEvent(() => onClearInitialFlow?.());
  const closeTour = useEffectEvent(onClose);

  const actionAbortRef = useRef<AbortController | null>(null);
  const activeElementRef = useRef<HTMLElement | null>(null);
  const practiceModeRef = useRef(isPracticeMode);
  practiceModeRef.current = isPracticeMode;
  const wasPracticeActiveRef = useRef(isPracticeMode);
  const activatingPracticeRef = useRef(false);
  const pendingSimRef = useRef<{ stepKey: string; step: WalkthroughStep } | null>(null);
  const practiceWaitTimerRef = useRef<number | null>(null);
  const prevFlowIdRef = useRef<string | null>(null);

  const activeFlow = WALKTHROUGH_FLOWS.find((f) => f.id === activeFlowId) ?? null;
  const step = activeFlow ? activeFlow.steps[stepIndex] : null;
  const isLast = activeFlow ? stepIndex === activeFlow.steps.length - 1 : false;

  // Voluntary SpeechSynthesis narrator (silent until operator clicks Escuchar)
  useEffect(() => {
    const controller = createBrowserTourNarrator((snap) => setNarration(snap));
    narratorRef.current = controller;
    setNarration(controller.getSnapshot());
    return () => {
      controller.dispose();
      narratorRef.current = null;
    };
  }, []);

  function clearPracticeWaitTimer() {
    if (practiceWaitTimerRef.current !== null) {
      window.clearTimeout(practiceWaitTimerRef.current);
      practiceWaitTimerRef.current = null;
    }
  }

  function clearFlashElement() {
    if (activeElementRef.current) {
      activeElementRef.current.classList.remove('tour-action-flash');
      activeElementRef.current = null;
    }
  }

  function abortRunningAnimation() {
    actionAbortRef.current?.abort();
    pendingSimRef.current = null;
    clearPracticeWaitTimer();
    clearFlashElement();
    setActing(false);
  }

  function stopNarration() {
    narratorRef.current?.stop();
  }

  function getMeasuredCardSize() {
    const rect = cardRef.current?.getBoundingClientRect();
    if (rect && rect.width > 40 && rect.height > 40) {
      return { width: rect.width, height: rect.height };
    }
    return minimized ? { width: 310, height: 54 } : DEFAULT_CARD_SIZE;
  }

  function computeDockForRect(box: RectLike): TourDock {
    return chooseBestTourDock(box, getMeasuredCardSize(), {
      width: window.innerWidth,
      height: window.innerHeight,
    });
  }

  function highlightElement(el: HTMLElement | null) {
    clearFlashElement();
    if (!el) return;
    activeElementRef.current = el;
    el.classList.add('tour-action-flash');
    el.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'center',
      inline: 'nearest',
    });
    const box = el.getBoundingClientRect();
    setAutoDock(computeDockForRect(box));
    const top = Math.max(4, box.top - 5);
    const left = Math.max(4, box.left - 5);
    const right = Math.min(document.documentElement.clientWidth - 4, box.right + 5);
    const bottom = Math.min(window.innerHeight - 4, box.bottom + 5);
    if (right > left && bottom > top) {
      setHighlight({ top, left, width: right - left, height: bottom - top });
    }
  }

  // Handle initialFlowId with role compatibility check
  useEffect(() => {
    if (!initialFlowId) return;
    const found = WALKTHROUGH_FLOWS.find((f) => f.id === initialFlowId);
    clearInitial();
    if (!found) return;
    const needsPos = found.scope === 'pos' && mode === 'admin';
    const needsAdmin = found.scope === 'admin' && mode === 'pos';
    if (needsPos || needsAdmin) {
      if (onSwitchModeAndLaunch) {
        onSwitchModeAndLaunch(initialFlowId);
      }
      return;
    }
    stopNarration();
    activatingPracticeRef.current = true;
    ensurePractice();
    setPracticeInterrupted(false);
    setMinimized(false);
    setActiveFlowId(initialFlowId);
    setStepIndex(0);
    setManualDock(null);
    setSimulatedKey(null);
  }, [initialFlowId, mode, onSwitchModeAndLaunch]);

  // Monitor Practice Mode strictly: animations never run outside practice mode
  useEffect(() => {
    if (isPracticeMode) {
      wasPracticeActiveRef.current = true;
      activatingPracticeRef.current = false;
      clearPracticeWaitTimer();
      setPracticeInterrupted(false);

      const pending = pendingSimRef.current;
      if (pending) {
        pendingSimRef.current = null;
        if (pending.step.demoActions && pending.step.demoActions.length > 0) {
          void runDemoActions(pending.step.demoActions, pending.stepKey);
        } else if (pending.step.simulate && onSimulateStep) {
          onSimulateStep((prev) => pending.step.simulate!(prev, branchId));
          setSimulatedKey(pending.stepKey);
          setLiveCaption('Listo en práctica.');
        }
      }
      return;
    }

    if (activeFlowId !== null && wasPracticeActiveRef.current) {
      abortRunningAnimation();
      stopNarration();
      setLiveCaption(null);
      setPracticeInterrupted(true);
    }
    wasPracticeActiveRef.current = false;
  }, [isPracticeMode, activeFlowId]);

  // Move focus cleanly into the active tour card when entering a flow
  useEffect(() => {
    if (activeFlowId && prevFlowIdRef.current === null) {
      requestAnimationFrame(() => {
        cardRef.current?.focus({ preventScroll: true });
      });
    }
    prevFlowIdRef.current = activeFlowId;
  }, [activeFlowId]);

  // Observe active step target, cancel narration on step/flow/mode change
  useEffect(() => {
    abortRunningAnimation();
    stopNarration();
    setLiveCaption(null);
    setManualDock(null);
    setTargetFallbackNote(null);

    if (!activeFlow || !step) {
      setHighlight(undefined);
      return;
    }

    if (!practiceModeRef.current && !practiceInterrupted) {
      activatingPracticeRef.current = true;
      ensurePractice();
      clearPracticeWaitTimer();
      practiceWaitTimerRef.current = window.setTimeout(() => {
        activatingPracticeRef.current = false;
        if (!practiceModeRef.current) {
          setPracticeInterrupted(true);
        }
      }, 900);
    }

    setHighlight(undefined);
    setSimulatedKey(null);

    if (mode === 'admin' && onNavigateAdmin) {
      navigateAdmin(step.adminTab ?? 'resumen');
    } else {
      navigatePos(step.tab);
    }

    const expectedTabValue = mode === 'admin' ? (step.adminTab ?? 'resumen') : step.tab;
    const candidateSelectors = resolveStepSelectors(step, mode);
    let target: HTMLElement | null = null;
    let frame = 0;

    function measure() {
      const targetEl = activeElementRef.current ?? target;
      if (!targetEl || !targetEl.getClientRects().length) return;
      const box = targetEl.getBoundingClientRect();
      setAutoDock(computeDockForRect(box));
      const top = Math.max(4, box.top - 5);
      const left = Math.max(4, box.left - 5);
      const right = Math.min(document.documentElement.clientWidth - 4, box.right + 5);
      const bottom = Math.min(window.innerHeight - 4, box.bottom + 5);
      setHighlight(
        right > left && bottom > top
          ? { top, left, width: right - left, height: bottom - top }
          : undefined,
      );
    }

    function scheduleMeasure() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    }

    function findTarget() {
      const currentTab = document.querySelector<HTMLElement>('.main-content')?.dataset.workspaceTab;
      if (currentTab !== expectedTabValue) return;
      let candidate: HTMLElement | null = null;
      for (const selector of candidateSelectors) {
        const el = document.querySelector<HTMLElement>(selector);
        if (el?.getClientRects().length) {
          candidate = el;
          break;
        }
      }
      if (!candidate) return;
      target = candidate;
      setTargetFallbackNote(null);
      observer.disconnect();
      const box = candidate.getBoundingClientRect();
      const previewDock = computeDockForRect(box);
      const isMobileTopDock = window.innerWidth <= 640 && previewDock.startsWith('top');
      if (isMobileTopDock && box.height < window.innerHeight * 0.62) {
        const desiredTop = Math.min(318, Math.round(window.innerHeight * 0.41));
        if (box.top < desiredTop) {
          window.scrollBy({ top: box.top - desiredTop, behavior: 'auto' });
        }
      } else if (box.top < 8 || box.bottom > window.innerHeight * 0.65) {
        window.scrollBy({ top: box.top - 84, behavior: 'auto' });
      }
      measure();
    }

    const observer = new MutationObserver(findTarget);
    const workspace = document.querySelector('.workspace');
    if (workspace) {
      observer.observe(workspace, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-workspace-tab', 'style'],
      });
    }
    const fallbackTimer = window.setTimeout(() => {
      if (!target) {
        setTargetFallbackNote('Sección abierta en pantalla');
      }
    }, 1800);

    frame = requestAnimationFrame(findTarget);
    window.addEventListener('resize', scheduleMeasure);
    window.addEventListener('scroll', scheduleMeasure, true);
    return () => {
      window.clearTimeout(fallbackTimer);
      clearPracticeWaitTimer();
      actionAbortRef.current?.abort();
      clearFlashElement();
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', scheduleMeasure);
      window.removeEventListener('scroll', scheduleMeasure, true);
    };
  }, [activeFlow?.id, stepIndex, mode]);

  // Global keyboard handler (Escape always closes & stops narration; arrows navigate steps outside inputs)
  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        abortRunningAnimation();
        stopNarration();
        closeTour();
        return;
      }
      if (!activeFlow || acting) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (isEditableTarget(event.target)) return;

      if (event.key === 'ArrowRight' && !isLast) {
        event.preventDefault();
        setStepIndex((index) => Math.min(index + 1, activeFlow.steps.length - 1));
      } else if (event.key === 'ArrowLeft' && stepIndex > 0) {
        event.preventDefault();
        setStepIndex((index) => Math.max(index - 1, 0));
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [activeFlow, acting, isLast, stepIndex]);

  function startFlow(flowId: string) {
    const flow = WALKTHROUGH_FLOWS.find((f) => f.id === flowId);
    if (!flow) return;

    const needsPos = flow.scope === 'pos' && mode === 'admin';
    const needsAdmin = flow.scope === 'admin' && mode === 'pos';
    if (needsPos || needsAdmin) {
      if (onSwitchModeAndLaunch) {
        stopNarration();
        onSwitchModeAndLaunch(flowId);
      }
      return;
    }

    stopNarration();
    activatingPracticeRef.current = true;
    onStartPractice?.();
    setPracticeInterrupted(false);
    setMinimized(false);
    setActiveFlowId(flowId);
    setStepIndex(0);
    setSimulatedKey(null);
  }

  async function runDemoActions(actions: GuidedAction[], stepKey: string) {
    if (!canExecuteTourAction(practiceModeRef.current, false)) {
      setPracticeInterrupted(true);
      return;
    }

    stopNarration();
    actionAbortRef.current?.abort();
    const controller = new AbortController();
    actionAbortRef.current = controller;
    const { signal } = controller;
    const reduced = prefersReducedMotion();

    setActing(true);
    setLiveCaption(reduced ? 'Aplicando ejemplo…' : 'Mostrando ejemplo…');

    try {
      for (const action of actions) {
        if (!canExecuteTourAction(practiceModeRef.current, signal.aborted)) return;

        if (action.type === 'pause') {
          if (action.caption) setLiveCaption(action.caption);
          await sleep(reduced ? Math.min(action.ms, 180) : action.ms, signal);
          continue;
        }

        if (action.type === 'click') {
          if (action.onlyIfMissingSelector && document.querySelector(action.onlyIfMissingSelector)) {
            continue;
          }
          setLiveCaption(action.caption);
          const el = await waitForElement(action.selector, signal);
          if (!el || !canExecuteTourAction(practiceModeRef.current, signal.aborted)) continue;
          highlightElement(el);
          await sleep(reduced ? 140 : (action.delayMs ?? 380), signal);
          if (!canExecuteTourAction(practiceModeRef.current, signal.aborted)) return;
          el.click();
          await sleep(reduced ? 120 : 260, signal);
          continue;
        }

        if (action.type === 'type') {
          setLiveCaption(action.caption);
          const el = await waitForElement(action.selector, signal);
          if (!el || !(el instanceof HTMLInputElement) || !canExecuteTourAction(practiceModeRef.current, signal.aborted)) {
            continue;
          }
          highlightElement(el);
          el.focus();
          if (reduced) {
            setNativeInputValue(el, action.text);
            await sleep(180, signal);
            continue;
          }
          setNativeInputValue(el, '');
          await sleep(160, signal);
          const perChar = action.charDelayMs ?? Math.max(28, Math.min(55, Math.round(900 / Math.max(1, action.text.length))));
          for (let idx = 1; idx <= action.text.length; idx += 1) {
            if (!canExecuteTourAction(practiceModeRef.current, signal.aborted)) return;
            setNativeInputValue(el, action.text.slice(0, idx));
            await sleep(perChar, signal);
          }
          await sleep(220, signal);
          continue;
        }

        if (action.type === 'check') {
          setLiveCaption(action.caption);
          const el = await waitForElement(action.selector, signal);
          if (!el || !(el instanceof HTMLInputElement) || !canExecuteTourAction(practiceModeRef.current, signal.aborted)) {
            continue;
          }
          highlightElement(el);
          await sleep(reduced ? 140 : (action.delayMs ?? 320), signal);
          if (!canExecuteTourAction(practiceModeRef.current, signal.aborted)) return;
          if (el.checked !== action.checked) {
            el.click();
          }
          await sleep(reduced ? 120 : 260, signal);
        }
      }

      if (canExecuteTourAction(practiceModeRef.current, signal.aborted)) {
        setSimulatedKey(stepKey);
        setLiveCaption('Ejemplo listo en pantalla.');
        await sleep(reduced ? 300 : 800, signal);
      }
    } finally {
      if (!signal.aborted) {
        setActing(false);
        clearFlashElement();
      }
    }
  }

  function handleSimulate() {
    if (!step) return;
    const stepKey = `${activeFlowId}:${stepIndex}`;
    const hasActions = Boolean(step.demoActions && step.demoActions.length > 0);
    const hasStateSim = Boolean(step.simulate && onSimulateStep);
    if (!hasActions && !hasStateSim) return;

    stopNarration();

    if (!practiceModeRef.current) {
      pendingSimRef.current = { stepKey, step };
      setPracticeInterrupted(false);
      setLiveCaption('Activando modo práctica…');
      activatingPracticeRef.current = true;
      onStartPractice?.();
      clearPracticeWaitTimer();
      practiceWaitTimerRef.current = window.setTimeout(() => {
        activatingPracticeRef.current = false;
        if (!practiceModeRef.current && pendingSimRef.current) {
          pendingSimRef.current = null;
          setPracticeInterrupted(true);
          setLiveCaption('No se activó el modo práctica; acción cancelada.');
        }
      }, 1200);
      return;
    }

    if (hasActions && step.demoActions) {
      void runDemoActions(step.demoActions, stepKey);
      return;
    }
    if (step.simulate && onSimulateStep) {
      onSimulateStep((prev) => step.simulate!(prev, branchId));
      setSimulatedKey(stepKey);
    }
  }

  function handleSpeakStep() {
    if (!step || !narratorRef.current) return;
    narratorRef.current.speak(buildStepNarrationText(step));
  }

  // ================= CATALOG VIEW (MENU DE FLUJOS) =================
  if (!activeFlow || !step) {
    const canSwitchMode = Boolean(onSwitchModeAndLaunch);
    const { generalFlow, sameViewFlows, otherViewFlows } = getVisibleCatalogFlows(
      WALKTHROUGH_FLOWS,
      mode,
      canSwitchMode,
    );
    const currentViewLabel = mode === 'admin' ? 'En dirección' : 'En mostrador';
    const otherViewLabel = mode === 'admin' ? 'En mostrador' : 'En dirección';

    return (
      <div
        ref={dialogRef}
        className="app-tour-catalog-backdrop"
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby="app-tour-catalog-title"
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            stopNarration();
            onClose();
          }
        }}
      >
        <div className="app-tour-catalog-card">
          <div className="app-tour-catalog-head">
            <div>
              <h2 id="app-tour-catalog-title">Manual de práctica</h2>
              <p className="app-tour-catalog-sub">
                Usa datos de prueba sin tocar tu información real.
                {canSwitchMode ? ' Si eliges una guía de otra vista, cambia sola.' : ''}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm app-tour-close"
              onClick={() => {
                stopNarration();
                onClose();
              }}
              aria-label="Cerrar manual"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          {generalFlow && (
            <button
              type="button"
              className="app-tour-featured-btn"
              onClick={() => startFlow(generalFlow.id)}
            >
              <div className="app-tour-featured-copy">
                <strong>{generalFlow.title}</strong>
                <p>{generalFlow.subtitle}</p>
              </div>
              <span className="app-tour-featured-meta">
                {generalFlow.durationLabel} <ChevronRight size={15} aria-hidden="true" />
              </span>
            </button>
          )}

          <div className="app-tour-section-block">
            <span className="app-tour-section-label">{currentViewLabel}</span>
            <div className="app-tour-flow-grid">
              {sameViewFlows.map((flow) => (
                <button
                  key={flow.id}
                  type="button"
                  className="app-tour-flow-btn"
                  onClick={() => startFlow(flow.id)}
                >
                  <strong>{flow.title}</strong>
                  <p>{flow.subtitle}</p>
                  <span className="app-tour-flow-cta">
                    {flow.durationLabel} <ChevronRight size={14} aria-hidden="true" />
                  </span>
                </button>
              ))}
            </div>
          </div>

          {otherViewFlows.length > 0 && (
            <div className="app-tour-section-block">
              <span className="app-tour-section-label">{otherViewLabel} · cambia sola</span>
              <div className="app-tour-flow-grid">
                {otherViewFlows.map((flow) => (
                  <button
                    key={flow.id}
                    type="button"
                    className="app-tour-flow-btn"
                    onClick={() => startFlow(flow.id)}
                  >
                    <strong>{flow.title}</strong>
                    <p>{flow.subtitle}</p>
                    <span className="app-tour-flow-cta">
                      {flow.durationLabel} <ChevronRight size={14} aria-hidden="true" />
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="app-tour-catalog-footer">
            {isPracticeMode ? (
              <div className="order-actions">
                {onResetPractice && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={onResetPractice}
                  >
                    <RotateCcw size={14} aria-hidden="true" /> Reiniciar pruebas
                  </button>
                )}
                {onExitPractice && (
                  <button
                    type="button"
                    className="btn btn-warning btn-sm"
                    onClick={() => {
                      stopNarration();
                      onExitPractice();
                      onClose();
                    }}
                  >
                    Salir a datos reales
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  onStartPractice?.();
                  onClose();
                }}
              >
                <Play size={14} aria-hidden="true" /> Practicar libremente
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                stopNarration();
                onClose();
              }}
            >
              Cerrar
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ================= ACTIVE NON-BLOCKING GUIDED VIEW =================
  const stepSimKey = `${activeFlowId}:${stepIndex}`;
  const isSimulated = simulatedKey === stepSimKey;
  const hasSim = Boolean((step.demoActions && step.demoActions.length > 0) || (step.simulate && onSimulateStep));
  const effectiveDock = manualDock ?? autoDock;
  const dockClasses = `${effectiveDock.startsWith('top') ? ' dock-top' : ''}${
    effectiveDock.endsWith('left') ? ' dock-left' : ''
  }`;
  const practiceBlocked = !isPracticeMode && (practiceInterrupted || !activatingPracticeRef.current);
  const isSpeakingOrPaused = narration.status === 'speaking' || narration.status === 'paused';

  return (
    <div
      className={`app-tour-overlay non-blocking${dockClasses}`}
      role="region"
      aria-label={`Guía: ${activeFlow.title}`}
    >
      {highlight && !minimized && (
        <div
          className={`app-tour-spotlight${acting ? ' is-acting' : ''}`}
          style={highlight}
          aria-hidden="true"
        />
      )}

      <div
        ref={cardRef}
        tabIndex={-1}
        className={`app-tour-card${minimized ? ' minimized' : ''}`}
      >
        <div className="app-tour-head">
          <div className="app-tour-head-left">
            <button
              type="button"
              className="app-tour-back-link"
              onClick={() => {
                abortRunningAnimation();
                stopNarration();
                setActiveFlowId(null);
              }}
            >
              ← Guías
            </button>
            <span className="app-tour-step-count" aria-label={`Paso ${stepIndex + 1} de ${activeFlow.steps.length}`}>
              {stepIndex + 1} / {activeFlow.steps.length}
            </span>
          </div>
          <div className="app-tour-head-actions">
            {!minimized && (
              <button
                type="button"
                className="btn btn-secondary btn-sm app-tour-head-btn"
                title="Cambiar esquina de la tarjeta"
                aria-label="Cambiar esquina de la tarjeta"
                onClick={() => {
                  const curIdx = DOCK_CYCLE.indexOf(effectiveDock);
                  setManualDock(DOCK_CYCLE[(curIdx + 1) % DOCK_CYCLE.length]);
                }}
              >
                <MoveVertical size={13} aria-hidden="true" />
                Mover
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm app-tour-head-btn"
              title={minimized ? 'Expandir guía' : 'Minimizar guía'}
              aria-label={minimized ? 'Expandir guía' : 'Minimizar guía'}
              aria-expanded={!minimized}
              onClick={() => setMinimized((prev) => !prev)}
            >
              {minimized ? <Maximize2 size={13} aria-hidden="true" /> : <Minimize2 size={13} aria-hidden="true" />}
              {minimized ? 'Expandir' : 'Minimizar'}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm app-tour-close"
              onClick={() => {
                abortRunningAnimation();
                stopNarration();
                onClose();
              }}
              aria-label="Cerrar guía"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        {minimized ? (
          <div className="app-tour-minimized-row">
            <span className="app-tour-minimized-title">{step.title}</span>
            {isSpeakingOrPaused && (
              <button
                type="button"
                className="btn btn-secondary btn-sm app-tour-audio-mini"
                aria-label="Detener voz"
                onClick={stopNarration}
              >
                <Square size={12} aria-hidden="true" /> Detener voz
              </button>
            )}
          </div>
        ) : (
          <>
            {practiceBlocked && (
              <div className="app-tour-practice-guard" role="alert">
                <AlertTriangle size={16} aria-hidden="true" />
                <div>
                  <strong>Modo práctica detenido</strong>
                  <p>
                    Saliste a datos reales; las acciones de ejemplo se pausaron.
                  </p>
                  {onStartPractice && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        activatingPracticeRef.current = true;
                        setPracticeInterrupted(false);
                        onStartPractice();
                      }}
                    >
                      Volver a práctica
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="app-tour-copy" aria-live="polite" aria-atomic="true">
              <h2>{step.title}</h2>
              <p>{step.description}</p>
              {step.tip && <p className="app-tour-tip">{step.tip}</p>}
              {targetFallbackNote && (
                <div className="app-tour-fallback-note">{targetFallbackNote}</div>
              )}
            </div>

            <div className="app-tour-audio-bar">
              {narration.status === 'unsupported' ? (
                <span className="app-tour-audio-fallback" role="status">
                  {narration.fallbackText ?? 'Sin lectura por voz en este equipo. Sigue el texto.'}
                </span>
              ) : isSpeakingOrPaused ? (
                <div className="app-tour-audio-controls">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm app-tour-audio-btn"
                    onClick={() =>
                      narration.status === 'speaking'
                        ? narratorRef.current?.pause()
                        : narratorRef.current?.resume()
                    }
                  >
                    {narration.status === 'speaking' ? (
                      <>
                        <Pause size={13} aria-hidden="true" /> Pausar
                      </>
                    ) : (
                      <>
                        <Play size={13} aria-hidden="true" /> Seguir
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm app-tour-audio-btn"
                    onClick={() => void narratorRef.current?.repeat()}
                  >
                    <RotateCcw size={13} aria-hidden="true" /> Repetir
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm app-tour-audio-btn"
                    onClick={stopNarration}
                  >
                    <Square size={12} aria-hidden="true" /> Detener
                  </button>
                  <span className="app-tour-audio-status" role="status">
                    {narration.status === 'speaking' ? 'Leyendo…' : 'En pausa'}
                  </span>
                </div>
              ) : (
                <div className="app-tour-audio-controls">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm app-tour-audio-btn"
                    aria-label="Escuchar este paso en voz alta"
                    onClick={handleSpeakStep}
                  >
                    <Volume2 size={14} aria-hidden="true" /> Escuchar paso
                  </button>
                  {narration.fallbackText && (
                    <span className="app-tour-audio-fallback" role="status">
                      {narration.fallbackText}
                    </span>
                  )}
                </div>
              )}
            </div>

            {liveCaption && (
              <div className="app-tour-live-caption" role="status">
                <span className="app-tour-live-dot" aria-hidden="true" />
                <span>{liveCaption}</span>
              </div>
            )}

            {hasSim && (
              <div className="app-tour-sim-box">
                <button
                  type="button"
                  className={`btn btn-sm btn-full ${isSimulated ? 'btn-success' : 'btn-primary'}`}
                  disabled={acting || practiceBlocked}
                  onClick={handleSimulate}
                >
                  {acting ? (
                    <>
                      <Play size={14} aria-hidden="true" /> Mostrando…
                    </>
                  ) : isSimulated ? (
                    <>
                      <CheckCircle2 size={15} aria-hidden="true" /> Repetir ejemplo
                    </>
                  ) : (
                    <>
                      <Play size={14} aria-hidden="true" /> {step.simLabel ?? 'Ver ejemplo'}
                    </>
                  )}
                </button>
              </div>
            )}

            <progress
              className="app-tour-progress-bar"
              value={stepIndex + 1}
              max={activeFlow.steps.length}
              aria-label={`Progreso de la guía: paso ${stepIndex + 1} de ${activeFlow.steps.length}`}
            />

            <div className="app-tour-nav">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={stepIndex === 0}
                onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
              >
                <ArrowLeft size={15} aria-hidden="true" /> Atrás
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() =>
                  isLast
                    ? setActiveFlowId(null)
                    : setStepIndex((i) => Math.min(activeFlow.steps.length - 1, i + 1))
                }
              >
                {isLast ? 'Ver más guías' : 'Siguiente'}
                {!isLast && <ArrowRight size={15} aria-hidden="true" />}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
