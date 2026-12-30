import { describe, expect, it } from "vitest";
import { parseDividendAmount } from "../src/dividend-input.js";

describe("dividend amount parsing", () => {
  it("parses decimal SEK exactly into minor units", () => {
    expect(parseDividendAmount("0.1")).toBe(10);
    expect(parseDividendAmount("10")).toBe(1_000);
    expect(parseDividendAmount("12.34")).toBe(1_234);
    expect(parseDividendAmount("12,5")).toBe(1_250);
    expect(parseDividendAmount(" 2,05 ")).toBe(205);
    expect(parseDividendAmount("19.99")).toBe(1_999);
  });

  it("rejects invalid, zero, excessive precision and oversized amounts", () => {
    expect(parseDividendAmount("")).toBeNull();
    expect(parseDividendAmount("0")).toBeNull();
    expect(parseDividendAmount("-1")).toBeNull();
    expect(parseDividendAmount("1.234")).toBeNull();
    expect(parseDividendAmount("1e2")).toBeNull();
    expect(parseDividendAmount("abc")).toBeNull();
    expect(parseDividendAmount("90071992547409.92")).toBeNull();
    expect(parseDividendAmount("90071992547409.91")).toBe(
      Number.MAX_SAFE_INTEGER,
    );
  });
});
