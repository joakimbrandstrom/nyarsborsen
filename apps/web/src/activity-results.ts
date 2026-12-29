import {
  ACTIVITY_DIFFICULTIES,
  calculateQuoteForDifficulty,
  scaledImpactBps,
  type ActivityDifficulty,
  type MarketRules,
} from "@nyarsborsen/shared";

export type RankingOutcome =
  "first" | "second" | "last" | "personal_record" | "duel";

export const rankingOutcomes: readonly RankingOutcome[] = [
  "first",
  "second",
  "last",
  "personal_record",
  "duel",
];

export const activityDifficultyOptions: readonly ActivityDifficulty[] =
  ACTIVITY_DIFFICULTIES;

/** New host forms start at normal; API omission remains legacy hard/1x. */
export const DEFAULT_HOST_ACTIVITY_DIFFICULTY: ActivityDifficulty = "normal";

export const difficultyLabels: Record<ActivityDifficulty, string> = {
  easy: "Lätt (0,25×)",
  normal: "Normal (0,5×)",
  hard: "Svår (1×)",
};

export const rankingLabels: Record<RankingOutcome, string> = {
  first: "Förstaplats",
  second: "Andraplats",
  last: "Sistaplats",
  personal_record: "Personligt rekord",
  duel: "Duellvinst",
};

const percentFormat = new Intl.NumberFormat("sv-SE", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

export function formatActivityPercent(impactBps: number): string {
  const value = impactBps / 100;
  const formatted = percentFormat.format(Math.abs(value));
  if (value > 0) return `+${formatted} %`;
  if (value < 0) return `−${formatted} %`;
  return `${formatted} %`;
}

export function availableRankingOutcomes(rules: MarketRules): RankingOutcome[] {
  return rankingOutcomes.filter(
    (outcome) => outcome !== "last" || rules.lastPlacePenalty,
  );
}

export interface RankingExample {
  outcome: RankingOutcome;
  configuredImpactBps: number;
  effectiveImpactBps: number;
  example: { beforeQuote: number; afterQuote: number } | null;
}

export function activityRankingExamples(
  rules: MarketRules,
  difficulty: ActivityDifficulty,
): RankingExample[] {
  return availableRankingOutcomes(rules).map((outcome) => {
    const configuredImpactBps = rules.impacts[outcome];
    const effectiveBps = scaledImpactBps(configuredImpactBps, difficulty);
    let example: RankingExample["example"] = null;
    try {
      example = {
        beforeQuote: rules.initialQuote,
        afterQuote: calculateQuoteForDifficulty(
          rules.initialQuote,
          configuredImpactBps,
          difficulty,
          rules,
        ),
      };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
    return {
      outcome,
      configuredImpactBps,
      effectiveImpactBps: effectiveBps,
      example,
    };
  });
}
