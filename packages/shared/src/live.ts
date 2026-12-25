import type {
  HostMission,
  PlayerMissions,
  RevealedMission,
} from "./missions.js";
import type { LobbyHost, LobbyPlayer, PublicParty } from "./lobby.js";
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
  netValue: string;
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
