export const CORRECTION_PRESET_PERCENTS = [-10, -5, 5, 10, 15, 20] as const;

const percentFormat = new Intl.NumberFormat("sv-SE", {
  maximumFractionDigits: 2,
});

export type CorrectionPreset = {
  percent: number;
  label: string;
  disabled: boolean;
};

export function formatCorrectionPercent(percent: number): string {
  const sign = percent > 0 ? "+" : percent < 0 ? "−" : "";
  return `${sign}${percentFormat.format(Math.abs(percent))} %`;
}

export function correctionPresetOptions(
  minImpactBps: number,
  maxImpactBps: number,
): CorrectionPreset[] {
  return CORRECTION_PRESET_PERCENTS.map((percent) => {
    const impactBps = Math.round(percent * 100);
    return {
      percent,
      label: formatCorrectionPercent(percent),
      disabled: impactBps < minImpactBps || impactBps > maxImpactBps,
    };
  });
}
