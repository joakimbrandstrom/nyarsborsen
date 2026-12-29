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
import {
  applyQuoteEventInTransaction,
  previewQuoteChanges,
  type QuoteEvent,
} from "./events.js";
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

export type GameRecord = {
  id: string;
  name: string;
  state: "announced" | "settled" | "cancelled";
  createdAt: string;
  settledAt: string | null;
};

const gameFields =
  "id, name, state, created_at AS createdAt, settled_at AS settledAt";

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
    .get(partyId, gameId) as GameRecord | undefined;
  if (!game)
    throw new LobbyError(404, "game_missing", "Aktiviteten finns inte.");
  return game;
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

function requireHalted(state: string): void {
  if (state !== "halted") {
    throw new LobbyError(
      409,
      "market_not_halted",
      "Pausa handeln innan du hanterar resultatet.",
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
  return db
    .prepare(
      `SELECT ${gameFields} FROM games WHERE party_id = ? ORDER BY created_at, id`,
    )
    .all(partyId) as GameRecord[];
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
    const previous = db
      .prepare(
        `SELECT ${gameFields} FROM games WHERE party_id = ? AND creation_key = ?`,
      )
      .get(partyId, key) as GameRecord | undefined;
    if (previous) {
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
      createdAt: new Date().toISOString(),
      settledAt: null,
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
  requireHalted(party.state);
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
      requireHalted(party.state);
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
