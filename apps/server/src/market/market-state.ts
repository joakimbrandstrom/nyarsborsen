import type { DatabaseSync } from "node:sqlite";
import type { PartyState } from "../db/repository.js";

export type ActiveActivity = {
  id: string;
  name: string;
  startedAt: string;
  resultState: "announced" | "settled" | "cancelled";
};

export type EffectiveMarketState = {
  storedState: PartyState;
  /** Public effective state, including an active activity's enforced halt. */
  state: PartyState;
  tradingOpen: boolean;
  manualHalt: boolean;
  activityHalt: boolean;
  canReopen: boolean;
  activeActivity: ActiveActivity | null;
};

export function readActiveActivity(
  db: DatabaseSync,
  partyId: string,
): ActiveActivity | undefined {
  return db
    .prepare(
      `SELECT id, name, started_at AS startedAt, state AS resultState
       FROM games
       WHERE party_id = ?
         AND started_at IS NOT NULL
         AND closed_at IS NULL
         AND state != 'cancelled'
       ORDER BY started_at, id
       LIMIT 1`,
    )
    .get(partyId) as ActiveActivity | undefined;
}

export function readEffectiveMarketState(
  db: DatabaseSync,
  partyId: string,
  storedState: PartyState,
): EffectiveMarketState {
  const active = readActiveActivity(db, partyId);
  const activityHalt =
    active !== undefined &&
    (storedState === "open" || storedState === "halted");
  const state: PartyState =
    storedState === "open" && active ? "halted" : storedState;
  return {
    storedState,
    state,
    tradingOpen: storedState === "open" && !active,
    manualHalt: storedState === "halted",
    activityHalt,
    canReopen: storedState === "halted" && !active,
    activeActivity: activityHalt && active ? active : null,
  };
}

export function readPartyMarketState(
  db: DatabaseSync,
  partyId: string,
): EffectiveMarketState | undefined {
  const party = db
    .prepare("SELECT state FROM parties WHERE id = ?")
    .get(partyId) as { state: PartyState } | undefined;
  return party ? readEffectiveMarketState(db, partyId, party.state) : undefined;
}
