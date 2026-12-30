import {
  DEFAULT_ACTIVITY_DIFFICULTY,
  DEFAULT_MARKET_RULES,
  validateMarketRules,
} from "@nyarsborsen/shared";
import { describe, expect, it } from "vitest";
import {
  activityRankingExamples,
  availableRankingOutcomes,
  DEFAULT_HOST_ACTIVITY_DIFFICULTY,
  formatActivityPercent,
  formatGamePlacement,
  formatGamePlacements,
} from "../src/activity-results.js";

describe("activity result ranking reference", () => {
  it("preselects normal on the host screen while keeping legacy API omission hard", () => {
    expect(DEFAULT_HOST_ACTIVITY_DIFFICULTY).toBe("normal");
    expect(DEFAULT_ACTIVITY_DIFFICULTY).toBe("hard");
  });

  it("shows each configured percentage with an example price effect", () => {
    expect(availableRankingOutcomes(DEFAULT_MARKET_RULES)).toEqual([
      "first",
      "second",
      "third",
      "fourth",
      "fifth",
      "sixth",
      "seventh",
      "eighth",
      "ninth",
      "tenth",
      "personal_record",
      "duel",
    ]);
    expect(availableRankingOutcomes(DEFAULT_MARKET_RULES, 3)).toEqual([
      "first",
      "second",
      "third",
      "personal_record",
      "duel",
    ]);
    const easy = activityRankingExamples(DEFAULT_MARKET_RULES, "easy", 3);
    expect(easy[0]).toEqual({
      outcome: "first",
      configuredImpactBps: 2_000,
      effectiveImpactBps: 500,
      example: { beforeQuote: 10_000, afterQuote: 10_500 },
    });
    expect(easy.find(({ outcome }) => outcome === "third")).toEqual({
      outcome: "third",
      configuredImpactBps: 800,
      effectiveImpactBps: 200,
      example: { beforeQuote: 10_000, afterQuote: 10_200 },
    });
    const tenth = activityRankingExamples(
      DEFAULT_MARKET_RULES,
      "normal",
      10,
    ).find(({ outcome }) => outcome === "tenth");
    expect(tenth).toEqual({
      outcome: "tenth",
      configuredImpactBps: 0,
      effectiveImpactBps: 0,
      example: { beforeQuote: 10_000, afterQuote: 10_000 },
    });
    expect(formatActivityPercent(2_000)).toBe("+20,00 %");
    expect(formatActivityPercent(-1_000)).toBe("−10,00 %");

    const withPenalty = validateMarketRules({
      ...DEFAULT_MARKET_RULES,
      lastPlacePenalty: true,
    });
    const last = activityRankingExamples(withPenalty, "normal").find(
      ({ outcome }) => outcome === "last",
    );
    expect(last).toEqual({
      outcome: "last",
      configuredImpactBps: -1_000,
      effectiveImpactBps: -500,
      example: { beforeQuote: 10_000, afterQuote: 9_500 },
    });
  });

  it("keeps the configured percentage visible when the example is rounded", () => {
    const rules = validateMarketRules({
      ...DEFAULT_MARKET_RULES,
      initialQuote: 100,
      floor: 1,
      lastPlacePenalty: true,
    });
    const last = activityRankingExamples(rules, "easy").find(
      ({ outcome }) => outcome === "last",
    );
    expect(last).toEqual({
      outcome: "last",
      configuredImpactBps: -1_000,
      effectiveImpactBps: -250,
      example: { beforeQuote: 100, afterQuote: 98 },
    });
  });

  it("shows rounded integer impacts for positive and negative half boundaries", () => {
    const rules = validateMarketRules({
      ...DEFAULT_MARKET_RULES,
      lastPlacePenalty: true,
      impacts: {
        ...DEFAULT_MARKET_RULES.impacts,
        first: 2_001,
        last: -2_001,
      },
    });
    const rows = activityRankingExamples(rules, "normal");
    expect(rows.find(({ outcome }) => outcome === "first")).toEqual({
      outcome: "first",
      configuredImpactBps: 2_001,
      effectiveImpactBps: 1_001,
      example: { beforeQuote: 10_000, afterQuote: 11_001 },
    });
    expect(rows.find(({ outcome }) => outcome === "last")).toEqual({
      outcome: "last",
      configuredImpactBps: -2_001,
      effectiveImpactBps: -1_001,
      example: { beforeQuote: 10_000, afterQuote: 8_999 },
    });
    for (const row of rows) {
      expect(Number.isSafeInteger(row.effectiveImpactBps)).toBe(true);
      expect(formatActivityPercent(row.effectiveImpactBps)).not.toMatch(/\./);
    }
  });
  it("formats recorded placements including penalty and legacy null impacts", () => {
    const placements = [
      {
        companyId: "flinga",
        outcome: "third" as const,
        impactBps: -500,
        lastPlace: true,
        lastPlaceChoice: "penalty" as const,
      },
      {
        companyId: "midnatt",
        outcome: "second" as const,
        impactBps: null,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: "missing",
        outcome: "fourth" as const,
        impactBps: 400,
        lastPlace: false,
        lastPlaceChoice: null,
      },
    ];
    expect(formatGamePlacement(placements[0]!)).toBe(
      "Tredjeplats (sistaplatsavdrag) −5,00 %",
    );
    expect(formatGamePlacement(placements[1]!)).toBe("Andraplats");
    expect(
      formatGamePlacements(placements, [
        { id: "flinga", name: "Flinga AB", ceoName: "Snöflingan" },
        { id: "midnatt", name: "Midnatt AB" },
      ]),
    ).toEqual([
      "Flinga AB (Vd: Snöflingan): Tredjeplats (sistaplatsavdrag) −5,00 %",
      "Midnatt AB (Vd: Midnatt AB): Andraplats",
    ]);
  });
});
