import type {
  HostMission,
  PlayerMissions,
  RevealedMission,
} from "./missions.js";
import type {
  LobbyHost,
  LobbyPlayer,
  PublicCompany,
  PublicParty,
} from "./lobby.js";
import type { Portfolio } from "./trading.js";

export interface RevisionNotice {
  revision: number;
}

export interface MarketNews {
  id: string;
  revision: number;
  kind: "status" | "game" | "mission" | "correction";
  reason: string;
  createdAt: string;
  changes: { companyId: string; beforeQuote: number; quote: number }[];
}

export interface MarketHistory {
  companyId: string;
  points: { revision: number; quote: number; createdAt: string }[];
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
  createdAt: string;
  settledAt: string | null;
}

export interface PublicSnapshot {
  party: PublicParty;
  news: MarketNews[];
  history: MarketHistory[];
  standings: Standing[];
  announcedGames: GameSummary[];
  revealedMissions: RevealedMission[];
  finalResults: FinalResults | null;
}

export interface PlayerSnapshot extends PublicSnapshot, PlayerMissions {
  player: LobbyPlayer["player"];
  portfolio: Portfolio;
}

export interface HostSnapshot extends PublicSnapshot {
  participants: LobbyHost["participants"];
  games: GameSummary[];
  missions: HostMission[];
}
