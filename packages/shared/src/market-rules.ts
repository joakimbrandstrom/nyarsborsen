import {
  DEFAULT_OPTIONAL_EVENT_SETTINGS,
  OPTIONAL_EVENT_SETTING_KEYS,
  type OptionalEventSettings,
} from "./optional-events.js";

export const ACTIVITY_RANK_IMPACT_KEYS = [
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
] as const;

export type ActivityRankImpact = (typeof ACTIVITY_RANK_IMPACT_KEYS)[number];

const legacyMarketImpactKeys = [
  "first",
  "second",
  "last",
  "personal_record",
  "duel",
  "mission_approved",
  "mission_exposed",
] as const;

export const MARKET_IMPACT_KEYS = [
  ...ACTIVITY_RANK_IMPACT_KEYS,
  "last",
  "personal_record",
  "duel",
  "mission_approved",
  "mission_exposed",
] as const;

export type MarketImpact = (typeof MARKET_IMPACT_KEYS)[number];

export const ACTIVITY_DIFFICULTIES = ["easy", "normal", "hard"] as const;
export type ActivityDifficulty = (typeof ACTIVITY_DIFFICULTIES)[number];

export interface ImpactScale {
  numerator: number;
  denominator: number;
}

export const ACTIVITY_DIFFICULTY_SCALES = Object.freeze({
  easy: Object.freeze({ numerator: 1, denominator: 4 }),
  normal: Object.freeze({ numerator: 1, denominator: 2 }),
  hard: Object.freeze({ numerator: 1, denominator: 1 }),
}) satisfies Record<ActivityDifficulty, ImpactScale>;

/** Missing difficulty keeps the legacy 1x behavior. */
export const DEFAULT_ACTIVITY_DIFFICULTY: ActivityDifficulty = "hard";

export interface MarketRules {
  initialQuote: number;
  initialCash: number;
  floor: number;
  minImpactBps: number;
  maxImpactBps: number;
  lastPlacePenalty: boolean;
  /** Optional virtual dividend events stay off unless the host enables them. */
  dividendsEnabled: boolean;
  /** Maximum number of private missions each participant can receive per game. */
  maxMissionsPerPlayer: number;
  impacts: Record<MarketImpact, number>;
  optionalEvents: OptionalEventSettings;
}

export const MAX_QUOTE = 1_000_000_000;
const MAX_STARTING_CASH = 1_000_000_000;
const BASIS_POINTS = 10_000;

export const DEFAULT_MARKET_RULES = Object.freeze({
  initialQuote: 10_000,
  initialCash: 1_000_000,
  floor: 100,
  minImpactBps: -5_000,
  maxImpactBps: 5_000,
  lastPlacePenalty: false,
  dividendsEnabled: false,
  maxMissionsPerPlayer: 5,
  impacts: Object.freeze({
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
  }),
  optionalEvents: DEFAULT_OPTIONAL_EVENT_SETTINGS,
}) satisfies MarketRules;

/**
 * Defaults used by parties and content stored before explicit 1st-10th rank
 * rules existed. Missing ranks stay neutral instead of changing locked rules.
 */
export const LEGACY_DEFAULT_MARKET_RULES = Object.freeze({
  ...DEFAULT_MARKET_RULES,
  impacts: Object.freeze({
    ...DEFAULT_MARKET_RULES.impacts,
    third: 0,
    fourth: 0,
    fifth: 0,
    sixth: 0,
    seventh: 0,
    eighth: 0,
    ninth: 0,
    tenth: 0,
  }),
}) satisfies MarketRules;

const ruleFields = [
  "initialQuote",
  "initialCash",
  "floor",
  "minImpactBps",
  "maxImpactBps",
  "lastPlacePenalty",
  "dividendsEnabled",
  "maxMissionsPerPlayer",
  "impacts",
] as const satisfies readonly (keyof MarketRules)[];

const optionalRuleField = "optionalEvents";

function requireInteger(
  value: unknown,
  min: number,
  max: number,
  label: string,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    !(value >= min && value <= max)
  ) {
    throw new RangeError(
      `${label} must be an integer between ${min} and ${max}`,
    );
  }
  return value;
}

