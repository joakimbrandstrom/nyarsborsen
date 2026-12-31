import { describe, expect, it } from "vitest";
import {
  ACTIVITY_DIFFICULTY_SCALES,
  calculateQuote,
  calculateQuoteForDifficulty,
  DEFAULT_MARKET_RULES,
  isActivityDifficulty,
  MAX_QUOTE,
  scaledImpactBps,
  validateMarketRules,
} from "../src/market-rules.js";

describe("market rules", () => {
  it("uses the documented starting cash, quote, floor and impact values", () => {
    expect(validateMarketRules(DEFAULT_MARKET_RULES)).toEqual({
      initialQuote: 10_000,
      initialCash: 1_000_000,
      floor: 100,
      minImpactBps: -5_000,
      maxImpactBps: 5_000,
      lastPlacePenalty: false,
      dividendsEnabled: false,
      maxMissionsPerPlayer: 5,
      impacts: {
        first: 2_000,
        second: 1_000,
        third: 800,
        fourth: 600,
        fifth: 500,
        sixth: 400,
        seventh: 300,
        eighth: 200,
        ninth: 100,
        tenth: 0,
        last: -1_000,
        personal_record: 1_000,
        duel: 500,
        mission_approved: 100,
        mission_exposed: -500,
      },
      optionalEvents: {
        insider: false,
        press_conference: false,
        duel: false,
        alliance: false,
        general_meeting: false,
      },
    });
  });

  it("caps private missions per player by default and validates the host limit", () => {
    expect(DEFAULT_MARKET_RULES.maxMissionsPerPlayer).toBe(5);
    expect(
      validateMarketRules({ ...DEFAULT_MARKET_RULES, maxMissionsPerPlayer: 2 })
        .maxMissionsPerPlayer,
    ).toBe(2);
    expect(() =>
      validateMarketRules({ ...DEFAULT_MARKET_RULES, maxMissionsPerPlayer: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      validateMarketRules({
        ...DEFAULT_MARKET_RULES,
        maxMissionsPerPlayer: 51,
      }),
    ).toThrow(RangeError);
  });

  it("keeps legacy party rule JSON compatible with optional events disabled", () => {
    const {
      initialQuote,
      initialCash,
      floor,
      minImpactBps,
      maxImpactBps,
      lastPlacePenalty,
      impacts,
    } = DEFAULT_MARKET_RULES;
    const legacyRules = {
      initialQuote,
      initialCash,
      floor,
      minImpactBps,
      maxImpactBps,
      lastPlacePenalty,
      impacts,
    };
    expect(validateMarketRules(legacyRules)).toMatchObject({
      ...legacyRules,
      dividendsEnabled: false,
      optionalEvents: {
        insider: false,
        press_conference: false,
        duel: false,
        alliance: false,
        general_meeting: false,
      },
    });
    expect(
      validateMarketRules({
        ...legacyRules,
        optionalEvents: {
          insider: true,
          press_conference: true,
          duel: true,
          alliance: true,
        },
      }).optionalEvents,
    ).toEqual({
      insider: true,
      press_conference: true,
      duel: true,
      alliance: true,
      general_meeting: false,
    });
  });

  it("accepts the opt-in general meeting setting while rejecting malformed variants", () => {
    const rules = validateMarketRules({
      ...DEFAULT_MARKET_RULES,
      optionalEvents: {
        insider: false,
        press_conference: false,
        duel: false,
        alliance: false,
        general_meeting: true,
      },
    });
    expect(rules.optionalEvents.general_meeting).toBe(true);

    for (const optionalEvents of [
      {
        insider: false,
        press_conference: false,
        duel: false,
        alliance: false,
        general_meeting: "yes",
      },
      {
        insider: false,
        press_conference: false,
        duel: false,
        alliance: false,
        general_meeting: false,
        extra: true,
      },
      {
        insider: false,
        press_conference: false,
        duel: false,
        general_meeting: false,
      },
      {
        insider: false,
        press_conference: false,
        duel: false,
        alliance: false,
        general_meeting: false,
        unknown: false,
      },
    ]) {
      expect(() =>
        validateMarketRules({ ...DEFAULT_MARKET_RULES, optionalEvents }),
      ).toThrow(RangeError);
    }
  });

  it("accepts independent custom rule templates", () => {
    const rules = validateMarketRules({
      ...DEFAULT_MARKET_RULES,
      floor: 70,
      minImpactBps: -10_000,
      lastPlacePenalty: true,
      impacts: { ...DEFAULT_MARKET_RULES.impacts, last: -2_000, third: 1_234 },
    });

    expect(rules.floor).toBe(70);
    expect(rules.lastPlacePenalty).toBe(true);
    expect(rules.impacts.last).toBe(-2_000);
    expect(rules.impacts.third).toBe(1_234);
    rules.impacts.last = 0;
    expect(DEFAULT_MARKET_RULES.impacts.last).toBe(-1_000);
  });

  it("fills neutral rank defaults for legacy impact objects without changing their values", () => {
    const legacyImpacts = {
      first: 2_500,
      second: 1_100,
      last: -2_000,
      personal_record: 900,
      duel: 400,
      mission_approved: 1_300,
      mission_exposed: -600,
    };
    const rules = validateMarketRules({
      ...DEFAULT_MARKET_RULES,
      impacts: legacyImpacts,
    });
    expect(rules.impacts).toEqual({
      ...legacyImpacts,
      third: 0,
      fourth: 0,
      fifth: 0,
      sixth: 0,
      seventh: 0,
      eighth: 0,
      ninth: 0,
      tenth: 0,
    });
  });

  it.each(
    [
      null,
      [],
      {},
      { ...DEFAULT_MARKET_RULES, extra: true },
      { ...DEFAULT_MARKET_RULES, floor: 0 },
      { ...DEFAULT_MARKET_RULES, floor: 10_001 },
      { ...DEFAULT_MARKET_RULES, initialQuote: MAX_QUOTE + 1 },
      { ...DEFAULT_MARKET_RULES, initialCash: Number.MAX_SAFE_INTEGER },
      { ...DEFAULT_MARKET_RULES, initialCash: -1 },
      { ...DEFAULT_MARKET_RULES, initialCash: "1000000" },
      { ...DEFAULT_MARKET_RULES, minImpactBps: -10_001 },
      { ...DEFAULT_MARKET_RULES, minImpactBps: 1 },
      { ...DEFAULT_MARKET_RULES, maxImpactBps: -1 },
      { ...DEFAULT_MARKET_RULES, maxImpactBps: 10_001 },
      { ...DEFAULT_MARKET_RULES, lastPlacePenalty: 1 },
      { ...DEFAULT_MARKET_RULES, dividendsEnabled: 1 },
      { ...DEFAULT_MARKET_RULES, impacts: { first: 2_000 } },
      {
        ...DEFAULT_MARKET_RULES,
        impacts: { ...DEFAULT_MARKET_RULES.impacts, last: -5_001 },
      },
      {
        ...DEFAULT_MARKET_RULES,
        impacts: { ...DEFAULT_MARKET_RULES.impacts, duel: 0.1 },
      },
      { ...DEFAULT_MARKET_RULES, optionalEvents: true },
      {
        ...DEFAULT_MARKET_RULES,
        optionalEvents: { insider: true, press_conference: true, duel: true },
      },
      {
        ...DEFAULT_MARKET_RULES,
        optionalEvents: {
          insider: true,
          press_conference: true,
          duel: true,
          alliance: "yes",
        },
      },
    ].map((input) => ({ input })),
  )("rejects malformed or out-of-range rules $input", ({ input }) => {
    expect(() => validateMarketRules(input)).toThrow(RangeError);
  });
});

describe("quote calculation", () => {
  it("applies positive and negative impacts sequentially to the current quote", () => {
    const rules = DEFAULT_MARKET_RULES;
    const first = calculateQuote(
      rules.initialQuote,
      rules.impacts.first,
      rules,
    );
    const second = calculateQuote(first, rules.impacts.last, rules);

    expect(first).toBe(12_000);
    expect(second).toBe(10_800);
    expect(calculateQuote(second, 0, rules)).toBe(second);
  });

  it("rounds exact half minor units up for gains and losses", () => {
    const rules = validateMarketRules({
      ...DEFAULT_MARKET_RULES,
      maxImpactBps: 10_000,
    });

    expect(calculateQuote(101, 4_999, rules)).toBe(151);
    expect(calculateQuote(101, 5_000, rules)).toBe(152);
    expect(calculateQuote(101, 5_001, rules)).toBe(152);
    expect(calculateQuote(201, -5_000, rules)).toBe(101);
  });

  it("enforces the configured floor even when the quote would fall to zero", () => {
    const rules = validateMarketRules({
      ...DEFAULT_MARKET_RULES,
      floor: 300,
      minImpactBps: -10_000,
    });

    expect(calculateQuote(500, -5_000, rules)).toBe(300);
    expect(calculateQuote(500, -10_000, rules)).toBe(300);
  });

  it.each([
    [0, 0],
    [100.5, 0],
    [Number.NaN, 0],
    [MAX_QUOTE + 1, 0],
    [100, 5_001],
    [100, -5_001],
    [100, 1.1],
    [MAX_QUOTE, 1],
  ])("rejects invalid quote %s or impact %s", (quote, impact) => {
    expect(() => calculateQuote(quote, impact, DEFAULT_MARKET_RULES)).toThrow(
      RangeError,
    );
  });
});

describe("activity difficulty", () => {
  it("scales preset effects by easy 0.25x, normal 0.5x and hard 1x", () => {
    expect(ACTIVITY_DIFFICULTY_SCALES).toEqual({
      easy: { numerator: 1, denominator: 4 },
      normal: { numerator: 1, denominator: 2 },
      hard: { numerator: 1, denominator: 1 },
    });
    expect(isActivityDifficulty("easy")).toBe(true);
    expect(isActivityDifficulty("extreme")).toBe(false);
    expect(scaledImpactBps(2_000, "easy")).toBe(500);
    expect(scaledImpactBps(2_000, "normal")).toBe(1_000);
    expect(scaledImpactBps(2_000, "hard")).toBe(2_000);
    expect(
      calculateQuoteForDifficulty(10_000, 2_000, "easy", DEFAULT_MARKET_RULES),
    ).toBe(10_500);
    expect(
      calculateQuoteForDifficulty(
        10_000,
        2_000,
        "normal",
        DEFAULT_MARKET_RULES,
      ),
    ).toBe(11_000);
    expect(
      calculateQuoteForDifficulty(10_000, 2_000, "hard", DEFAULT_MARKET_RULES),
    ).toBe(12_000);
  });

  it("rounds scaled impacts to whole basis points half away from zero", () => {
    expect(scaledImpactBps(2_001, "normal")).toBe(1_001);
    expect(scaledImpactBps(-2_001, "normal")).toBe(-1_001);
    expect(scaledImpactBps(2_002, "easy")).toBe(501);
    expect(scaledImpactBps(-2_002, "easy")).toBe(-501);
    expect(scaledImpactBps(2_001, "easy")).toBe(500);
    expect(scaledImpactBps(-2_001, "easy")).toBe(-500);
    expect(scaledImpactBps(2_003, "easy")).toBe(501);
    expect(scaledImpactBps(-2_003, "easy")).toBe(-501);
    expect(Number.isSafeInteger(scaledImpactBps(2_001, "normal"))).toBe(true);
    expect(Number.isSafeInteger(scaledImpactBps(-2_001, "normal"))).toBe(true);
    expect(scaledImpactBps(2_001, "hard")).toBe(2_001);
    expect(scaledImpactBps(-2_001, "hard")).toBe(-2_001);
  });

  it("uses the rounded integer impact for quote and negative half-up rounding", () => {
    const rules = validateMarketRules({
      ...DEFAULT_MARKET_RULES,
      initialQuote: 100,
      floor: 1,
      lastPlacePenalty: true,
      impacts: {
        ...DEFAULT_MARKET_RULES.impacts,
        first: 2_001,
        last: -2_001,
      },
    });
    expect(calculateQuoteForDifficulty(100, -1_000, "easy", rules)).toBe(98);
    expect(calculateQuoteForDifficulty(20_000, 2_001, "easy", rules)).toBe(
      21_000,
    );
    expect(calculateQuoteForDifficulty(20_000, 2_001, "normal", rules)).toBe(
      22_002,
    );
    expect(calculateQuoteForDifficulty(20_000, -2_001, "normal", rules)).toBe(
      17_998,
    );
  });
});
