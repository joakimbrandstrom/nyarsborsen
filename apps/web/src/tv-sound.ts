import type { PublicSnapshot } from "@nyarsborsen/shared/live";

export type TvSoundCue =
  "ready" | "news" | "up" | "down" | "open" | "halt" | "close" | "award";

export interface TvTone {
  frequency: number;
  start: number;
  duration: number;
  gain: number;
  wave: OscillatorType;
}

// Short, quiet, original non-musical cues synthesized in the browser. There
// are no recordings, no looping tracks and no background music, so a TV never
// depends on external services or protected works.
const cueTones: Record<TvSoundCue, readonly TvTone[]> = {
  ready: [
    { frequency: 329.63, start: 0, duration: 0.08, gain: 0.02, wave: "sine" },
  ],
  news: [
    {
      frequency: 587.33,
      start: 0,
      duration: 0.09,
      gain: 0.022,
      wave: "triangle",
    },
  ],
  up: [
    { frequency: 523.25, start: 0, duration: 0.12, gain: 0.024, wave: "sine" },
    {
      frequency: 659.25,
      start: 0.1,
      duration: 0.16,
      gain: 0.022,
      wave: "sine",
    },
  ],
  down: [
    { frequency: 392, start: 0, duration: 0.12, gain: 0.024, wave: "sine" },
    {
      frequency: 329.63,
      start: 0.1,
      duration: 0.16,
      gain: 0.022,
      wave: "sine",
    },
  ],
  open: [
    { frequency: 440, start: 0, duration: 0.12, gain: 0.02, wave: "sine" },
    {
      frequency: 554.37,
      start: 0.09,
      duration: 0.16,
      gain: 0.018,
      wave: "sine",
    },
  ],
  halt: [
    { frequency: 440, start: 0, duration: 0.1, gain: 0.02, wave: "triangle" },
    {
      frequency: 349.23,
      start: 0.08,
      duration: 0.14,
      gain: 0.018,
      wave: "triangle",
    },
  ],
  close: [
    { frequency: 392, start: 0, duration: 0.16, gain: 0.022, wave: "sine" },
    {
      frequency: 293.66,
      start: 0.14,
      duration: 0.24,
      gain: 0.02,
      wave: "sine",
    },
  ],
  award: [
    { frequency: 523.25, start: 0, duration: 0.14, gain: 0.022, wave: "sine" },
    {
      frequency: 659.25,
      start: 0.12,
      duration: 0.14,
      gain: 0.02,
      wave: "sine",
    },
    {
      frequency: 783.99,
      start: 0.24,
      duration: 0.28,
      gain: 0.018,
      wave: "sine",
    },
  ],
};

export function tonesForCue(cue: TvSoundCue): readonly TvTone[] {
  return cueTones[cue];
}

export interface TvSoundSignature {
  marketState: string;
  latestNewsId?: string;
  latestNewsDirection: -1 | 0 | 1;
  hasFinalResults: boolean;
}

export function soundSignature(
  snapshot: PublicSnapshot | undefined,
): TvSoundSignature | null {
  if (!snapshot) return null;
  const latest = snapshot.news[0];
  const firstChange = latest?.changes[0];
  const direction: -1 | 0 | 1 = firstChange
    ? firstChange.quote > firstChange.beforeQuote
      ? 1
      : firstChange.quote < firstChange.beforeQuote
        ? -1
        : 0
    : 0;
  return {
    marketState: snapshot.party.state,
    latestNewsId: latest?.id,
    latestNewsDirection: direction,
    hasFinalResults: Boolean(snapshot.finalResults),
  };
}

export function soundCueForChange(
  previous: TvSoundSignature | null | undefined,
  current: TvSoundSignature | null | undefined,
): TvSoundCue | null {
  if (!previous || !current) return null;
  if (current.hasFinalResults && !previous.hasFinalResults) return "award";
  if (current.marketState !== previous.marketState) {
    switch (current.marketState) {
      case "open":
        return "open";
      case "halted":
        return "halt";
      case "closed":
        return "close";
      case "archived":
        // Archiving a closed exchange is only a state-label change, not
        // another market close, so it must not repeat the close cue.
        return previous.marketState === "closed" ? null : "close";
      default:
        return "news";
    }
  }
  if (current.latestNewsId && current.latestNewsId !== previous.latestNewsId) {
    if (current.latestNewsDirection > 0) return "up";
    if (current.latestNewsDirection < 0) return "down";
    return "news";
  }
  return null;
}

export type AudioContextFactory = () => AudioContext | null;

function createDefaultAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const scope = window as unknown as {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  const Constructor = scope.AudioContext ?? scope.webkitAudioContext;
  if (!Constructor) return null;
  try {
    return new Constructor();
  } catch {
    return null;
  }
}

export interface TvSoundPlayer {
  unlock(): Promise<void>;
  play(cue: TvSoundCue): number;
  dispose(): void;
}

export function createTvSoundPlayer(
  factory: AudioContextFactory = createDefaultAudioContext,
): TvSoundPlayer {
  let context: AudioContext | null = null;
  let disposed = false;

  function livingContext(): AudioContext | null {
    if (disposed) return null;
    if (!context) context = factory();
    return context;
  }

  async function unlock(): Promise<void> {
    const current = livingContext();
    if (!current) return;
    try {
      if (current.state === "suspended") await current.resume();
    } catch {
      // Browsers can reject audio resumption without a user gesture. The TV
      // presentation stays fully usable with sound unavailable.
    }
  }

  function play(cue: TvSoundCue): number {
    if (disposed) return 0;
    // Playback only schedules audio after an explicit user gesture unlocked
    // the context, so no browser autoplay warning is triggered on page load.
    const current = context;
    if (!current) return 0;
    if (current.state === "suspended") {
      void current.resume().catch(() => undefined);
    }
    const base = current.currentTime + 0.01;
    let scheduled = 0;
    for (const tone of tonesForCue(cue)) {
      const oscillator = current.createOscillator();
      const gain = current.createGain();
      const start = base + tone.start;
      oscillator.type = tone.wave;
      oscillator.frequency.setValueAtTime(tone.frequency, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(tone.gain, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + tone.duration);
      oscillator.connect(gain);
      gain.connect(current.destination);
      oscillator.start(start);
      oscillator.stop(start + tone.duration + 0.02);
      scheduled += 1;
    }
    return scheduled;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    const current = context;
    context = null;
    if (current && typeof current.close === "function") {
      void current.close().catch(() => undefined);
    }
  }

  return { unlock, play, dispose };
}
