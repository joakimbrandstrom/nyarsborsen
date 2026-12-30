import {
  DEFAULT_ACTIVITY_DIFFICULTY,
  isActivityDifficulty,
  scaledImpactBps,
  type ActivityDifficulty,
  type MarketRules,
} from "@nyarsborsen/shared";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.js";
import { createRepository } from "../db/repository.js";
import { LobbyError } from "../lobby/errors.js";
import { requireFields, requireName } from "../lobby/validation.js";
import { optionalRevision } from "./command-helpers.js";
import {
  applyQuoteEventInTransaction,
  previewQuoteChanges,
  type QuoteEvent,
} from "./events.js";
import { readActiveActivity, readPartyMarketState } from "./market-state.js";
import { readMarketRules } from "./rules.js";

const rankedOutcomes = [
  "first",
  "second",
  "last",
  "duel",
  "personal_record",
] as const;
type RankedOutcome = (typeof rankedOutcomes)[number];

type Outcome = { companyId: string } & (
  { outcome: RankedOutcome } | { outcome: "custom"; impactBps: number }
);

export type GameActivityState =
  "announced" | "active" | "settled" | "closed" | "cancelled";

type GameRow = {
  id: string;
  name: string;
  state: "announced" | "settled" | "cancelled";
  createdAt: string;
  startedAt: string | null;
  settledAt: string | null;
  closedAt: string | null;
  cancelledAt: string | null;
};

export type GameRecord = GameRow & { activityState: GameActivityState };

const gameFields = `id, name, state, created_at AS createdAt,
  started_at AS startedAt, settled_at AS settledAt,
  closed_at AS closedAt, cancelled_at AS cancelledAt`;

function activityStateFor(row: GameRow): GameActivityState {
  if (row.state === "cancelled") return "cancelled";
  if (row.closedAt !== null) return "closed";
  if (row.startedAt !== null) return "active";
  return row.state === "settled" ? "settled" : "announced";
}

function toGameRecord(row: GameRow): GameRecord {
  return { ...row, activityState: activityStateFor(row) };
}

function closeActivityReason(partyState: string, activityName: string): string {
  if (partyState === "open") {
    return `Aktiviteten ${activityName} avslutades. Handeln är öppen igen.`;
  }
  if (partyState === "halted") {
    return `Aktiviteten ${activityName} avslutades. Handeln förblir pausad.`;
  }
  return `Aktiviteten ${activityName} avslutades.`;
}

function cancelActivityReason(
  wasActive: boolean,
  partyState: string,
  activityName: string,
): string {
  if (wasActive && partyState === "open") {
    return `Aktiviteten ${activityName} avbröts. Handeln är öppen igen.`;
  }
  if (wasActive && partyState === "halted") {
    return `Aktiviteten ${activityName} avbröts. Handeln förblir pausad.`;
  }
  return `Aktiviteten ${activityName} ställdes in.`;
}

function getParty(db: DatabaseSync, partyId: string) {
  const party = createRepository(db).forParty(partyId).getParty();
  if (!party)
    throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");
  return party;
}

function getGame(
  db: DatabaseSync,
  partyId: string,
  gameId: string,
): GameRecord {
  const game = db
    .prepare(`SELECT ${gameFields} FROM games WHERE party_id = ? AND id = ?`)
    .get(partyId, gameId) as GameRow | undefined;
  if (!game)
    throw new LobbyError(404, "game_missing", "Aktiviteten finns inte.");
  return toGameRecord(game);
}

function requireRequestKey(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new LobbyError(
      400,
      "invalid_request_key",
      "Bekräftelsen saknar en giltig kod.",
    );
  }
  return value;
}

function requireDifficulty(value: unknown): ActivityDifficulty | undefined {
  if (value === undefined) return undefined;
  if (!isActivityDifficulty(value)) {
    throw new LobbyError(
      400,
      "invalid_difficulty",
      "Välj en giltig svårighetsgrad för aktiviteten.",
    );
  }
  return value;
}

function requireRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new LobbyError(
      400,
      "invalid_revision",
      "Förhandsgranska resultatet innan du bekräftar.",
    );
  }
  return value;
}

