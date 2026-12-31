import type { ActiveActivitySummary } from "@nyarsborsen/shared/lobby";
import type {
  ActivityResultSummary,
  GamePlacement,
  PublicSnapshot,
} from "@nyarsborsen/shared/live";
import { formatActivityPercent, gameOutcomeLabel } from "./activity-results.js";
import { moveDirection, priceMove, type MoveDirection } from "./tv-data.js";

export const DEFAULT_RESULT_REVEAL_MS = 12_000;
export const MIN_RESULT_REVEAL_MS = 1_000;
export const MAX_RESULT_REVEAL_MS = 120_000;
export const RESULT_REVEAL_CLOCK_SKEW_MS = 5_000;

export function resultRevealDurationMs(search: string): number {
  const raw = new URLSearchParams(search).get("revealMs");
  if (raw === null || raw.trim() === "") return DEFAULT_RESULT_REVEAL_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_RESULT_REVEAL_MS;
  return Math.min(
    MAX_RESULT_REVEAL_MS,
    Math.max(MIN_RESULT_REVEAL_MS, Math.round(parsed)),
  );
}

export type TvContentMode = "lobby" | "final" | "activity" | "trading";

export function activeTvActivity(
  snapshot: Pick<PublicSnapshot, "party" | "activeActivity">,
): ActiveActivitySummary | null {
  const active =
    snapshot.party.marketStatus.activeActivity ?? snapshot.activeActivity;
  return snapshot.party.marketStatus.activityHalt &&
    active &&
    active.resultState !== "cancelled"
    ? active
    : null;
}

export function tvContentMode(
  snapshot: Pick<PublicSnapshot, "party" | "finalResults" | "activeActivity">,
): TvContentMode {
  if (snapshot.party.state === "lobby") return "lobby";
  if (
    snapshot.finalResults ||
    snapshot.party.state === "closed" ||
    snapshot.party.state === "archived"
  ) {
    return "final";
  }
  return activeTvActivity(snapshot) ? "activity" : "trading";
}

/** Only committed settlement results are revealable; previews never exist here. */
export function committedActivityResult(
  snapshot: Pick<PublicSnapshot, "activeActivity" | "activeActivityResult">,
): ActivityResultSummary | null {
  const active = snapshot.activeActivity;
  const result = snapshot.activeActivityResult;
  if (
    !active ||
    active.resultState !== "settled" ||
    !result ||
    result.activityId !== active.id ||
    !Array.isArray(result.placements) ||
    !Array.isArray(result.changes)
  ) {
    return null;
  }
  return result;
}

export function resultRevealKey(
  result: Pick<ActivityResultSummary, "activityId" | "eventId">,
): string {
  return `${result.activityId}:${result.eventId}`;
}

export function resultRevealStorageKey(partyId: string): string {
  return `nyarsborsen.tv.resultReveal.${partyId}`;
}

export interface ResultRevealRecord {
  key: string;
  expiresAt: number;
}

export interface ResultRevealWindow {
  visible: boolean;
  record: ResultRevealRecord;
  created: boolean;
}

function resultTimestampMs(value: string | number | null | undefined): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  if (typeof value !== "string" || !value.trim()) return NaN;
  return Date.parse(value);
}

export function resolveResultRevealWindow({
  record,
  resultKey,
  resultTimestamp,
  now,
  durationMs,
  clockSkewMs = RESULT_REVEAL_CLOCK_SKEW_MS,
}: {
  record: ResultRevealRecord | null;
  resultKey: string;
  resultTimestamp?: string | number | null;
  now: number;
  durationMs: number;
  clockSkewMs?: number;
}): ResultRevealWindow {
  if (record && record.key === resultKey && Number.isFinite(record.expiresAt)) {
    return {
      visible: record.expiresAt > now,
      record,
      created: false,
    };
  }
  const duration = Math.max(0, durationMs);
  const timestamp = resultTimestampMs(resultTimestamp);
  const skew = Number.isFinite(clockSkewMs)
    ? Math.max(0, clockSkewMs)
    : RESULT_REVEAL_CLOCK_SKEW_MS;
  if (Number.isFinite(timestamp) && now - timestamp > duration + skew) {
    const expired: ResultRevealRecord = {
      key: resultKey,
      expiresAt: Math.min(timestamp + duration, now),
    };
    return { visible: false, record: expired, created: true };
  }
  const next: ResultRevealRecord = {
    key: resultKey,
    expiresAt: now + duration,
  };
  return {
    visible: next.expiresAt > now,
    record: next,
    created: true,
  };
}

