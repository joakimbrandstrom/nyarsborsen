export const MARKET_IMPACT_KEYS = [
  "first",
  "second",
  "last",
  "personal_record",
  "duel",
  "mission_approved",
  "mission_exposed",
] as const;

export type MarketImpact = (typeof MARKET_IMPACT_KEYS)[number];

export interface MarketRules {
  initialQuote: number;
  initialCash: number;
  floor: number;
  minImpactBps: number;
  maxImpactBps: number;
  lastPlacePenalty: boolean;
  impacts: Record<MarketImpact, number>;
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
  impacts: Object.freeze({
    first: 2_000,
    second: 1_000,
    last: -1_000,
    personal_record: 1_000,
    duel: 500,
    mission_approved: 1_500,
    mission_exposed: -500,
  }),
}) satisfies MarketRules;

const ruleFields = [
  "initialQuote",
  "initialCash",
  "floor",
  "minImpactBps",
  "maxImpactBps",
  "lastPlacePenalty",
  "impacts",
] as const satisfies readonly (keyof MarketRules)[];

function requireFields(
  input: unknown,
  fields: readonly string[],
  label: string,
) {
  if (
    input === null ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).length !== fields.length ||
    !fields.every((field) => Object.hasOwn(input, field))
  ) {
    throw new RangeError(`Invalid ${label} fields`);
  }
  return input as Record<string, unknown>;
}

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

export function validateMarketRules(input: unknown): MarketRules {
  const values = requireFields(input, ruleFields, "market rule");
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

  const impactValues = requireFields(
    values.impacts,
    MARKET_IMPACT_KEYS,
    "market impact",
  );
  const impacts = Object.fromEntries(
    MARKET_IMPACT_KEYS.map((key) => [
      key,
      requireInteger(
        impactValues[key],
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
    impacts,
  };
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