function requireOutcomes(value: unknown): Outcome[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new LobbyError(400, "invalid_outcomes", "Ange minst ett resultat.");
  }
  const outcomes = Array.from(value, (item): Outcome => {
    const { companyId, outcome, impactBps } = requireFields(item);
    if (
      typeof companyId !== "string" ||
      !companyId.trim() ||
      companyId.length > 128
    ) {
      throw new LobbyError(
        400,
        "invalid_outcomes",
        "Välj bolag för varje resultat.",
      );
    }
    if (
      outcome === "custom" &&
      typeof impactBps === "number" &&
      Number.isSafeInteger(impactBps)
    ) {
      return { companyId, outcome, impactBps };
    }
    const rank = rankedOutcomes.find((candidate) => candidate === outcome);
    if (rank && impactBps === undefined) return { companyId, outcome: rank };
    throw new LobbyError(
      400,
      "invalid_outcomes",
      "Välj ett giltigt resultat för varje bolag.",
    );
  });
  if (
    new Set(outcomes.map(({ companyId }) => companyId)).size !== outcomes.length
  ) {
    throw new LobbyError(
      400,
      "invalid_outcomes",
      "Varje bolag får bara ha ett resultat per aktivitet.",
    );
  }
  return outcomes;
}

type ResolvedImpact = {
  companyId: string;
  outcome: Outcome["outcome"];
  impactBps: number;
};

function impactWithinBounds(impactBps: number, rules: MarketRules): boolean {
  return impactBps >= rules.minImpactBps && impactBps <= rules.maxImpactBps;
}

function quoteImpacts(
  rules: MarketRules,
  outcomes: readonly Outcome[],
  difficulty?: ActivityDifficulty,
): ResolvedImpact[] {
  const resolvedDifficulty = difficulty ?? DEFAULT_ACTIVITY_DIFFICULTY;
  return outcomes.map((entry) => {
    if (entry.outcome === "last" && !rules.lastPlacePenalty) {
      throw new LobbyError(
        400,
        "last_place_disabled",
        "Sistaplatsavdrag är avstängt för sällskapet.",
      );
    }

    if (entry.outcome === "custom") {
      if (!impactWithinBounds(entry.impactBps, rules)) {
        throw new LobbyError(
          400,
          "invalid_outcomes",
          "Kursändringen ligger utanför sällskapets gränser.",
        );
      }
      return {
        companyId: entry.companyId,
        outcome: entry.outcome,
        impactBps: entry.impactBps,
      };
    }

    const configuredImpactBps = rules.impacts[entry.outcome];
    const impactBps = scaledImpactBps(configuredImpactBps, resolvedDifficulty);
    if (
      !impactWithinBounds(configuredImpactBps, rules) ||
      !impactWithinBounds(impactBps, rules)
    ) {
      throw new LobbyError(
        400,
        "invalid_outcomes",
        "Kursändringen ligger utanför sällskapets gränser.",
      );
    }
    return {
      companyId: entry.companyId,
      outcome: entry.outcome,
      impactBps,
    };
  });
}

function requireUnsettled(game: GameRecord): void {
  if (game.state !== "announced") {
    throw new LobbyError(
      409,
      "game_not_announced",
      "Aktiviteten kan inte längre få nya resultat.",
    );
  }
}

function requireHalted(db: DatabaseSync, partyId: string): void {
  const market = readPartyMarketState(db, partyId);
  if (!market) {
    throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");
  }
  if (market.state !== "halted") {
    throw new LobbyError(
      409,
      "market_not_halted",
      market.activityHalt
        ? "Handel pausad – aktivitet pågår."
        : "Pausa handeln innan du hanterar resultatet.",
    );
  }
}

function requireGameRetry(
  db: DatabaseSync,
  partyId: string,
  gameId: string,
  key: string,
  outcomes: readonly Outcome[],
): void {
  const previous = db
    .prepare(
      "SELECT idempotency_key FROM market_events WHERE party_id = ? AND kind = 'game' AND game_id = ?",
    )
    .get(partyId, gameId);

  if (previous?.idempotency_key !== key) {
    throw new LobbyError(
      409,
      "game_already_settled",
      "Aktivitetens resultat är redan fastställda.",
    );
  }

  const stored = db
    .prepare(
      "SELECT company_id AS companyId, outcome FROM game_results WHERE party_id = ? AND game_id = ?",
    )
    .all(partyId, gameId);
  const storedOutcomes = new Map(
    stored.map(({ companyId, outcome }) => [companyId, outcome]),
  );
  if (
    stored.length !== outcomes.length ||
    outcomes.some(
      ({ companyId, outcome }) => storedOutcomes.get(companyId) !== outcome,
    )
  ) {
    throw new LobbyError(
      409,
      "request_conflict",
      "Bekräftelsekoden har redan använts för andra resultat.",
    );
  }
}