export function shouldShowReporterOverlay({
  mode,
  resultRevealVisible,
}: {
  mode: TvContentMode | undefined;
  resultRevealVisible: boolean;
}): boolean {
  return mode === "trading" && !resultRevealVisible;
}

const rankOutcomes = [
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
  "ninth",
  "tenth",
] as const;

const outcomeOrder: Record<GamePlacement["outcome"], number> = {
  first: 0,
  second: 1,
  third: 2,
  fourth: 3,
  fifth: 4,
  sixth: 5,
  seventh: 6,
  eighth: 7,
  ninth: 8,
  tenth: 9,
  last: 10,
  personal_record: 11,
  duel: 12,
  custom: 13,
};

const topThreeOutcomes = new Set<GamePlacement["outcome"]>([
  "first",
  "second",
  "third",
]);

export function placementOutcomeLabel(
  placement: Pick<GamePlacement, "outcome" | "lastPlace" | "lastPlaceChoice">,
): string {
  const label = gameOutcomeLabel(placement.outcome);
  const penalty =
    placement.lastPlace && placement.lastPlaceChoice === "penalty"
      ? " (sistaplatsavdrag)"
      : "";
  return `${label}${penalty}`;
}

function placementRank(outcome: GamePlacement["outcome"]): number | null {
  const index = rankOutcomes.indexOf(outcome as (typeof rankOutcomes)[number]);
  return index >= 0 ? index + 1 : null;
}

export interface ActivityResultEntry {
  companyId: string;
  companyName: string;
  ceoName: string;
  placement: GamePlacement;
  outcomeLabel: string;
  rank: number | null;
  isWinner: boolean;
  isTopThree: boolean;
  recordedEffectLabel: string | null;
  beforeQuote: number | null;
  afterQuote: number | null;
  moveLabel: string | null;
  direction: MoveDirection | null;
}

export interface ActivityResultPresentation {
  winners: ActivityResultEntry[];
  topThree: ActivityResultEntry[];
  remaining: ActivityResultEntry[];
  all: ActivityResultEntry[];
}

export function buildActivityResultPresentation(
  result: ActivityResultSummary,
  companies: readonly {
    id: string;
    name: string;
    ceoName?: string;
  }[],
): ActivityResultPresentation {
  const companiesById = new Map(
    companies.map((company) => [company.id, company]),
  );
  const changesByCompany = new Map(
    result.changes.map((change) => [change.companyId, change]),
  );
  const entries = result.placements
    .map((placement, index) => {
      const company = companiesById.get(placement.companyId);
      const change = changesByCompany.get(placement.companyId);
      const move =
        change && change.beforeQuote > 0
          ? priceMove(change.beforeQuote, change.quote)
          : null;
      const entry: ActivityResultEntry = {
        companyId: placement.companyId,
        companyName: company?.name ?? placement.companyId,
        ceoName:
          company?.ceoName?.trim() || company?.name || placement.companyId,
        placement,
        outcomeLabel: placementOutcomeLabel(placement),
        rank: placementRank(placement.outcome),
        isWinner: placement.outcome === "first",
        isTopThree: topThreeOutcomes.has(placement.outcome),
        recordedEffectLabel:
          placement.impactBps === null
            ? null
            : formatActivityPercent(placement.impactBps),
        beforeQuote: change?.beforeQuote ?? null,
        afterQuote: change?.quote ?? null,
        moveLabel: move?.label ?? null,
        direction:
          change && change.beforeQuote > 0
            ? moveDirection(change.beforeQuote, change.quote)
            : null,
      };
      return { entry, index };
    })
    .sort(
      (left, right) =>
        outcomeOrder[left.entry.placement.outcome] -
          outcomeOrder[right.entry.placement.outcome] ||
        left.index - right.index,
    )
    .map(({ entry }) => entry);

  return {
    winners: entries.filter(({ isWinner }) => isWinner),
    topThree: entries.filter(({ isTopThree }) => isTopThree),
    remaining: entries.filter(({ isTopThree }) => !isTopThree),
    all: entries,
  };
}
