export const DEFAULT_NARRATION_LANG = 'es-MX';
export const DEFAULT_NARRATION_RATE = 0.92;

export type NarrationStatus = 'idle' | 'speaking' | 'paused' | 'unsupported' | 'error';
export type VoiceQuality = 'es-MX' | 'es-fallback' | 'none';

export interface VoiceLike {
  name: string;
  lang: string;
  localService?: boolean;
}

export interface SpeechUtteranceLike {
  text: string;
  lang: string;
  rate: number;
  pitch: number;
  voice: VoiceLike | null;
  onend: ((event?: unknown) => void) | null;
  onerror: ((event?: { error?: string }) => void) | null;
}

export interface SpeechSynthesisLike {
  speaking?: boolean;
  paused?: boolean;
  getVoices: () => VoiceLike[];
  speak: (utterance: SpeechUtteranceLike) => void;
  cancel: () => void;
  pause: () => void;
  resume: () => void;
  addEventListener?: (type: 'voiceschanged', listener: () => void) => void;
  removeEventListener?: (type: 'voiceschanged', listener: () => void) => void;
}

export interface NarrationSnapshot {
  status: NarrationStatus;
  voiceQuality: VoiceQuality;
  voiceName: string | null;
  fallbackText: string | null;
  hasLastText: boolean;
}

export interface TourNarratorController {
  getSnapshot: () => NarrationSnapshot;
  speak: (text: string) => boolean;
  pause: () => void;
  resume: () => void;
  repeat: () => boolean;
  stop: () => void;
  dispose: () => void;
}

const LATAM_SPANISH_PREFIXES = ['es-419', 'es-us', 'es-co', 'es-ar', 'es-cl', 'es-pe', 'es-uy', 'es-ec'];
const NATURAL_VOICE_HINTS = ['natural', 'neural', 'online', 'google', 'enhanced', 'premium', 'siri', 'wavenet', 'studio'];
const LEGACY_ROBOTIC_HINTS = ['sabina', 'raul', 'raúl', 'helena', 'pablo', 'laura'];
const MX_VOICE_HINTS = ['mexico', 'méxico', 'dalia', 'jorge', 'paulina'];

function normalizeLang(lang: string): string {
  return (lang || '').toLowerCase().replace(/_/g, '-').trim();
}

export function isNaturalVoice(voice: VoiceLike): boolean {
  const lower = voice.name.toLowerCase();
  if (NATURAL_VOICE_HINTS.some((hint) => lower.includes(hint))) {
    return true;
  }
  if (LEGACY_ROBOTIC_HINTS.some((hint) => lower.includes(hint))) {
    return false;
  }
  return voice.localService === false;
}

function isMxLocale(lang: string): boolean {
  const norm = normalizeLang(lang);
  return norm === 'es-mx' || norm.startsWith('es-mx-');
}

function isLatamLocale(lang: string): boolean {
  const norm = normalizeLang(lang);
  return LATAM_SPANISH_PREFIXES.some((prefix) => norm === prefix || norm.startsWith(`${prefix}-`));
}

function isAnySpanishLocale(lang: string): boolean {
  const norm = normalizeLang(lang);
  return norm === 'es' || norm.startsWith('es-');
}

function scoreSpanishVoice(voice: VoiceLike): number {
  let score = 0;
  if (isNaturalVoice(voice)) score += 100;
  if (isMxLocale(voice.lang)) score += 40;
  else if (isLatamLocale(voice.lang)) score += 25;
  else if (isAnySpanishLocale(voice.lang)) score += 10;

  const lower = voice.name.toLowerCase();
  if (MX_VOICE_HINTS.some((hint) => lower.includes(hint))) score += 8;
  if (LEGACY_ROBOTIC_HINTS.some((hint) => lower.includes(hint))) score -= 10;
  return score;
}

export function pickMexicanSpanishVoice(voices: readonly VoiceLike[]): {
  voice: VoiceLike | null;
  quality: VoiceQuality;
} {
  const spanishVoices = voices.filter((v) => isAnySpanishLocale(v.lang));
  if (!spanishVoices.length) {
    return { voice: null, quality: 'none' };
  }

  const best = [...spanishVoices].sort((a, b) => scoreSpanishVoice(b) - scoreSpanishVoice(a))[0];
  return {
    voice: best,
    quality: isMxLocale(best.lang) ? 'es-MX' : 'es-fallback',
  };
}

function ensureSentenceEnding(text: string): string {
  const clean = text.replace(/→/g, ', luego ').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return /[.!?…]$/.test(clean) ? clean : `${clean}.`;
}

export function buildStepNarrationText(step: {
  title: string;
  description: string;
  tip?: string;
}): string {
  const parts = [ensureSentenceEnding(step.title), ensureSentenceEnding(step.description)];
  if (step.tip?.trim()) {
    parts.push(ensureSentenceEnding(`Tip: ${step.tip}`));
  }
  return parts.filter(Boolean).join(' ');
}