export function listGames(db: DatabaseSync, partyId: string): GameRecord[] {
  getParty(db, partyId);
  return (
    db
      .prepare(
        `SELECT ${gameFields} FROM games WHERE party_id = ? ORDER BY created_at, id`,
      )
      .all(partyId) as GameRow[]
  ).map(toGameRecord);
}

export function createGame(
  db: DatabaseSync,
  partyId: string,
  input: unknown,
): GameRecord {
  const { name: suppliedName, idempotencyKey } = requireFields(input);
  const name = requireName(suppliedName, 100, "Aktivitetens namn");
  const key = requireRequestKey(idempotencyKey);

  return transaction(db, () => {
    const party = getParty(db, partyId);
    const previousRow = db
      .prepare(
        `SELECT ${gameFields} FROM games WHERE party_id = ? AND creation_key = ?`,
      )
      .get(partyId, key) as GameRow | undefined;
    if (previousRow) {
      const previous = toGameRecord(previousRow);
      if (previous.name !== name) {
        throw new LobbyError(
          409,
          "request_conflict",
          "Bekräftelsekoden har redan använts för en annan aktivitet.",
        );
      }
      return previous;
    }
    if (party.state === "closed" || party.state === "archived") {
      throw new LobbyError(
        409,
        "market_closed",
        "Börsen är stängd för nya aktiviteter.",
      );
    }
    const game: GameRecord = {
      id: randomUUID(),
      name,
      state: "announced",
      activityState: "announced",
      createdAt: new Date().toISOString(),
      startedAt: null,
      settledAt: null,
      closedAt: null,
      cancelledAt: null,
    };
    db.prepare(
      `INSERT INTO games (party_id,id,name,created_at,creation_key) VALUES (?,?,?,?,?)`,
    ).run(partyId, game.id, game.name, game.createdAt, key);
    db.prepare("UPDATE parties SET revision = revision + 1 WHERE id = ?").run(
      partyId,
    );
    return game;
  });
}

function readActivityAction(input: unknown) {
  const body = requireFields(input);
  return {
    key: requireRequestKey(body.idempotencyKey),
    expectedRevision: optionalRevision(body.expectedRevision),
  };
}

function activityRequest(
  action: "start" | "close" | "cancel",
  gameId: string,
  expectedRevision: number | undefined,
) {
  return JSON.stringify({
    action,
    gameId,
    ...(expectedRevision === undefined ? {} : { expectedRevision }),
  });
}

function requireActionRevision(
  party: { revision: number },
  expectedRevision: number | undefined,
) {
  if (expectedRevision !== undefined && party.revision !== expectedRevision) {
    throw new LobbyError(
      409,
      "stale_market_revision",
      "Börsläget har ändrats. Försök igen.",
    );
  }
}

function replayActivityAction(
  db: DatabaseSync,
  partyId: string,
  gameId: string,
  column: "start_key" | "close_key" | "cancel_key",
  requestColumn:
    "start_request_json" | "close_request_json" | "cancel_request_json",
  key: string,
  request: string,
): GameRecord | undefined {
  const row = db
    .prepare(
      `SELECT ${gameFields}, ${requestColumn} AS requestJson
       FROM games WHERE party_id = ? AND ${column} = ?`,
    )
    .get(partyId, key) as
    (GameRow & { requestJson: string | null }) | undefined;
  if (!row) return;
  if (row.id !== gameId || row.requestJson !== request) {
    throw new LobbyError(
      409,
      "request_conflict",
      "Bekräftelsekoden har redan använts.",
    );
  }
  return toGameRecord({
    id: row.id,
    name: row.name,
    state: row.state,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    settledAt: row.settledAt,
    closedAt: row.closedAt,
    cancelledAt: row.cancelledAt,
  });
}

