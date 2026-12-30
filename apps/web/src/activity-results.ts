import {
  ACTIVITY_DIFFICULTIES,
  ACTIVITY_RANK_IMPACT_KEYS,
  calculateQuoteForDifficulty,
  scaledImpactBps,
  type ActivityDifficulty,
  type GamePlacement,
  type MarketRules,
} from "@nyarsborsen/shared";

export const rankOutcomeKeys = ACTIVITY_RANK_IMPACT_KEYS;

export type RankOutcome = (typeof ACTIVITY_RANK_IMPACT_KEYS)[number];

export type RankingOutcome = RankOutcome | "last" | "personal_record" | "duel";

export const rankingOutcomes: readonly RankingOutcome[] = [
  ...ACTIVITY_RANK_IMPACT_KEYS,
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
  third: "Tredjeplats",
  fourth: "Fjärdeplats",
  fifth: "Femteplats",
  sixth: "Sjätteplats",
  seventh: "Sjundeplats",
  eighth: "Åttondeplats",
  ninth: "Niondeplats",
  tenth: "Tiondeplats",
  last: "Sistaplats",
  personal_record: "Personligt rekord",
  duel: "Duellvinst",
};

export const gameOutcomeLabels: Record<
  RankOutcome | RankingOutcome | "custom",
  string
> = {
  ...rankingLabels,
  custom: "Egen ändring",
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

export function isRankOutcome(value: string): value is RankOutcome {
  return (ACTIVITY_RANK_IMPACT_KEYS as readonly string[]).includes(value);
}

export function gameOutcomeLabel(outcome: string): string {
  return (
    gameOutcomeLabels[outcome as keyof typeof gameOutcomeLabels] ?? outcome
  );
}

export function formatGamePlacement(
  placement: Pick<
    GamePlacement,
    "outcome" | "impactBps" | "lastPlace" | "lastPlaceChoice"
  >,
): string {
  const label = gameOutcomeLabel(placement.outcome);
  const lastChoice =
    placement.lastPlace && placement.lastPlaceChoice === "penalty"
      ? " (sistaplatsavdrag)"
      : "";
  const impact =
    placement.impactBps === null
      ? ""
      : ` ${formatActivityPercent(placement.impactBps)}`;
  return `${label}${lastChoice}${impact}`;
}

export function formatGamePlacements(
  placements: readonly Pick<
    GamePlacement,
    "companyId" | "outcome" | "impactBps" | "lastPlace" | "lastPlaceChoice"
  >[],
  companies: readonly { id: string; name: string; ceoName?: string }[],
): string[] {
  return placements.flatMap((placement) => {
    const company = companies.find(({ id }) => id === placement.companyId);
    if (!company) return [];
    const ceo = company.ceoName?.trim() || company.name;
    return [`${company.name} (Vd: ${ceo}): ${formatGamePlacement(placement)}`];
  });
}

export function availableRankingOutcomes(
  rules: MarketRules,
  companyCount?: number,
): RankingOutcome[] {
  return rankingOutcomes.filter((outcome) => {
    if (outcome === "last") return rules.lastPlacePenalty;
    if (companyCount !== undefined && isRankOutcome(outcome)) {
      return rankOutcomeKeys.indexOf(outcome) + 1 <= companyCount;
    }
    return true;
  });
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
  companyCount?: number,
): RankingExample[] {
  return availableRankingOutcomes(rules, companyCount).map((outcome) => {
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
