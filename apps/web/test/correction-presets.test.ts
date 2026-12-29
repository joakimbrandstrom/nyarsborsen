import { describe, expect, it } from "vitest";
import {
  CORRECTION_PRESET_PERCENTS,
  correctionPresetOptions,
  formatCorrectionPercent,
} from "../src/correction-presets.js";
import { DEFAULT_MARKET_RULES } from "@nyarsborsen/shared";

describe("correction presets", () => {
  it("offers the six Swedish-locale preset percentages in order", () => {
    expect(CORRECTION_PRESET_PERCENTS).toEqual([-10, -5, 5, 10, 15, 20]);
    const presets = correctionPresetOptions(
      DEFAULT_MARKET_RULES.minImpactBps,
      DEFAULT_MARKET_RULES.maxImpactBps,
    );
    expect(presets.map(({ label }) => label)).toEqual([
      "−10 %",
      "−5 %",
      "+5 %",
      "+10 %",
      "+15 %",
      "+20 %",
    ]);
  });

  it("formats percent labels with a sign and Swedish spacing", () => {
    expect(formatCorrectionPercent(-10)).toBe("−10 %");
    expect(formatCorrectionPercent(15)).toBe("+15 %");
    expect(formatCorrectionPercent(0)).toBe("0 %");
    expect(formatCorrectionPercent(2.5)).toBe("+2,5 %");
  });

  it("enables every preset within the default bounds", () => {
    const presets = correctionPresetOptions(
      DEFAULT_MARKET_RULES.minImpactBps,
      DEFAULT_MARKET_RULES.maxImpactBps,
    );
    expect(presets.every(({ disabled }) => !disabled)).toBe(true);
  });

  it("disables presets outside narrowed host bounds but keeps bounds-inclusive ones", () => {
    // Bounds narrowed to -5 %..+10 % (-500..1000 bps).
    const presets = correctionPresetOptions(-500, 1_000);
    const byPercent = Object.fromEntries(
      presets.map(({ percent, disabled }) => [percent, disabled]),
    );
    expect(byPercent).toEqual({
      "-10": true,
      "-5": false,
      "5": false,
      "10": false,
      "15": true,
      "20": true,
    });
  });

  it("disables all presets when the bounds admit none", () => {
    const presets = correctionPresetOptions(-100, 100);
    expect(presets.every(({ disabled }) => disabled)).toBe(true);
  });
});