function recordActivityEvent(
  db: DatabaseSync,
  partyId: string,
  revision: number,
  reason: string,
  eventKey: string,
  request: string,
  createdAt: string,
) {
  db.prepare(
    `INSERT INTO market_events
       (party_id,id,revision,kind,reason,idempotency_key,created_at,request_json)
     VALUES (?,?,?,'status',?,?,?,?)`,
  ).run(partyId, randomUUID(), revision, reason, eventKey, createdAt, request);
  db.prepare("UPDATE parties SET revision = ? WHERE id = ?").run(
    revision,
    partyId,
  );
}

export function startGame(
  db: DatabaseSync,
  partyId: string,
  gameId: string,
  input: unknown,
): GameRecord {
  const { key, expectedRevision } = readActivityAction(input);
  const request = activityRequest("start", gameId, expectedRevision);
  return transaction(db, () => {
    const game = getGame(db, partyId, gameId);
    const party = getParty(db, partyId);
    const replay = replayActivityAction(
      db,
      partyId,
      gameId,
      "start_key",
      "start_request_json",
      key,
      request,
    );
    if (replay) return replay;
    requireActionRevision(party, expectedRevision);
    if (party.state === "lobby") {
      throw new LobbyError(
        409,
        "activity_unavailable",
        "Öppna handeln innan du startar en aktivitet.",
      );
    }
    if (party.state === "closed" || party.state === "archived") {
      throw new LobbyError(
        409,
        "market_closed",
        "Börsen är stängd för aktiviteter.",
      );
    }
    if (game.startedAt !== null) {
      throw new LobbyError(
        409,
        "activity_already_started",
        "Aktiviteten har redan startats.",
      );
    }
    if (game.state !== "announced") {
      throw new LobbyError(
        409,
        "game_not_announced",
        "Aktiviteten kan inte startas i sitt nuvarande läge.",
      );
    }
    const active = readActiveActivity(db, partyId);
    if (active) {
      throw new LobbyError(
        409,
        "activity_active",
        `En annan aktivitet pågår redan: ${active.name}.`,
      );
    }
    const now = new Date().toISOString();
    const revision = party.revision + 1;
    const reason =
      party.state === "open"
        ? `Aktiviteten ${game.name} startade. Handeln pausades.`
        : `Aktiviteten ${game.name} startade. Handeln är redan pausad.`;
    db.prepare(
      `UPDATE games
       SET started_at = ?, start_key = ?, start_request_json = ?
       WHERE party_id = ? AND id = ?`,
    ).run(now, key, request, partyId, gameId);
    recordActivityEvent(
      db,
      partyId,
      revision,
      reason,
      `activity:start:${gameId}:${key}`,
      request,
      now,
    );
    return getGame(db, partyId, gameId);
  });
}

export function closeGame(
  db: DatabaseSync,
  partyId: string,
  gameId: string,
  input: unknown,
): GameRecord {
  const { key, expectedRevision } = readActivityAction(input);
  const request = activityRequest("close", gameId, expectedRevision);
  return transaction(db, () => {
    const game = getGame(db, partyId, gameId);
    const party = getParty(db, partyId);
    const replay = replayActivityAction(
      db,
      partyId,
      gameId,
      "close_key",
      "close_request_json",
      key,
      request,
    );
    if (replay) return replay;
    requireActionRevision(party, expectedRevision);
    if (game.closedAt !== null) {
      throw new LobbyError(
        409,
        "activity_already_closed",
        "Aktiviteten är redan avslutad.",
      );
    }
    if (game.state === "cancelled") {
      throw new LobbyError(
        409,
        "activity_already_cancelled",
        "Aktiviteten är redan inställd.",
      );
    }
    if (game.startedAt === null) {
      throw new LobbyError(
        409,
        "activity_not_started",
        "Aktiviteten har inte startats.",
      );
    }
    if (game.state === "announced") {
      throw new LobbyError(
        409,
        "activity_results_pending",
        "Fastställ resultatet eller avbryt aktiviteten innan den avslutas.",
      );
    }
    const now = new Date().toISOString();
    const revision = party.revision + 1;
    db.prepare(
      `UPDATE games
       SET closed_at = ?, close_key = ?, close_request_json = ?
       WHERE party_id = ? AND id = ?`,
    ).run(now, key, request, partyId, gameId);
    const reason = closeActivityReason(party.state, game.name);
    recordActivityEvent(
      db,
      partyId,
      revision,
      reason,
      `activity:close:${gameId}:${key}`,
      request,
      now,
    );
    return getGame(db, partyId, gameId);
  });
}