export function createTourNarrator(options: {
  synth: SpeechSynthesisLike | null;
  createUtterance: ((text: string) => SpeechUtteranceLike) | null;
  rate?: number;
  onStateChange?: (snapshot: NarrationSnapshot) => void;
}): TourNarratorController {
  const { synth, createUtterance, rate = DEFAULT_NARRATION_RATE, onStateChange } = options;
  const supported = Boolean(synth && createUtterance);

  let runToken = 0;
  let lastText = '';
  let snapshot: NarrationSnapshot = {
    status: supported ? 'idle' : 'unsupported',
    voiceQuality: 'none',
    voiceName: null,
    fallbackText: supported
      ? null
      : 'Sin lectura por voz en este equipo. Sigue el texto del paso.',
    hasLastText: false,
  };

  function emit(next: Partial<NarrationSnapshot>) {
    snapshot = { ...snapshot, ...next };
    onStateChange?.(snapshot);
  }

  function refreshVoiceMeta() {
    if (!synth) return;
    const picked = pickMexicanSpanishVoice(synth.getVoices());
    emit({
      voiceQuality: picked.quality,
      voiceName: picked.voice?.name ?? null,
    });
  }

  const handleVoicesChanged = () => refreshVoiceMeta();
  if (synth?.addEventListener) {
    synth.addEventListener('voiceschanged', handleVoicesChanged);
  }
  if (synth) {
    const initial = pickMexicanSpanishVoice(synth.getVoices());
    snapshot = {
      ...snapshot,
      voiceQuality: initial.quality,
      voiceName: initial.voice?.name ?? null,
    };
  }

  function speak(rawText: string): boolean {
    const cleanText = rawText.trim();
    if (!cleanText) return false;

    if (!synth || !createUtterance) {
      emit({
        status: 'unsupported',
        fallbackText: 'Sin lectura por voz en este equipo. Sigue el texto del paso.',
      });
      return false;
    }

    runToken += 1;
    const token = runToken;
    lastText = cleanText;

    try {
      synth.cancel();
    } catch {
      // ignore cancel errors on fresh start
    }

    const voices = synth.getVoices();
    const picked = pickMexicanSpanishVoice(voices);
    const missingSpanishVoice = voices.length > 0 && picked.quality === 'none';

    const utterance = createUtterance(cleanText);
    utterance.lang = picked.voice?.lang || DEFAULT_NARRATION_LANG;
    utterance.rate = rate;
    utterance.pitch = 1;
    utterance.voice = picked.voice;

    utterance.onend = () => {
      if (token !== runToken) return;
      emit({
        status: 'idle',
        fallbackText: missingSpanishVoice
          ? 'No hay voz en español instalada; sigue el texto del paso.'
          : null,
      });
    };

    utterance.onerror = (event) => {
      if (token !== runToken) return;
      const reason = event?.error?.toLowerCase() ?? '';
      if (reason === 'canceled' || reason === 'interrupted') {
        emit({ status: 'idle', fallbackText: null });
        return;
      }
      emit({
        status: 'error',
        fallbackText: missingSpanishVoice
          ? 'No hay voz en español instalada; sigue el texto del paso.'
          : 'No se pudo reproducir el audio. Sigue el texto del paso.',
      });
    };

    emit({
      status: 'speaking',
      voiceQuality: picked.quality,
      voiceName: picked.voice?.name ?? null,
      fallbackText: missingSpanishVoice
        ? 'No hay voz en español instalada; sigue el texto del paso.'
        : null,
      hasLastText: true,
    });

    try {
      synth.speak(utterance);
      return true;
    } catch {
      emit({
        status: 'error',
        fallbackText: 'No se pudo reproducir el audio. Sigue el texto del paso.',
      });
      return false;
    }
  }

  function pause() {
    if (!synth || snapshot.status !== 'speaking') return;
    try {
      synth.pause();
      emit({ status: 'paused' });
    } catch {
      // keep current state if browser pause fails
    }
  }

  function resume() {
    if (!synth || snapshot.status !== 'paused') return;
    try {
      synth.resume();
      emit({ status: 'speaking' });
    } catch {
      if (lastText) void speak(lastText);
    }
  }

  function repeat(): boolean {
    if (!lastText) return false;
    return speak(lastText);
  }

  function stop() {
    runToken += 1;
    if (synth) {
      try {
        synth.cancel();
      } catch {
        // ignore cancel errors on cleanup
      }
    }
    emit({
      status: supported ? 'idle' : 'unsupported',
      fallbackText: supported
        ? null
        : 'Sin lectura por voz en este equipo. Sigue el texto del paso.',
    });
  }

  function dispose() {
    stop();
    if (synth?.removeEventListener) {
      synth.removeEventListener('voiceschanged', handleVoicesChanged);
    }
  }

  return {
    getSnapshot: () => snapshot,
    speak,
    pause,
    resume,
    repeat,
    stop,
    dispose,
  };
}

export function createBrowserTourNarrator(
  onStateChange?: (snapshot: NarrationSnapshot) => void,
): TourNarratorController {
  const hasSynth =
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance === 'function';

  if (!hasSynth) {
    return createTourNarrator({
      synth: null,
      createUtterance: null,
      onStateChange,
    });
  }

  const synth = window.speechSynthesis;
  const wrappedSynth: SpeechSynthesisLike = {
    get speaking() {
      return synth.speaking;
    },
    get paused() {
      return synth.paused;
    },
    getVoices: () => synth.getVoices(),
    speak: (u) => synth.speak(u as unknown as SpeechSynthesisUtterance),
    cancel: () => synth.cancel(),
    pause: () => synth.pause(),
    resume: () => synth.resume(),
    addEventListener: synth.addEventListener
      ? (type, listener) => synth.addEventListener(type, listener)
      : undefined,
    removeEventListener: synth.removeEventListener
      ? (type, listener) => synth.removeEventListener(type, listener)
      : undefined,
  };

  return createTourNarrator({
    synth: wrappedSynth,
    createUtterance: (text) => new window.SpeechSynthesisUtterance(text) as unknown as SpeechUtteranceLike,
    rate: DEFAULT_NARRATION_RATE,
    onStateChange,
  });
}
