import {
  ACTIVITY_RANK_IMPACT_KEYS,
  type ActivityDifficulty,
  type LastPlaceChoice,
  type MarketRules,
} from "@nyarsborsen/shared";
import {
  activityRankingExamples,
  formatActivityPercent,
  gameOutcomeLabel,
  isRankOutcome,
  rankingLabels,
  type RankingOutcome,
  type RankOutcome,
} from "./activity-results.js";

export type RankEditorOutcome = RankingOutcome | "custom";

export interface RankEditorState {
  outcomes: Record<string, RankEditorOutcome | "">;
  lastPlace: Record<string, boolean>;
  lastPlaceChoices: Record<string, LastPlaceChoice | "">;
  custom: Record<string, string>;
}

export type GameOutcomeInput =
  | {
      companyId: string;
      outcome: RankingOutcome;
      lastPlace?: boolean;
      lastPlaceChoice?: LastPlaceChoice;
    }
  | { companyId: string; outcome: "custom"; impactBps: number };

export function createRankEditorState(): RankEditorState {
  return { outcomes: {}, lastPlace: {}, lastPlaceChoices: {}, custom: {} };
}

export function rankOutcomesForCount(companyCount: number): RankOutcome[] {
  const capped = Math.max(
    0,
    Math.min(ACTIVITY_RANK_IMPACT_KEYS.length, Math.floor(companyCount)),
  );
  return ACTIVITY_RANK_IMPACT_KEYS.slice(0, capped);
}

export function rankNumber(outcome: RankOutcome): number {
  return ACTIVITY_RANK_IMPACT_KEYS.indexOf(outcome) + 1;
}

export function setParticipantOutcome(
  state: RankEditorState,
  companyId: string,
  outcome: RankEditorOutcome | "",
): RankEditorState {
  const next: RankEditorState = {
    ...state,
    outcomes: { ...state.outcomes, [companyId]: outcome },
  };
  if (!isRankOutcome(outcome)) {
    next.lastPlace = { ...state.lastPlace, [companyId]: false };
    next.lastPlaceChoices = { ...state.lastPlaceChoices, [companyId]: "" };
  }
  return next;
}

export function setParticipantLastPlace(
  state: RankEditorState,
  companyId: string,
  lastPlace: boolean,
): RankEditorState {
  return {
    ...state,
    lastPlace: { ...state.lastPlace, [companyId]: lastPlace },
    ...(lastPlace
      ? {}
      : { lastPlaceChoices: { ...state.lastPlaceChoices, [companyId]: "" } }),
  };
}

export function setParticipantLastPlaceChoice(
  state: RankEditorState,
  companyId: string,
  choice: LastPlaceChoice | "",
): RankEditorState {
  return {
    ...state,
    lastPlaceChoices: { ...state.lastPlaceChoices, [companyId]: choice },
  };
}

export function setParticipantCustom(
  state: RankEditorState,
  companyId: string,
  value: string,
): RankEditorState {
  return {
    ...state,
    custom: { ...state.custom, [companyId]: value },
  };
}

/** Places an unranked participant at the lowest unused applicable rank. */
export function placeParticipantNext(
  state: RankEditorState,
  companyId: string,
  companyCount: number,
): RankEditorState {
  const used = new Set<number>();
  for (const [id, outcome] of Object.entries(state.outcomes)) {
    if (id !== companyId && outcome && isRankOutcome(outcome)) {
      used.add(rankNumber(outcome));
    }
  }
  const next = rankOutcomesForCount(companyCount).find(
    (_, index) => !used.has(index + 1),
  );
  return next ? setParticipantOutcome(state, companyId, next) : state;
}

export function moveParticipantRank(
  state: RankEditorState,
  companyId: string,
  direction: -1 | 1,
  companyCount: number,
): RankEditorState {
  const current = state.outcomes[companyId];
  if (!current || !isRankOutcome(current)) return state;
  const next = ACTIVITY_RANK_IMPACT_KEYS[rankNumber(current) - 1 + direction];
  const highest = Math.min(companyCount, ACTIVITY_RANK_IMPACT_KEYS.length);
  if (!next || rankNumber(next) > highest) return state;
  return setParticipantOutcome(state, companyId, next);
}

