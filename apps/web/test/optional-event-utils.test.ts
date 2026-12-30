import { describe, expect, it } from "vitest";
import {
  formatCountdown,
  optionalEventStateLabel,
  optionalEventTypeLabel,
  remainingSeconds,
} from "../src/optional-event-utils.js";

describe("optional event display helpers", () => {
  it("formats the fixed press conference countdown and clamps expired timers", () => {
    const started = Date.parse("2026-12-31T18:00:00.000Z");
    const endsAt = new Date(started + 30_000).toISOString();
    expect(remainingSeconds(endsAt, started)).toBe(30);
    expect(remainingSeconds(endsAt, started + 10_500)).toBe(20);
    expect(remainingSeconds(endsAt, started + 45_000)).toBe(0);
    expect(remainingSeconds(null, started)).toBe(0);
    expect(formatCountdown(30)).toBe("00:30");
    expect(formatCountdown(5)).toBe("00:05");
    expect(formatCountdown(-3)).toBe("00:00");
  });

  it("uses Swedish labels for each optional event template and state", () => {
    expect(optionalEventTypeLabel("insider")).toBe("Insiderinformation");
    expect(optionalEventTypeLabel("press_conference")).toBe("Presskonferens");
    expect(optionalEventTypeLabel("duel")).toBe("Duell");
    expect(optionalEventTypeLabel("alliance")).toBe("Allians");
    expect(optionalEventStateLabel("active", "press_conference")).toBe("Pågår");
    expect(optionalEventStateLabel("settled", "duel")).toBe("Avslutat");
    expect(optionalEventStateLabel("cancelled", "insider")).toBe("Avbrutet");
    expect(optionalEventStateLabel("skipped", "alliance")).toBe("Överhoppad");
  });
});
