import {
  companyCeoName,
  investorAwardNames,
  standingInvestorName,
} from "@nyarsborsen/shared";
import type { PublicCompany } from "@nyarsborsen/shared/lobby";
import type {
  MarketHistory,
  MarketNews,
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

export interface TickerChange {
  companyName: string;
  label: string;
  direction: MoveDirection;
}

export interface TickerEntry {
  id: string;
  createdAt: string;
  reason: string;
  kind: MarketNews["kind"];
  placements: string[];
  change?: TickerChange;
  result: boolean;
}

export function buildTickerEntries(
  news: readonly MarketNews[],
  companies: readonly { id: string; name: string; ceoName?: string }[],
  limit = 4,
): TickerEntry[] {
  const count = Math.max(0, limit);
  return news.slice(0, count).map((item) => {
    const change = item.changes[0];
    const company =
      change && companies.find(({ id }) => id === change.companyId);
    const placements =
      item.kind === "game" && item.placements
        ? formatGamePlacements(item.placements, companies)
        : [];
    return {
      id: item.id,
      createdAt: item.createdAt,
      reason: item.reason,
      kind: item.kind,
      placements,
      change:
        company && change
          ? {
              companyName: company.name,
              ...priceMove(change.beforeQuote, change.quote),
              direction: moveDirection(change.beforeQuote, change.quote),
            }
          : undefined,
      result: item.kind === "game" || placements.length > 0,
    };
  });
}

export function tickerGroupTextLength(entries: readonly TickerEntry[]): number {
  return entries.reduce(
    (total, entry) =>
      total +
      entry.reason.length +
      entry.placements.reduce((sum, placement) => sum + placement.length, 0) +
      (entry.change
        ? entry.change.companyName.length + entry.change.label.length
        : 0) +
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

export function rankStandings(standings: readonly Standing[]) {
  let rank = 0;
  let previous: string | undefined;
  return standings.map((standing, index) => {
    if (standing.netValue !== previous) rank = index + 1;
    previous = standing.netValue;
    return { ...standing, rank };
  });
}

export function sparkline(
  points: MarketHistory["points"],
  fallback: number,
  width: number,
  height: number,
): [number, number][] {
  const quotes = points.map(({ quote }) => quote);
  if (quotes.length < 2) quotes.unshift(fallback);
  if (quotes.length < 2) quotes.push(fallback);
  const low = Math.min(...quotes);
  const range = Math.max(...quotes) - low;
  const inset = 3;

  return quotes.map((quote, index) => [
    inset + (index * (width - 2 * inset)) / (quotes.length - 1),
    range === 0
      ? height / 2
      : height - inset - ((quote - low) * (height - 2 * inset)) / range,
  ]);
}