function requireRuleFields(input: unknown): Record<string, unknown> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new RangeError("Invalid market rule fields");
  }
  const values = input as Record<string, unknown>;
  const keys = Object.keys(values);
  const allowed = new Set<string>([...ruleFields, optionalRuleField]);
  if (
    keys.some((key) => !allowed.has(key)) ||
    !ruleFields.every((field) => Object.hasOwn(values, field))
  ) {
    throw new RangeError("Invalid market rule fields");
  }
  return values;
}

const legacyOptionalEventSettingKeys = [
  "insider",
  "press_conference",
  "duel",
  "alliance",
] as const;

function validateOptionalEventSettings(value: unknown): OptionalEventSettings {
  if (value === undefined) {
    return { ...DEFAULT_OPTIONAL_EVENT_SETTINGS };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new RangeError("Optional event settings must be an object");
  }
  const values = value as Record<string, unknown>;
  const keys = Object.keys(values);
  const allowed = new Set<string>(OPTIONAL_EVENT_SETTING_KEYS);
  if (keys.some((key) => !allowed.has(key))) {
    throw new RangeError("Invalid optional event settings");
  }
  const legacy = legacyOptionalEventSettingKeys.every((key) =>
    Object.hasOwn(values, key),
  );
  const current = OPTIONAL_EVENT_SETTING_KEYS.every((key) =>
    Object.hasOwn(values, key),
  );
  let requiredKeys: readonly string[] | undefined;
  if (keys.length === OPTIONAL_EVENT_SETTING_KEYS.length && current) {
    requiredKeys = OPTIONAL_EVENT_SETTING_KEYS;
  } else if (keys.length === legacyOptionalEventSettingKeys.length && legacy) {
    requiredKeys = legacyOptionalEventSettingKeys;
  }
  if (!requiredKeys?.every((key) => typeof values[key] === "boolean")) {
    throw new RangeError("Invalid optional event settings");
  }
  return {
    insider: values.insider as boolean,
    press_conference: values.press_conference as boolean,
    duel: values.duel as boolean,
    alliance: values.alliance as boolean,
    general_meeting:
      typeof values.general_meeting === "boolean"
        ? values.general_meeting
        : false,
  };
}

export function validateMarketRules(input: unknown): MarketRules {
  const compatibleInput =
    input && typeof input === "object" && !Array.isArray(input)
      ? {
          ...input,
          ...(Object.hasOwn(input, "dividendsEnabled")
            ? {}
            : { dividendsEnabled: false }),
          ...(Object.hasOwn(input, "maxMissionsPerPlayer")
            ? {}
            : {
                maxMissionsPerPlayer: DEFAULT_MARKET_RULES.maxMissionsPerPlayer,
              }),
        }
      : input;
  const values = requireRuleFields(compatibleInput);
  const initialQuote = requireInteger(
    values.initialQuote,
    1,
    MAX_QUOTE,
    "Initial quote",
  );
  const initialCash = requireInteger(
    values.initialCash,
    0,
    MAX_STARTING_CASH,
    "Initial cash",
  );
  const floor = requireInteger(values.floor, 1, initialQuote, "Quote floor");
  const minImpactBps = requireInteger(
    values.minImpactBps,
    -BASIS_POINTS,
    0,
    "Minimum impact",
  );
  const maxImpactBps = requireInteger(
    values.maxImpactBps,
    0,
    BASIS_POINTS,
    "Maximum impact",
  );
  if (typeof values.lastPlacePenalty !== "boolean") {
    throw new RangeError("Last place penalty must be a boolean");
  }
  if (typeof values.dividendsEnabled !== "boolean") {
    throw new RangeError("Dividends setting must be a boolean");
  }
  const maxMissionsPerPlayer = requireInteger(
    values.maxMissionsPerPlayer,
    1,
    50,
    "Max missions per player",
  );

  if (
    values.impacts === null ||
    typeof values.impacts !== "object" ||
    Array.isArray(values.impacts)
  ) {
    throw new RangeError("Invalid market impact fields");
  }
  const impactValues = values.impacts as Record<string, unknown>;
  const impactKeys = Object.keys(impactValues);
  const legacy = legacyMarketImpactKeys.every((key) =>
    Object.hasOwn(impactValues, key),
  );
  const current = MARKET_IMPACT_KEYS.every((key) =>
    Object.hasOwn(impactValues, key),
  );
  if (!(
    (impactKeys.length === legacyMarketImpactKeys.length && legacy) ||
    (impactKeys.length === MARKET_IMPACT_KEYS.length && current)
  )) {
    throw new RangeError("Invalid market impact fields");
  }
  const legacyDefaults = legacy ? LEGACY_DEFAULT_MARKET_RULES.impacts : null;
  const impacts = Object.fromEntries(
    MARKET_IMPACT_KEYS.map((key) => [
      key,
      requireInteger(
        legacy && !Object.hasOwn(impactValues, key)
          ? legacyDefaults?.[key]
          : impactValues[key],
        minImpactBps,
        maxImpactBps,
        `Impact ${key}`,
      ),
    ]),
  ) as Record<MarketImpact, number>;

  return {
    initialQuote,
    initialCash,
    floor,
    minImpactBps,
    maxImpactBps,
    lastPlacePenalty: values.lastPlacePenalty,
    dividendsEnabled: values.dividendsEnabled,
    maxMissionsPerPlayer,
    impacts,
    optionalEvents: validateOptionalEventSettings(values.optionalEvents),
  };
}