export function unplaceParticipant(
  state: RankEditorState,
  companyId: string,
): RankEditorState {
  return setParticipantOutcome(state, companyId, "");
}

export function parseCustomImpactBps(
  value: string,
  rules: MarketRules,
): number | null {
  const normalized = value.trim().replace("−", "-").replace(",", ".");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return null;
  const percent = Number(normalized);
  if (!Number.isFinite(percent)) return null;
  const impactBps = Math.round(percent * 100);
  if (!Number.isSafeInteger(impactBps)) return null;
  if (impactBps < rules.minImpactBps || impactBps > rules.maxImpactBps) {
    return null;
  }
  return impactBps;
}

export function hasMissingLastPlaceChoice(
  companies: readonly { id: string }[],
  state: RankEditorState,
  rules: MarketRules,
): boolean {
  return companies.some(({ id }) => {
    const outcome = state.outcomes[id];
    if (
      !outcome ||
      !isRankOutcome(outcome) ||
      !rules.lastPlacePenalty ||
      !state.lastPlace[id]
    ) {
      return false;
    }
    const choice = state.lastPlaceChoices[id];
    return choice !== "rank" && choice !== "penalty";
  });
}

export function buildGameOutcomes(
  companies: readonly { id: string }[],
  state: RankEditorState,
  rules: MarketRules,
): GameOutcomeInput[] {
  return companies.flatMap(({ id }): GameOutcomeInput[] => {
    const outcome = state.outcomes[id];
    if (!outcome) return [];
    if (outcome === "custom") {
      const impactBps = parseCustomImpactBps(state.custom[id] ?? "", rules);
      if (impactBps === null) {
        throw new RangeError("Ange en giltig egen ändring i procent.");
      }
      return [{ companyId: id, outcome: "custom", impactBps }];
    }
    if (isRankOutcome(outcome)) {
      const entry: GameOutcomeInput = { companyId: id, outcome };
      if (rules.lastPlacePenalty && state.lastPlace[id]) {
        entry.lastPlace = true;
        const choice = state.lastPlaceChoices[id];
        if (choice === "rank" || choice === "penalty") {
          entry.lastPlaceChoice = choice;
        }
      }
      return [entry];
    }
    return [{ companyId: id, outcome }];
  });
}

export function describeEditorImpact(
  outcome: RankEditorOutcome | "",
  lastPlace: boolean,
  lastPlaceChoice: LastPlaceChoice | "",
  rules: MarketRules,
  difficulty: ActivityDifficulty,
): string {
  if (!outcome) return "Ej placerad – ingen kursändring";
  if (outcome === "custom") {
    return "Egen ändring – exakt procent, påverkas inte av svårighetsgraden";
  }
  let impactOutcome: RankingOutcome = outcome;
  let note = "";
  if (isRankOutcome(outcome) && rules.lastPlacePenalty && lastPlace) {
    if (lastPlaceChoice === "penalty") {
      impactOutcome = "last";
      note = " · Sistaplatsavdrag valt";
    } else if (lastPlaceChoice === "rank") {
      note = " · Placeringens kursverkan vald";
    } else {
      note = " · Välj kursverkan för sistaplatsen";
    }
  }
  const row = activityRankingExamples(rules, difficulty).find(
    ({ outcome: candidate }) => candidate === impactOutcome,
  );
  const label = isRankOutcome(outcome)
    ? rankingLabels[outcome]
    : gameOutcomeLabel(outcome);
  if (!row) return `${label}${note}`;
  const configured = formatActivityPercent(row.configuredImpactBps);
  const effective = formatActivityPercent(row.effectiveImpactBps);
  const impact =
    row.effectiveImpactBps === row.configuredImpactBps
      ? configured
      : `${configured} → ${effective}`;
  return `${label}${note} · ${impact}`;
}
