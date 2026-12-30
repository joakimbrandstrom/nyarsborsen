export const INVALID_DIVIDEND_AMOUNT_MESSAGE =
  "Ange en giltig utdelning per aktie i virtuella SEK med högst två decimaler.";

/**
 * Parses a Swedish or plain decimal amount into exact integer minor units
 * without floating-point arithmetic. Returns null for invalid values.
 */
export function parseDividendAmount(value: string): number | null {
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const whole = BigInt(match[1] ?? "0");
  const fraction = BigInt((match[2] ?? "").padEnd(2, "0"));
  const minorUnits = whole * 100n + fraction;
  if (minorUnits < 1n || minorUnits > BigInt(Number.MAX_SAFE_INTEGER)) {
    return null;
  }
  return Number(minorUnits);
}
