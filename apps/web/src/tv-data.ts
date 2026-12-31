import {
  companyCeoName,
  investorAwardNames,
  standingInvestorName,
  type MarketIndex,
} from "@nyarsborsen/shared";
import type { PublicCompany } from "@nyarsborsen/shared/lobby";
import type {
  MarketHistory,
  MarketNews,
  RankMovement,
  RankMovementDirection,
  Standing,
} from "@nyarsborsen/shared/live";
import { formatGamePlacements } from "./activity-results.js";

export { companyCeoName, investorAwardNames, standingInvestorName };

export type MoveDirection = "up" | "down" | "flat";

const wholeNumber = new Intl.NumberFormat("sv-SE");
const signedPercent = new Intl.NumberFormat("sv-SE", {
  style: "percent",
  signDisplay: "exceptZero",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const indexValue = new Intl.NumberFormat("sv-SE", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function tvMoney(minor: number | string): string {
  const amount = BigInt(minor);
  const fraction = (amount % 100n).toString().padStart(2, "0");
  return `${wholeNumber.format(amount / 100n)},${fraction}`;
}

export interface AwardWinner {
  name: string;
  detail?: string;
}

export function companyAwardWinners(
  companyIds: readonly string[],
  companies: readonly { id: string; name: string; ceoName?: string }[],
): AwardWinner[] {
  const companiesById = new Map(
    companies.map((company) => [company.id, company]),
  );
  return companyIds.flatMap((companyId) => {
    const company = companiesById.get(companyId);
    return company
      ? [{ name: company.name, detail: `Vd: ${companyCeoName(company)}` }]
      : [];
  });
}

export function priceMove(before: number, after: number) {
  const ratio = (after - before) / before;
  return { ratio, label: signedPercent.format(ratio) };
}

export function moveDirection(before: number, after: number): MoveDirection {
  if (after > before) return "up";
  if (after < before) return "down";
  return "flat";
}

/** Signed Swedish percentage from exact integer basis points (hundredths of %). */
export function formatReturnBps(returnBps: string | null): string {
  if (returnBps === null) return "–";
  const bps = BigInt(returnBps);
  const negative = bps < 0n;
  const absolute = negative ? -bps : bps;
  const fraction = (absolute % 100n).toString().padStart(2, "0");
  const sign = negative ? "−" : bps > 0n ? "+" : "";
  return `${sign}${wholeNumber.format(absolute / 100n)},${fraction}\u00a0%`;
}

export function returnDirection(
  returnBps: string | null,
): MoveDirection | null {
  if (returnBps === null) return null;
  const bps = BigInt(returnBps);
  return bps > 0n ? "up" : bps < 0n ? "down" : "flat";
}

export interface RankMovementDisplay {
  direction: RankMovementDirection;
  /** Signed/shape text alternative so color alone never conveys movement. */
  label: string;
  ariaLabel: string;
}

export function rankMovementDisplay(
  movement: RankMovement | null,
): RankMovementDisplay | null {
  if (!movement) return null;
  if (movement.direction === "up") {
    return {
      direction: "up",
      label: `▲ +${movement.positions}`,
      ariaLabel: `Plats upp ${movement.positions} jämfört med senaste avslutade aktiviteten`,
    };
  }
  if (movement.direction === "down") {
    return {
      direction: "down",
      label: `▼ −${movement.positions}`,
      ariaLabel: `Plats ner ${movement.positions} jämfört med senaste avslutade aktiviteten`,
    };
  }
  return {
    direction: "flat",
    label: "= 0",
    ariaLabel: "Plats oförändrad jämfört med senaste avslutade aktiviteten",
  };
}

export function rankingReturnAriaLabel(
  returnBps: string | null,
  startingCash?: number,
): string {
  if (returnBps === null) return "Avkastning kan inte beräknas";
  const value = formatReturnBps(returnBps);
  return startingCash === undefined
    ? `Avkastning ${value} mot startkapitalet`
    : `Avkastning ${value} mot startkapitalet ${tvMoney(startingCash)} virtuella SEK`;
}

export function formatIndexValue(value: number): string {
  return Number.isFinite(value) ? indexValue.format(value) : "–";
}

export function indexChangeLabel(changePercent: number): string {
  return Number.isFinite(changePercent)
    ? signedPercent.format(changePercent / 100)
    : "–";
}

export function marketIndexDirection(changePercent: number): MoveDirection {
  if (changePercent > 0) return "up";
  if (changePercent < 0) return "down";
  return "flat";
}

export const MIN_INDEX_TREND_RANGE_PERCENT = 1;

export interface IndexTrendGeometry {
  path: [number, number][];
  baselineY: number;
  last: [number, number];
}

/**
 * Compact step-style NYÅRS10 trend on the actual commit time axis. Flat,
 * single-point and unchanged histories remain a straight baseline instead of
 * inventing movement between committed points.
 */
export function indexTrendGeometry(
  points: readonly MarketIndex["points"][number][],
  width: number,
  height: number,
  minimumRangePercent = MIN_INDEX_TREND_RANGE_PERCENT,
): IndexTrendGeometry {
  const insetX = Math.min(3, width / 4);
  const insetY = Math.min(4, height / 4);
  const left = insetX;
  const right = Math.max(left, width - insetX);
  const top = insetY;
  const bottom = Math.max(top, height - insetY);
  const middle = (top + bottom) / 2;
  const half = Math.max(0, (bottom - top) / 2);
  const safeMinimum =
    Number.isFinite(minimumRangePercent) && minimumRangePercent > 0
      ? minimumRangePercent
      : MIN_INDEX_TREND_RANGE_PERCENT;
  const normalized = points
    .map((point) => ({
      revision: point.revision,
      value: point.value,
      time: Date.parse(point.createdAt),
    }))
    .filter(
      (point) =>
        Number.isFinite(point.value) &&
        point.value > 0 &&
        Number.isFinite(point.time),
    )
    .sort(
      (first, second) =>
        first.time - second.time || first.revision - second.revision,
    );
  if (normalized.length === 0) {
    return { path: [], baselineY: middle, last: [right, middle] };
  }
  const start = normalized[0]!.time;
  const end = normalized.at(-1)!.time;
  const span = end - start;
  const maxAbsRatio = normalized.reduce(
    (maximum, point) => Math.max(maximum, Math.abs((point.value - 100) / 100)),
    0,
  );
  const ratio = Math.max(safeMinimum / 100, maxAbsRatio);
  const xFor = (time: number) =>
    span <= 0 ? right : left + ((time - start) / span) * (right - left);
  const yFor = (value: number) =>
    middle - Math.max(-1, Math.min(1, (value - 100) / 100 / ratio)) * half;
  const coordinates = normalized.map(
    (point) => [xFor(point.time), yFor(point.value)] as [number, number],
  );
  let path: [number, number][];
  if (span <= 0) {
    const y = coordinates.at(-1)![1];
    path = [
      [left, y],
      [right, y],
    ];
  } else {
    path = [coordinates[0]!];
    let previous = coordinates[0]!;
    for (const current of coordinates.slice(1)) {
      if (current[0] > previous[0]) {
        path.push([current[0], previous[1]]);
        if (current[1] !== previous[1]) path.push(current);
      } else if (current[1] !== previous[1]) {
        path.push(current);
      }
      previous = current;
    }
    if (previous[0] < right) path.push([right, previous[1]]);
  }
  return { path, baselineY: middle, last: coordinates.at(-1)! };
}

export interface TickerChange {
  companyName: string;
  label: string;
  direction: MoveDirection;
  /** Additional companies moved by the same event, shown as "+N bolag". */
  otherCompanies: number;
}

export interface TickerEntry {
  id: string;
  revision: number;
  createdAt: string;
  /** Full event text; the list view wraps it, the marquee uses shortReason. */
  reason: string;
  /** Length-capped reason for the single-line marquee. */
  shortReason: string;
  kind: MarketNews["kind"];
  /** Full placement lines; compact views cap them via compactTickerText. */
  placements: string[];
  change?: TickerChange;
  result: boolean;
  /** How many identical public events this entry aggregates. */
  count: number;
  /** Critical market state and activity results are never buried. */
  priority: number;
}

/** Public-safe reason shown for mission price effects; never mission text. */
export const GENERIC_MISSION_REASON = "Ett hemligt uppdrag påverkade kursen.";

/** Marquee text caps so one long event cannot dominate the strip. */
export const TICKER_REASON_MAX = 110;
export const TICKER_PLACEMENT_MAX = 80;
/** A single event stays in the static strip only while its reason is short. */
export const TICKER_STATIC_MAX = 60;
/** Newest critical events kept visible so routine news is never starved. */
export const TICKER_CRITICAL_SLOTS = 2;
/** Rough rendered width of the entry time, e.g. "21:05 ". */
const TICKER_TIME_CHARS = 6;

/** Caps one line of ticker text at a word boundary for the marquee. */
export function compactTickerText(
  text: string,
  max = TICKER_REASON_MAX,
): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const cut = trimmed.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  const base = lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${base.trimEnd()}…`;
}

/**
 * Mission news is public-safe only through the generic reason; redact
 * defensively even if a projection ever leaks other mission text.
 */
function publicReason(kind: MarketNews["kind"], reason: string): string {
  return kind === "mission" ? GENERIC_MISSION_REASON : reason.trim();
}

function normalizedReason(reason: string): string {
  return reason.replace(/\s+/g, " ").toLowerCase();
}

/** Market state changes and activity results get a bounded priority boost. */
function tickerPriority(kind: MarketNews["kind"]): number {
  return kind === "status" || kind === "game" ? 1 : 0;
}

function tickerChange(
  changes: readonly { companyId: string; beforeQuote: number; quote: number }[],
  companies: readonly { id: string; name: string; ceoName?: string }[],
): TickerChange | undefined {
  let best:
    | {
        companyName: string;
        label: string;
        direction: MoveDirection;
        ratio: number;
      }
    | undefined;
  let moved = 0;
  for (const change of changes) {
    const company = companies.find(({ id }) => id === change.companyId);
    if (
      !company ||
      !Number.isFinite(change.beforeQuote) ||
      change.beforeQuote <= 0 ||
      !Number.isFinite(change.quote)
    )
      continue;
    const { ratio, label } = priceMove(change.beforeQuote, change.quote);
    // Only real moves count towards the "+N bolag" context.
    if (ratio !== 0) moved += 1;
    if (!best || Math.abs(ratio) > Math.abs(best.ratio)) {
      best = {
        companyName: company.name,
        label,
        direction: moveDirection(change.beforeQuote, change.quote),
        ratio,
      };
    }
  }
  return best ? { ...best, otherCompanies: Math.max(0, moved - 1) } : undefined;
}

function buildTickerEntry(
  item: MarketNews,
  companies: readonly { id: string; name: string; ceoName?: string }[],
): TickerEntry | undefined {
  if (!item.reason.trim()) return undefined;
  const placements =
    item.kind === "game" && item.placements
      ? formatGamePlacements(item.placements, companies)
      : [];
  const reason = publicReason(item.kind, item.reason);
  return {
    id: item.id,
    revision: item.revision,
    createdAt: item.createdAt,
    reason,
    shortReason: compactTickerText(reason),
    kind: item.kind,
    placements,
    change: tickerChange(item.changes, companies),
    result: item.kind === "game" || placements.length > 0,
    count: 1,
    priority: tickerPriority(item.kind),
  };
}

/** Aggregation key: only identical generic mission lines may merge. */
function missionMergeKey(entry: TickerEntry): string | undefined {
  if (entry.kind !== "mission" || entry.change || entry.placements.length > 0)
    return undefined;
  return `mission:${normalizedReason(entry.reason)}`;
}

function absorbMissionRepeat(existing: TickerEntry, entry: TickerEntry): void {
  existing.count += 1;
  // Keep the newest revision and timestamp even if input is out of order.
  if (entry.revision > existing.revision) {
    existing.revision = entry.revision;
    existing.createdAt = entry.createdAt;
  }
}

/**
 * Selection: the newest TICKER_CRITICAL_SLOTS critical status/result events
 * are kept, then remaining slots are filled by newest revision from all
 * entries, so newer routine news (dividends, missions, optional events) is
 * never starved out while critical halts and results stay visible. Display
 * order is newest first.
 */
function selectTickerEntries(
  merged: readonly TickerEntry[],
  count: number,
): TickerEntry[] {
  const ordered = [...merged].sort(
    (left, right) => right.revision - left.revision,
  );
  const selected = ordered
    .filter((entry) => entry.priority > 0)
    .slice(0, TICKER_CRITICAL_SLOTS);
  for (const entry of ordered) {
    if (selected.length >= count) break;
    if (!selected.includes(entry)) selected.push(entry);
  }
  selected.sort((left, right) => right.revision - left.revision);
  return selected.slice(0, count);
}

export function buildTickerEntries(
  news: readonly MarketNews[],
  companies: readonly { id: string; name: string; ceoName?: string }[],
  limit = 4,
): TickerEntry[] {
  const count = Math.max(0, limit);
  if (count === 0) return [];

  const seenIds = new Set<string>();
  const merged: TickerEntry[] = [];
  const byMissionKey = new Map<string, TickerEntry>();

  for (const item of news) {
    if (seenIds.has(item.id)) continue;
    const entry = buildTickerEntry(item, companies);
    if (!entry) continue;
    seenIds.add(item.id);

    // Aggregate only identical generic mission lines (repeated secret-mission
    // effects) into one entry; distinct events never merge.
    const key = missionMergeKey(entry);
    const existing = key === undefined ? undefined : byMissionKey.get(key);
    if (existing) {
      absorbMissionRepeat(existing, entry);
      continue;
    }
    if (key !== undefined) byMissionKey.set(key, entry);
    merged.push(entry);
  }

  return selectTickerEntries(merged, count);
}

/**
 * A single event may stay in the static strip only while it is short and
 * carries no placements or price change; anything richer scrolls so long
 * results stay readable instead of being clipped.
 */
export function tickerUsesStaticStrip(entry: TickerEntry): boolean {
  return (
    !entry.change &&
    entry.placements.length === 0 &&
    entry.shortReason.length <= TICKER_STATIC_MAX
  );
}

const todayTime = new Intl.DateTimeFormat("sv-SE", {
  hour: "2-digit",
  minute: "2-digit",
});
const datedTime = new Intl.DateTimeFormat("sv-SE", {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** Readable TV time: clock time today, dated time for earlier days. */
export function formatNewsTime(
  createdAt: string,
  now: Date = new Date(),
): string {
  const parsed = new Date(createdAt);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toDateString() === now.toDateString()
    ? todayTime.format(parsed)
    : datedTime.format(parsed);
}

/** Rendered aggregation suffix "· N händelser", including prefix and digits. */
function tickerCountTextLength(count: number): number {
  return count > 1
    ? "· ".length + String(count).length + " händelser".length
    : 0;
}

/** Rendered price-change text including the "+N bolag" extra-company context. */
function tickerChangeTextLength(change: TickerChange): number {
  const others =
    change.otherCompanies > 0
      ? "+".length + String(change.otherCompanies).length + " bolag".length
      : 0;
  return change.companyName.length + change.label.length + others;
}

export function tickerGroupTextLength(entries: readonly TickerEntry[]): number {
  return entries.reduce(
    (total, entry) =>
      total +
      // Rendered time, e.g. "21:05 ".
      TICKER_TIME_CHARS +
      entry.shortReason.length +
      entry.placements.reduce(
        (sum, placement) =>
          sum + compactTickerText(placement, TICKER_PLACEMENT_MAX).length,
        0,
      ) +
      tickerCountTextLength(entry.count) +
      (entry.change ? tickerChangeTextLength(entry.change) : 0) +
      10,
    0,
  );
}

export function tickerGroupRepeatCount(
  entries: readonly TickerEntry[],
): number {
  const length = tickerGroupTextLength(entries);
  return Math.max(1, Math.ceil(320 / Math.max(40, length)));
}

export function tickerDurationSeconds(
  entries: readonly TickerEntry[],
  repeatCount: number,
): number {
  const characters = tickerGroupTextLength(entries) * repeatCount;
  return Math.max(20, Math.min(150, Math.round(characters / 14)));
}

export interface TvAnnouncementInput {
  marketLabel: string;
  activeActivityName?: string;
  latestNews?: Pick<MarketNews, "kind" | "reason" | "placements">;
  companies?: readonly { id: string; name: string; ceoName?: string }[];
}

function withPeriod(value: string): string {
  const trimmed = value.trim();
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

export function tvLiveAnnouncement({
  marketLabel,
  activeActivityName,
  latestNews,
  companies = [],
}: TvAnnouncementInput): string {
  const status = activeActivityName
    ? `Handel pausad – aktivitet pågår: ${activeActivityName}`
    : marketLabel;
  if (!latestNews) return withPeriod(status);
  const placements =
    latestNews.kind === "game" && latestNews.placements
      ? formatGamePlacements(latestNews.placements, companies)
      : [];
  const news = `Nytt: ${withPeriod(latestNews.reason)}`;
  const result =
    placements.length > 0
      ? ` Resultat: ${withPeriod(placements.join("; "))}`
      : "";
  return `${withPeriod(status)} ${news}${result}`;
}

export function marketMovers(companies: readonly PublicCompany[]) {
  return companies
    .map((company) => ({
      company,
      move: priceMove(company.initialQuote, company.quote),
    }))
    .filter(({ move }) => move.ratio !== 0)
    .sort(
      (left, right) => Math.abs(right.move.ratio) - Math.abs(left.move.ratio),
    )
    .slice(0, 3);
}

export function rankStandings<T extends Standing>(standings: readonly T[]) {
  let rank = 0;
  let previous: string | undefined;
  return standings.map((standing, index) => {
    if (standing.netValue !== previous) rank = index + 1;
    previous = standing.netValue;
    return { ...standing, rank };
  });
}

export const MIN_HISTORY_RATIO = 0.05;

export interface HistoryChartInput {
  initialQuote: number;
  quote: number;
  points: readonly MarketHistory["points"][number][];
}

export interface NormalizedHistoryPoint {
  revision: number;
  quote: number;
  time: number;
}

export interface HistoryScale {
  time: { start: number; end: number };
  /** Shared symmetric percentage domain around the initial quote. */
  ratio: number;
}

export interface HistoryGeometry {
  path: [number, number][];
  baselineY: number;
  start: [number, number];
  last: [number, number];
}

function historyTime(createdAt: string): number {
  const parsed = Date.parse(createdAt);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/**
 * Builds the committed history series used by the TV chart: the revision-0
 * initial quote, every committed quote point in timestamp order and the
 * current quote if the snapshot's bounded history omitted its last point.
 */
export function normalizeHistorySeries({
  initialQuote,
  quote,
  points,
}: HistoryChartInput): NormalizedHistoryPoint[] {
  const sorted = points
    .map((point) => ({
      revision: point.revision,
      quote: point.quote,
      time: historyTime(point.createdAt),
    }))
    .filter(
      (point) =>
        Number.isFinite(point.quote) &&
        point.quote > 0 &&
        Number.isFinite(point.revision) &&
        Number.isFinite(point.time),
    )
    .sort(
      (left, right) => left.time - right.time || left.revision - right.revision,
    );

  const baseline = sorted.find(({ revision }) => revision === 0);
  const normalized: NormalizedHistoryPoint[] = baseline
    ? [baseline, ...sorted.filter((point) => point !== baseline)]
    : [
        {
          revision: 0,
          quote:
            Number.isFinite(initialQuote) && initialQuote > 0
              ? initialQuote
              : 0,
          time: sorted[0]?.time ?? 0,
        },
        ...sorted,
      ];

  const last = normalized.at(-1);
  if (last && Number.isFinite(quote) && quote > 0 && last.quote !== quote) {
    normalized.push({
      revision: last.revision,
      quote,
      time: last.time,
    });
  }
  return normalized;
}

/**
 * Computes one shared time domain and one shared symmetric percentage domain
 * for all companies on the board, so trends are directly comparable.
 */
export function historyScale(
  inputs: readonly HistoryChartInput[],
  minimumRatio = MIN_HISTORY_RATIO,
): HistoryScale {
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  let maxAbsRatio = 0;
  for (const input of inputs) {
    for (const point of normalizeHistorySeries(input)) {
      start = Math.min(start, point.time);
      end = Math.max(end, point.time);
      if (Number.isFinite(input.initialQuote) && input.initialQuote > 0) {
        maxAbsRatio = Math.max(
          maxAbsRatio,
          Math.abs((point.quote - input.initialQuote) / input.initialQuote),
        );
      }
    }
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    start = 0;
    end = 0;
  }
  const safeMinimum =
    Number.isFinite(minimumRatio) && minimumRatio > 0
      ? minimumRatio
      : MIN_HISTORY_RATIO;
  return {
    time: { start, end: Math.max(end, start) },
    ratio: Math.max(safeMinimum, maxAbsRatio),
  };
}

/**
 * Step-style geometry: each committed quote holds until the next change, with
 * no smoothing and no fake movement between equal quotes. The shared time
 * domain keeps x positions comparable across companies, while y uses the
 * shared symmetric percentage domain relative to each company's initial quote.
 */
interface HistoryPlotFrame {
  left: number;
  right: number;
  middle: number;
  half: number;
}

function historyFrame(width: number, height: number): HistoryPlotFrame {
  const insetX = Math.min(6, width / 4);
  const insetY = Math.min(8, height / 4);
  const left = insetX;
  const right = Math.max(left, width - insetX);
  const top = insetY;
  const bottom = Math.max(top, height - insetY);
  return {
    left,
    right,
    middle: (top + bottom) / 2,
    half: Math.max(0, (bottom - top) / 2),
  };
}

/** Degenerate path when every point shares one time: a flat hold line. */
function flatHistoryPath(
  coordinates: readonly [number, number][],
  frame: HistoryPlotFrame,
): [number, number][] {
  const path: [number, number][] = [];
  const firstY = coordinates[0]![1];
  path.push([frame.left, firstY], [frame.right, firstY]);
  for (const coordinate of coordinates.slice(1)) {
    if (coordinate[1] !== path.at(-1)![1]) {
      path.push([frame.right, coordinate[1]]);
    }
  }
  return path;
}

/** Step path on the shared time axis: hold each quote until the next change. */
function steppedHistoryPath(
  coordinates: readonly [number, number][],
  right: number,
): [number, number][] {
  const path: [number, number][] = [];
  let previous = coordinates[0]!;
  path.push(previous);
  for (const current of coordinates.slice(1)) {
    if (current[0] > previous[0]) {
      path.push([current[0], previous[1]]);
      if (current[1] !== previous[1]) path.push(current);
    } else if (current[1] !== previous[1]) {
      path.push(current);
    }
    previous = current;
  }
  if (previous[0] < right) path.push([right, previous[1]]);
  return path;
}

export function historyGeometry(
  input: HistoryChartInput,
  scale: HistoryScale,
  width: number,
  height: number,
): HistoryGeometry {
  const frame = historyFrame(width, height);
  const points = normalizeHistorySeries(input);
  const span = scale.time.end - scale.time.start;
  const ratio = Math.max(scale.ratio, MIN_HISTORY_RATIO);
  const xFor = (time: number) => {
    if (span <= 0) return frame.right;
    const progress = Math.min(1, Math.max(0, (time - scale.time.start) / span));
    return frame.left + progress * (frame.right - frame.left);
  };
  const yFor = (quote: number) => {
    const change =
      Number.isFinite(input.initialQuote) && input.initialQuote > 0
        ? (quote - input.initialQuote) / input.initialQuote
        : 0;
    const clamped = Math.max(-1, Math.min(1, change / ratio));
    return frame.middle - clamped * frame.half;
  };
  const coordinates = points.map(
    (point) => [xFor(point.time), yFor(point.quote)] as [number, number],
  );
  let path: [number, number][] = [];
  if (coordinates.length > 0) {
    path =
      span <= 0
        ? flatHistoryPath(coordinates, frame)
        : steppedHistoryPath(coordinates, frame.right);
  }
  const first = coordinates[0] ?? [frame.right, frame.middle];
  const last = coordinates.at(-1) ?? first;
  return {
    path,
    baselineY: frame.middle,
    start: first,
    last,
  };
}
