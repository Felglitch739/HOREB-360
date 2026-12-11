import { describe, expect, it } from 'vitest';
import {
  buildStepNarrationText,
  createTourNarrator,
  DEFAULT_NARRATION_RATE,
  isNaturalVoice,
  pickMexicanSpanishVoice,
  type NarrationSnapshot,
  type SpeechSynthesisLike,
  type SpeechUtteranceLike,
  type VoiceLike,
} from './tourNarration';

function createFakeSpeechEnv(voices: VoiceLike[]) {
  const spoken: SpeechUtteranceLike[] = [];
  let cancelCount = 0;
  let pauseCount = 0;
  let resumeCount = 0;

  const synth: SpeechSynthesisLike = {
    getVoices: () => voices,
    speak: (utterance) => {
      spoken.push(utterance);
    },
    cancel: () => {
      cancelCount += 1;
    },
    pause: () => {
      pauseCount += 1;
    },
    resume: () => {
      resumeCount += 1;
    },
  };

  const createUtterance = (text: string): SpeechUtteranceLike => ({
    text,
    lang: '',
    rate: 1,
    pitch: 1,
    voice: null,
    onend: null,
    onerror: null,
  });

  return {
    synth,
    createUtterance,
    spoken,
    counts: () => ({ cancelCount, pauseCount, resumeCount }),
  };
}

describe('tourNarration (voluntary es-MX SpeechSynthesis helper)', () => {
  it('prefers natural/neural voices over legacy robotic system voices', () => {
    const legacySabina: VoiceLike = { name: 'Microsoft Sabina - Spanish (Mexico)', lang: 'es-MX', localService: true };
    const naturalDalia: VoiceLike = {
      name: 'Microsoft Dalia Online (Natural) - Spanish (Mexico)',
      lang: 'es-MX',
      localService: false,
    };
    const googleLatam: VoiceLike = { name: 'Google español de Estados Unidos', lang: 'es-US', localService: false };
    const googleEs: VoiceLike = { name: 'Google español', lang: 'es-ES', localService: false };
    const enVoice: VoiceLike = { name: 'Samantha', lang: 'en-US', localService: true };

    expect(isNaturalVoice(legacySabina)).toBe(false);
    expect(isNaturalVoice(naturalDalia)).toBe(true);
    expect(isNaturalVoice(googleLatam)).toBe(true);

    // Edge: natural es-MX beats both Google LatAm and robotic Sabina
    expect(pickMexicanSpanishVoice([legacySabina, googleLatam, naturalDalia, enVoice])).toEqual({
      voice: naturalDalia,
      quality: 'es-MX',
    });

    // Chrome: natural Google LatAm beats robotic local Windows SAPI Sabina
    expect(pickMexicanSpanishVoice([legacySabina, googleEs, googleLatam, enVoice])).toEqual({
      voice: googleLatam,
      quality: 'es-fallback',
    });

    // Offline macOS/local without neural voices still picks es-MX over es-ES
    expect(pickMexicanSpanishVoice([enVoice, { name: 'Monica', lang: 'es-ES', localService: true }, legacySabina])).toEqual({
      voice: legacySabina,
      quality: 'es-MX',
    });

    expect(pickMexicanSpanishVoice([enVoice])).toEqual({
      voice: null,
      quality: 'none',
    });
  });

  it('formats concise Spanish narration text without raw arrow symbols', () => {
    expect(
      buildStepNarrationText({
        title: 'Órdenes y entrega',
        description: 'Mueve el folio de Recibido → Lavado → Listo',
        tip: 'Puedes cobrar sin ficha si va de paso',
      }),
    ).toBe(
      'Órdenes y entrega. Mueve el folio de Recibido , luego Lavado , luego Listo. Tip: Puedes cobrar sin ficha si va de paso.',
    );
  });

  it('never auto-speaks, uses chosen natural locale at 0.92 rate when activated, and supports pause/resume/repeat/stop', () => {
    const googleLatam: VoiceLike = { name: 'Google español de Estados Unidos', lang: 'es-US', localService: false };
    const env = createFakeSpeechEnv([googleLatam]);
    const states: NarrationSnapshot[] = [];

    const narrator = createTourNarrator({
      synth: env.synth,
      createUtterance: env.createUtterance,
      onStateChange: (s) => states.push(s),
    });

    // Starts silent until explicitly requested
    expect(env.spoken).toHaveLength(0);
    expect(narrator.getSnapshot().status).toBe('idle');

    expect(narrator.speak('Primer paso de prueba.')).toBe(true);
    expect(env.spoken).toHaveLength(1);
    expect(env.spoken[0].lang).toBe('es-US');
    expect(env.spoken[0].rate).toBe(DEFAULT_NARRATION_RATE);
    expect(env.spoken[0].rate).toBe(0.92);
    expect(env.spoken[0].voice).toBe(googleLatam);
    expect(narrator.getSnapshot().status).toBe('speaking');

    narrator.pause();
    expect(env.counts().pauseCount).toBe(1);
    expect(narrator.getSnapshot().status).toBe('paused');

    narrator.resume();
    expect(env.counts().resumeCount).toBe(1);
    expect(narrator.getSnapshot().status).toBe('speaking');

    expect(narrator.repeat()).toBe(true);
    expect(env.spoken).toHaveLength(2);
    expect(env.spoken[1].text).toBe('Primer paso de prueba.');

    env.spoken[0].onend?.();
    expect(narrator.getSnapshot().status).toBe('speaking');

    narrator.stop();
    expect(narrator.getSnapshot().status).toBe('idle');
    expect(env.counts().cancelCount).toBeGreaterThanOrEqual(3);
  });

  it('provides calm textual fallback when SpeechSynthesis is missing or lacks Spanish voices', () => {
    const unsupported = createTourNarrator({
      synth: null,
      createUtterance: null,
    });
    expect(unsupported.getSnapshot().status).toBe('unsupported');
    expect(unsupported.getSnapshot().fallbackText).toBeTruthy();
    expect(unsupported.speak('Hola')).toBe(false);

    const englishOnly = createFakeSpeechEnv([{ name: 'Alex', lang: 'en-US' }]);
    const narrator = createTourNarrator({
      synth: englishOnly.synth,
      createUtterance: englishOnly.createUtterance,
    });
    narrator.speak('Paso de prueba.');
    expect(narrator.getSnapshot().voiceQuality).toBe('none');
    expect(narrator.getSnapshot().fallbackText).toContain('español');

    englishOnly.spoken[0].onerror?.({ error: 'canceled' });
    expect(narrator.getSnapshot().status).toBe('idle');

    narrator.speak('Otro paso.');
    englishOnly.spoken[1].onerror?.({ error: 'synthesis-failed' });
    expect(narrator.getSnapshot().status).toBe('error');
    expect(narrator.getSnapshot().fallbackText).toBeTruthy();
  });
});
