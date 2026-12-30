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

export interface PublicParty {
  id: string;
  name: string;
  state: "lobby" | "open" | "halted" | "closed" | "archived";
  rosterLocked: boolean;
  revision: number;
  joinCode: string;
  joinUrl: string;
  marketRules: MarketRules;
  companies: PublicCompany[];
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
}

export interface LobbyErrorResponse {
  error: string;
  message: string;
}
