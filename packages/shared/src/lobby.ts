import type { PartySettings, PartyTemplateRef } from "./content.js";
import type { MarketRules } from "./market-rules.js";

export interface PublicCompany {
  id: string;
  name: string;
  /** Public display name of the participant who is CEO of this company. */
  ceoName: string;
  initialQuote: number;
  quote: number;
  quoteRevision: number;
}

export type PublicPartyState =
  "lobby" | "open" | "halted" | "closed" | "archived";

export interface ActiveActivitySummary {
  id: string;
  name: string;
  startedAt: string;
  resultState: "announced" | "settled" | "cancelled";
}

export interface MarketStatusSummary {
  state: PublicPartyState;
  tradingOpen: boolean;
  manualHalt: boolean;
  activityHalt: boolean;
  canReopen: boolean;
  activeActivity: ActiveActivitySummary | null;
}

export interface PublicPartyMusic {
  invitationUrl: string;
}

export interface HostPartyMusic {
  enabled: boolean;
  invitationUrl: string | null;
}

export interface PublicParty {
  id: string;
  name: string;
  /** Effective public market state, including an active activity halt. */
  state: PublicPartyState;
  rosterLocked: boolean;
  revision: number;
  joinCode: string;
  joinUrl: string;
  marketRules: MarketRules;
  companies: PublicCompany[];
  marketStatus: MarketStatusSummary;
  /** Visible Spotify Jam invitation, or null when absent, hidden or disabled. */
  music: PublicPartyMusic | null;
}

export interface NextGameLink {
  partyId: string;
  name: string;
  joinCode: string;
  joinUrl: string;
  state: PublicParty["state"];
}

export interface HostNextGameLink extends NextGameLink {
  visible: boolean;
}

export interface LobbyPlayer {
  party: PublicParty;
  player: { id: string; name: string; company: PublicCompany };
}

export interface LobbyHost {
  party: PublicParty;
  participants: { id: string; name: string; companyName: string | null }[];
  settings: PartySettings;
  template: PartyTemplateRef | null;
  nextGame: HostNextGameLink | null;
  music: HostPartyMusic;
}

export interface LobbyErrorResponse {
  error: string;
  message: string;
}
