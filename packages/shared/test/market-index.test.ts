import { describe, expect, it } from "vitest";
import {
  calculateMarketIndexScore,
  MARKET_INDEX_BASE_VALUE,
  MARKET_INDEX_NAME,
} from "../src/market-index.js";

describe("NYÅRS10 equal-weight index calculation", () => {
  it("starts at 100 for flat prices and supports fewer than ten companies", () => {
    expect(MARKET_INDEX_NAME).toBe("NYÅRS10");
    expect(MARKET_INDEX_BASE_VALUE).toBe(100);
    expect(
      calculateMarketIndexScore([{ initialQuote: 10_000, quote: 10_000 }]),
    ).toEqual({ value: 100, changePercent: 0 });
    expect(
      calculateMarketIndexScore([
        { initialQuote: 10_000, quote: 10_000 },
        { initialQuote: 25_000, quote: 25_000 },
      ]),
    ).toEqual({ value: 100, changePercent: 0 });
  });

  it("reflects rising, falling and mixed prices with different starting quotes", () => {
    expect(
      calculateMarketIndexScore([
        { initialQuote: 10_000, quote: 12_000 },
        { initialQuote: 5_000, quote: 6_000 },
      ]),
    ).toEqual({ value: 120, changePercent: 20 });
    expect(
      calculateMarketIndexScore([
        { initialQuote: 10_000, quote: 8_000 },
        { initialQuote: 20_000, quote: 12_000 },
      ]),
    ).toEqual({ value: 70, changePercent: -30 });
    expect(
      calculateMarketIndexScore([
        { initialQuote: 10_000, quote: 12_000 },
        { initialQuote: 20_000, quote: 18_000 },
        { initialQuote: 50_000, quote: 50_000 },
      ]),
    ).toEqual({ value: 103.33, changePercent: 3.33 });
  });

  it("rounds the displayed index and signed change half-up to two decimals", () => {
    expect(
      calculateMarketIndexScore([
        { initialQuote: 10_000, quote: 10_001 },
        { initialQuote: 10_000, quote: 10_000 },
      ]),
    ).toEqual({ value: 100.01, changePercent: 0.01 });
    expect(
      calculateMarketIndexScore([{ initialQuote: 100_000, quote: 100_004 }]),
    ).toEqual({ value: 100, changePercent: 0 });
    expect(
      calculateMarketIndexScore([
        { initialQuote: 10_000, quote: 9_900 },
        { initialQuote: 10_000, quote: 9_901 },
      ]),
    ).toEqual({ value: 99.01, changePercent: -0.99 });
  });

  it("returns null for empty or invalid inputs", () => {
    expect(calculateMarketIndexScore([])).toBeNull();
    expect(
      calculateMarketIndexScore([{ initialQuote: 0, quote: 10_000 }]),
    ).toBeNull();
    expect(
      calculateMarketIndexScore([{ initialQuote: 10_000, quote: -1 }]),
    ).toBeNull();
  });
});