export function cancelGame(
  db: DatabaseSync,
  partyId: string,
  gameId: string,
  input: unknown,
): GameRecord {
  const { key, expectedRevision } = readActivityAction(input);
  const request = activityRequest("cancel", gameId, expectedRevision);
  return transaction(db, () => {
    const game = getGame(db, partyId, gameId);
    const party = getParty(db, partyId);
    const replay = replayActivityAction(
      db,
      partyId,
      gameId,
      "cancel_key",
      "cancel_request_json",
      key,
      request,
    );
    if (replay) return replay;
    requireActionRevision(party, expectedRevision);
    if (game.state === "cancelled") {
      throw new LobbyError(
        409,
        "activity_already_cancelled",
        "Aktiviteten är redan inställd.",
      );
    }
    if (game.closedAt !== null) {
      throw new LobbyError(
        409,
        "activity_already_closed",
        "Aktiviteten är redan avslutad.",
      );
    }
    if (game.state === "settled") {
      throw new LobbyError(
        409,
        "activity_already_settled",
        "Aktiviteten har redan fastställt resultat. Avsluta aktiviteten i stället.",
      );
    }
    const wasActive = game.startedAt !== null && game.closedAt === null;
    const now = new Date().toISOString();
    const revision = party.revision + 1;
    db.prepare(
      `UPDATE games
       SET state = 'cancelled', cancelled_at = ?, cancel_key = ?, cancel_request_json = ?
       WHERE party_id = ? AND id = ?`,
    ).run(now, key, request, partyId, gameId);
    const reason = cancelActivityReason(wasActive, party.state, game.name);
    recordActivityEvent(
      db,
      partyId,
      revision,
      reason,
      `activity:cancel:${gameId}:${key}`,
      request,
      now,
    );
    return getGame(db, partyId, gameId);
  });
}

export function previewGame(
  db: DatabaseSync,
  partyId: string,
  gameId: string,
  input: unknown,
) {
  const body = requireFields(input);
  const outcomes = requireOutcomes(body.outcomes);
  const difficulty = requireDifficulty(body.difficulty);
  requireUnsettled(getGame(db, partyId, gameId));
  const party = getParty(db, partyId);
  requireHalted(db, partyId);
  const impacts = quoteImpacts(
    readMarketRules(party.rulesJson),
    outcomes,
    difficulty,
  );
  const impactByCompany = new Map(
    impacts.map((impact) => [impact.companyId, impact]),
  );
  const { revision, changes } = previewQuoteChanges(db, partyId, impacts);
  return {
    revision,
    changes: changes.map((change) => {
      const impact = impactByCompany.get(change.companyId);
      if (!impact) throw new Error("Missing game impact for quote preview");
      return { ...change, ...impact };
    }),
  };
}

export function settleGame(
  db: DatabaseSync,
  partyId: string,
  gameId: string,
  input: unknown,
): QuoteEvent {
  const body = requireFields(input);
  const outcomes = requireOutcomes(body.outcomes);
  const difficulty = requireDifficulty(body.difficulty);
  const idempotencyKey = requireRequestKey(body.idempotencyKey);
  const expectedRevision = requireRevision(body.expectedRevision);

  return transaction(db, () => {
    const game = getGame(db, partyId, gameId);
    const party = getParty(db, partyId);
    const replay = game.state === "settled";
    if (replay) {
      requireGameRetry(db, partyId, gameId, idempotencyKey, outcomes);
    } else {
      requireUnsettled(game);
      requireHalted(db, partyId);
    }

    const impacts = quoteImpacts(
      readMarketRules(party.rulesJson),
      outcomes,
      difficulty,
    );
    const event = applyQuoteEventInTransaction(db, partyId, {
      kind: "game",
      sourceId: gameId,
      reason: `Resultat för ${game.name}`,
      changes: impacts,
      difficulty,
      expectedRevision,
      idempotencyKey,
    });
    if (replay) return event;

    const record = db.prepare(
      "INSERT INTO game_results (party_id,game_id,company_id,outcome) VALUES (?,?,?,?)",
    );
    for (const { companyId, outcome } of outcomes) {
      record.run(partyId, gameId, companyId, outcome);
    }
    db.prepare(
      "UPDATE games SET state = 'settled', settled_at = ? WHERE party_id = ? AND id = ?",
    ).run(event.createdAt, partyId, gameId);
    return event;
  });
}