export function isActivityDifficulty(
  value: unknown,
): value is ActivityDifficulty {
  return (
    typeof value === "string" &&
    (ACTIVITY_DIFFICULTIES as readonly string[]).includes(value)
  );
}

export function activityDifficultyScale(
  difficulty: ActivityDifficulty,
): ImpactScale {
  if (!isActivityDifficulty(difficulty)) {
    throw new RangeError("Invalid activity difficulty");
  }
  return ACTIVITY_DIFFICULTY_SCALES[difficulty];
}

/**
 * Scales a preset impact to an integer basis point, rounding half away from
 * zero so preview, settlement and audit all use the same exact value.
 */
export function scaledImpactBps(
  impactBps: number,
  difficulty: ActivityDifficulty,
): number {
  if (!Number.isSafeInteger(impactBps)) {
    throw new RangeError("Impact must be a safe integer");
  }
  const scale = activityDifficultyScale(difficulty);
  const scaled = BigInt(impactBps) * BigInt(scale.numerator);
  const denominator = BigInt(scale.denominator);
  const negative = scaled < 0n;
  const magnitude = negative ? -scaled : scaled;
  const rounded = (magnitude * 2n + denominator) / (2n * denominator);
  const result = Number(negative ? -rounded : rounded);
  if (!Number.isSafeInteger(result)) {
    throw new RangeError("Scaled impact exceeds the safe integer range");
  }
  return result;
}

export function calculateQuote(
  quote: number,
  impactBps: number,
  rules: MarketRules,
): number {
  requireInteger(quote, rules.floor, MAX_QUOTE, "Current quote");
  requireInteger(
    impactBps,
    rules.minImpactBps,
    rules.maxImpactBps,
    "Market impact",
  );

  const scale = BigInt(BASIS_POINTS);
  const scaledQuote = BigInt(quote) * BigInt(BASIS_POINTS + impactBps);
  const roundedQuote = (scaledQuote + scale / 2n) / scale;
  if (roundedQuote > BigInt(MAX_QUOTE)) {
    throw new RangeError(`Resulting quote exceeds ${MAX_QUOTE}`);
  }
  return Math.max(rules.floor, Number(roundedQuote));
}

export function calculateQuoteForDifficulty(
  quote: number,
  impactBps: number,
  difficulty: ActivityDifficulty,
  rules: MarketRules,
): number {
  return calculateQuote(quote, scaledImpactBps(impactBps, difficulty), rules);
}
