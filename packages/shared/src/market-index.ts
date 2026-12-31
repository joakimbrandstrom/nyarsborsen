export const MARKET_INDEX_NAME = "NYÅRS10";
export const MARKET_INDEX_BASE_VALUE = 100;

export interface MarketIndexPoint {
  revision: number;
  /** Equal-weight index level rounded half-up to two decimals. */
  value: number;
  /** Signed percentage change from the base value of 100. */
  changePercent: number;
  /** Authoritative commit timestamp for the opening or quote event. */
  createdAt: string;
}

export interface MarketIndex {
  name: typeof MARKET_INDEX_NAME;
  baseValue: typeof MARKET_INDEX_BASE_VALUE;
  value: number;
  changePercent: number;
  /** Company IDs frozen from the locked roster at market opening. */
  memberCompanyIds: string[];
  /** Opening point followed by one point per committed quote event. */
  points: MarketIndexPoint[];
}

export interface MarketIndexComponentQuote {
  initialQuote: number;
  quote: number;
}

export interface MarketIndexScore {
  value: number;
  changePercent: number;
}

function gcd(left: bigint, right: bigint): bigint {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return a;
}

function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError("Denominator must be positive");
  if (numerator < 0n) {
    return -roundHalfUp(-numerator, denominator);
  }
  return (2n * numerator + denominator) / (2n * denominator);
}

/**
 * Equal-weight arithmetic mean of each company's quote ratio
 * (current official quote / its own initial quote), multiplied by 100.
 * Uses exact integer arithmetic and rounds half-up to two decimals.
 */
export function calculateMarketIndexScore(
  components: readonly MarketIndexComponentQuote[],
): MarketIndexScore | null {
  if (components.length === 0) return null;
  let numerator = 0n;
  let denominator = 1n;
  for (const { initialQuote, quote } of components) {
    if (
      !Number.isSafeInteger(initialQuote) ||
      initialQuote <= 0 ||
      !Number.isSafeInteger(quote) ||
      quote <= 0
    ) {
      return null;
    }
    const initial = BigInt(initialQuote);
    const current = BigInt(quote);
    numerator = numerator * initial + current * denominator;
    denominator *= initial;
    const divisor = gcd(numerator, denominator);
    numerator /= divisor;
    denominator /= divisor;
  }
  const valueHundredths = roundHalfUp(
    numerator * 10_000n,
    denominator * BigInt(components.length),
  );
  return {
    value: Number(valueHundredths) / 100,
    changePercent: Number(valueHundredths - 10_000n) / 100,
  };
}
