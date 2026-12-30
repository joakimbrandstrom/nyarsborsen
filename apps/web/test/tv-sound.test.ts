import type { MarketNews, PublicSnapshot } from "@nyarsborsen/shared/live";
import { describe, expect, it } from "vitest";
import {
  createTvSoundPlayer,
  soundCueForChange,
  soundSignature,
  tonesForCue,
  type TvSoundCue,
} from "../src/tv-sound.js";

function news(
  id: string,
  changes: MarketNews["changes"] = [],
  kind: MarketNews["kind"] = "game",
): MarketNews {
  return {
    id,
    revision: 1,
    kind,
    reason: `Händelse ${id}`,
    createdAt: "2026-12-31T23:00:00.000Z",
    changes,
  };
}

function snapshot({
  state = "open",
  latestNews,
  finalResults = false,
}: {
  state?: string;
  latestNews?: MarketNews;
  finalResults?: boolean;
} = {}): PublicSnapshot {
  return {
    party: { state },
    news: latestNews ? [latestNews] : [],
    finalResults: finalResults ? { awards: {} } : null,
  } as unknown as PublicSnapshot;
}

class FakeParam {
  readonly events: number[] = [];

  setValueAtTime(value: number, time: number): void {
    this.events.push(value, time);
  }

  exponentialRampToValueAtTime(value: number, time: number): void {
    this.events.push(value, time);
  }
}

class FakeOscillator {
  type = "sine";
  readonly frequency = new FakeParam();
  readonly connects: unknown[] = [];
  readonly starts: number[] = [];
  readonly stops: number[] = [];

  connect(node: unknown): void {
    this.connects.push(node);
  }

  start(time: number): void {
    this.starts.push(time);
  }

  stop(time: number): void {
    this.stops.push(time);
  }
}

class FakeGain {
  readonly gain = new FakeParam();
  readonly connects: unknown[] = [];

  connect(node: unknown): void {
    this.connects.push(node);
  }
}

class FakeAudioContext {
  state = "suspended";
  currentTime = 2;
  destination = { kind: "destination" };
  resumeCalls = 0;
  closeCalls = 0;
  readonly oscillators: FakeOscillator[] = [];
  readonly gains: FakeGain[] = [];

  resume(): Promise<void> {
    this.resumeCalls += 1;
    this.state = "running";
    return Promise.resolve();
  }

  createOscillator(): FakeOscillator {
    const oscillator = new FakeOscillator();
    this.oscillators.push(oscillator);
    return oscillator;
  }

  createGain(): FakeGain {
    const gain = new FakeGain();
    this.gains.push(gain);
    return gain;
  }

  close(): Promise<void> {
    this.closeCalls += 1;
    return Promise.resolve();
  }
}

describe("TV sound cues", () => {
  it("uses short, quiet, non-musical synthesized cues only", () => {
    const cues: TvSoundCue[] = [
      "ready",
      "news",
      "up",
      "down",
      "open",
      "halt",
      "close",
      "award",
    ];
    for (const cue of cues) {
      const tones = tonesForCue(cue);
      expect(tones.length).toBeGreaterThan(0);
      for (const tone of tones) {
        expect(tone.frequency).toBeGreaterThan(0);
        expect(tone.gain).toBeGreaterThan(0);
        expect(tone.gain).toBeLessThanOrEqual(0.03);
        expect(tone.duration).toBeGreaterThan(0);
        expect(tone.duration).toBeLessThanOrEqual(0.3);
        expect(tone.start).toBeGreaterThanOrEqual(0);
      }
      const end = Math.max(...tones.map((tone) => tone.start + tone.duration));
      expect(end).toBeLessThanOrEqual(0.6);
    }
    expect(tonesForCue("up")).not.toEqual(tonesForCue("down"));
  });

  it("chooses cues from market state and new result news", () => {
    const initial = soundSignature(
      snapshot({
        latestNews: news("n1", [
          { companyId: "a", beforeQuote: 100, quote: 120 },
        ]),
      }),
    );
    expect(soundCueForChange(null, initial)).toBeNull();
    expect(soundCueForChange(initial, initial)).toBeNull();

    expect(
      soundCueForChange(
        initial,
        soundSignature(snapshot({ state: "halted", latestNews: news("n1") })),
      ),
    ).toBe("halt");
    expect(
      soundCueForChange(
        initial,
        soundSignature(snapshot({ state: "closed", latestNews: news("n1") })),
      ),
    ).toBe("close");
    expect(
      soundCueForChange(
        initial,
        soundSignature(
          snapshot({
            latestNews: news("n2", [
              { companyId: "a", beforeQuote: 100, quote: 120 },
            ]),
          }),
        ),
      ),
    ).toBe("up");
    expect(
      soundCueForChange(
        initial,
        soundSignature(
          snapshot({
            latestNews: news("n3", [
              { companyId: "a", beforeQuote: 100, quote: 80 },
            ]),
          }),
        ),
      ),
    ).toBe("down");
    expect(
      soundCueForChange(
        initial,
        soundSignature(snapshot({ latestNews: news("n4") })),
      ),
    ).toBe("news");
    expect(
      soundCueForChange(
        initial,
        soundSignature(
          snapshot({ latestNews: news("n1"), finalResults: true }),
        ),
      ),
    ).toBe("award");
    expect(
      soundCueForChange(
        soundSignature(snapshot({ state: "closed", latestNews: news("n1") })),
        soundSignature(snapshot({ state: "archived", latestNews: news("n1") })),
      ),
    ).toBeNull();
    expect(
      soundCueForChange(
        soundSignature(snapshot({ state: "open", latestNews: news("n1") })),
        soundSignature(snapshot({ state: "archived", latestNews: news("n1") })),
      ),
    ).toBe("close");
  });

  it("stays silent until a user gesture unlocks the audio context", async () => {
    const contexts: FakeAudioContext[] = [];
    const player = createTvSoundPlayer(() => {
      const context = new FakeAudioContext();
      contexts.push(context);
      return context as unknown as AudioContext;
    });

    expect(player.play("news")).toBe(0);
    expect(contexts).toHaveLength(0);

    await player.unlock();
    expect(contexts).toHaveLength(1);
    const context = contexts[0]!;
    expect(context.resumeCalls).toBe(1);

    expect(player.play("up")).toBe(2);
    expect(context.oscillators).toHaveLength(2);
    expect(context.gains).toHaveLength(2);
    expect(
      context.oscillators.map((oscillator) => oscillator.starts.length),
    ).toEqual([1, 1]);

    player.dispose();
    expect(context.closeCalls).toBe(1);
    expect(player.play("news")).toBe(0);
    await player.unlock();
    expect(contexts).toHaveLength(1);
  });

  it("degrades gracefully when Web Audio is unavailable", async () => {
    const player = createTvSoundPlayer(() => null);
    await expect(player.unlock()).resolves.toBeUndefined();
    expect(player.play("news")).toBe(0);
    expect(() => player.dispose()).not.toThrow();
  });
});
