import type {
  HostMission,
  PlayerMissions,
  RevealedMission,
} from "./missions.js";
import type {
  ActiveActivitySummary,
  HostNextGameLink,
  HostPartyMusic,
  LobbyHost,
  LobbyPlayer,
  MarketStatusSummary,
  NextGameLink,
  PublicCompany,
  PublicParty,
} from "./lobby.js";
import type {
  HostOptionalEvent,
  InsiderTip,
  PublicOptionalEvent,
} from "./optional-events.js";
import type { Portfolio } from "./trading.js";
import type {
  DividendCredit,
  HostDividend,
  PublicDividend,
} from "./dividends.js";
import type {
  HostShareholderMeeting,
  PlayerShareholderMeeting,
  PublicShareholderMeeting,
} from "./shareholder-meetings.js";
import type { HostReporterState, PublicReporterState } from "./reporter.js";

export interface RevisionNotice {
  revision: number;
}

export type GameResultOutcome =
  | "first"
  | "second"
  | "third"
  | "fourth"
  | "fifth"
  | "sixth"
  | "seventh"
  | "eighth"
  | "ninth"
  | "tenth"
  | "last"
  | "personal_record"
  | "duel"
  | "custom";

export type LastPlaceChoice = "rank" | "penalty";

export interface GamePlacement {
  companyId: string;
  outcome: GameResultOutcome;
  /** Effective integer basis-point impact, or null for results saved before v13. */
  impactBps: number | null;
  lastPlace: boolean;
  lastPlaceChoice: LastPlaceChoice | null;
}

export interface MarketNews {
  id: string;
  revision: number;
  kind:
    | "status"
    | "game"
    | "mission"
    | "correction"
    | "dividend"
    | "optional"
    | "shareholder_meeting";
  reason: string;
  createdAt: string;
  /** For game news, persisted first-place company IDs; empty when none was recorded. */
  winnerCompanyIds?: string[];
  /** For game news, all explicitly recorded placements and effective impacts. */
  placements?: GamePlacement[];
  /** For optional event news, the related optional event ID. */
  optionalEventId?: string;
  changes: { companyId: string; beforeQuote: number; quote: number }[];
}

export interface MarketHistory {
  companyId: string;
  points: { revision: number; quote: number; createdAt: string }[];
}

export interface CompanyTradeTotals {
  companyId: string;
  bought: string;
  sold: string;
}

export interface Standing {
  companyId: string;
  companyName: string;
  /** Public display name of the participant as a personal investor. */
  investorName: string;
  netValue: string;
}

export interface FinalResults {
  closedAt: string;
  revision: number;
  companies: PublicCompany[];
  standings: Standing[];
  awards: {
    /** Winning company IDs in standings order, for compatibility with stored results. */
    investor: string[];
    /** Winning investor display names, aligned with `investor`. */
    investorNames: string[];
    growth: string[];
    missions: string[];
  };
  mostApprovedMissions: number;
}

export interface AwardCompanyName {
  id: string;
  name: string;
  ceoName?: string;
}

export interface AwardStandingName {
  companyId: string;
  companyName: string;
  investorName?: string;
}

export interface InvestorAwardSource {
  awards: { investor: readonly string[]; investorNames?: unknown };
  standings: readonly AwardStandingName[];
  companies: readonly AwardCompanyName[];
}

export function companyCeoName(company: {
  name: string;
  ceoName?: string;
}): string {
  return company.ceoName?.trim() || company.name;
}

export function standingInvestorName(standing: {
  companyName: string;
  investorName?: string;
}): string {
  return standing.investorName?.trim() || standing.companyName;
}

export function storedDisplayName(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

export interface InvestorAwardOptions {
  /** Preserve stored display strings exactly; TV defaults to trimming for presentation. */
  preserveWhitespace?: boolean;
}

export function investorAwardNames(
  results: InvestorAwardSource,
  { preserveWhitespace = false }: InvestorAwardOptions = {},
): string[] {
  const standingsByCompany = new Map(
    results.standings.map((standing) => [standing.companyId, standing]),
  );
  const companiesById = new Map(
    results.companies.map((company) => [company.id, company]),
  );
  const expectedNames = results.awards.investor.map((companyId) => {
    const standing = standingsByCompany.get(companyId);
    if (standing) {
      return preserveWhitespace
        ? (standing.investorName ?? standing.companyName)
        : standingInvestorName(standing);
    }
    const company = companiesById.get(companyId);
    if (!company) return companyId;
    return preserveWhitespace
      ? (company.ceoName ?? company.name)
      : companyCeoName(company);
  });
  const storedNames = results.awards.investorNames;
  return Array.isArray(storedNames) &&
    storedNames.length === expectedNames.length &&
    storedNames.every(
      (name: unknown, index: number) =>
        typeof name === "string" && name === expectedNames[index],
    )
    ? (storedNames as string[])
    : expectedNames;
}

export interface MarketSummary {
  version: 1;
  partyId: string;
  partyName: string;
  currency: "virtual_SEK";
  results: FinalResults;
}

export interface GameSummary {
  id: string;
  name: string;
  state: "announced" | "settled" | "cancelled";
  activityState: "announced" | "active" | "settled" | "closed" | "cancelled";
  createdAt: string;
  startedAt: string | null;
  settledAt: string | null;
  closedAt: string | null;
  cancelledAt: string | null;
  /** Host projections include the committed placements for settled activities. */
  placements?: GamePlacement[];
}

export interface ActivityResultSummary {
  activityId: string;
  name: string;
  settledAt: string;
  eventId: string;
  revision: number;
  createdAt: string;
  reason: string;
  winnerCompanyIds: string[];
  placements: GamePlacement[];
  changes: { companyId: string; beforeQuote: number; quote: number }[];
}

export interface PublicSnapshot {
  party: PublicParty;
  marketStatus: MarketStatusSummary;
  activeActivity: ActiveActivitySummary | null;
  /** Committed result for the active settled activity, never preview data. */
  activeActivityResult: ActivityResultSummary | null;
  news: MarketNews[];
  history: MarketHistory[];
  tradeTotals: CompanyTradeTotals[];
  standings: Standing[];
  announcedGames: GameSummary[];
  announcedDividends: PublicDividend[];
  optionalEvents: PublicOptionalEvent[];
  shareholderMeetings: PublicShareholderMeeting[];
  revealedMissions: RevealedMission[];
  finalResults: FinalResults | null;
  /** Host-authorized public join link to the next game, if one exists and is shared. */
  nextGame: NextGameLink | null;
  /** Optional market reporter messages and bounded reconnect history. */
  reporter: PublicReporterState;
}

export interface PlayerSnapshot extends PublicSnapshot, PlayerMissions {
  player: LobbyPlayer["player"];
  portfolio: Portfolio;
  dividendCredits: DividendCredit[];
  /** Private insider categories for this player only; never outcomes or quotes. */
  insiderTips: InsiderTip[];
  shareholderMeetings: PlayerShareholderMeeting[];
}

export interface HostSnapshot extends Omit<
  PublicSnapshot,
  "optionalEvents" | "shareholderMeetings" | "nextGame" | "reporter"
> {
  participants: LobbyHost["participants"];
  settings: LobbyHost["settings"];
  template: LobbyHost["template"];
  nextGame: HostNextGameLink | null;
  music: HostPartyMusic;
  games: GameSummary[];
  dividends: HostDividend[];
  missions: HostMission[];
  optionalEvents: HostOptionalEvent[];
  shareholderMeetings: HostShareholderMeeting[];
  reporter: HostReporterState;
}
