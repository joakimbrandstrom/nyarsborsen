import {
  calculateQuote,
  isActivityDifficulty,
  type ActivityDifficulty,
} from "@nyarsborsen/shared";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.js";
import { MarketError, readMarketRules } from "./rules.js";

type QuoteImpact = { companyId: string; impactBps: number };

export type QuoteChange = {
  companyId: string;
  beforeQuote: number;
  quote: number;
};

export type QuoteEventCommand = {
  idempotencyKey: string;
  reason: string;
  changes: readonly QuoteImpact[];
  expectedRevision?: number;
  difficulty?: ActivityDifficulty;
} & (
  | { kind: "game" | "mission" | "optional"; sourceId: string }
  | { kind: "correction"; sourceId?: string }
);

export interface QuoteEvent {
  id: string;
  revision: number;
  kind: QuoteEventCommand["kind"];
  reason: string;
  createdAt: string;
  changes: QuoteChange[];
}

type PartyRow = { state: string; revision: number; rulesJson: string };
type EventRow = Omit<QuoteEvent, "changes"> & { requestJson: string | null };

function requireActiveParty(db: DatabaseSync, partyId: string): PartyRow {
  const party = db
    .prepare(
      "SELECT state, revision, rules_json AS rulesJson FROM parties WHERE id = ?",
    )
    .get(partyId) as PartyRow | undefined;
  if (!party) throw new MarketError("party_missing");
  if (party.state !== "open" && party.state !== "halted") {
    throw new MarketError("market_inactive");
  }
  return party;
}

function readQuoteChanges(
  db: DatabaseSync,
  partyId: string,
  changes: readonly QuoteImpact[],
  rulesJson: string,
): QuoteChange[] {
  const rules = readMarketRules(rulesJson);
  const company = db.prepare(
    "SELECT quote FROM companies WHERE party_id = ? AND id = ?",
  );
  return changes.map(({ companyId, impactBps }) => {
    const currentQuote = company.get(partyId, companyId)?.quote;
    if (typeof currentQuote !== "number")
      throw new MarketError("company_missing");
    return {
      companyId,
      beforeQuote: currentQuote,
      quote: calculateQuote(currentQuote, impactBps, rules),
    };
  });
}

function validateImpacts(changes: readonly QuoteImpact[]) {
  if (
    changes.length === 0 ||
    new Set(changes.map(({ companyId }) => companyId)).size !== changes.length
  ) {
    throw new MarketError("invalid_event");
  }
}

export function previewQuoteChanges(
  db: DatabaseSync,
  partyId: string,
  changes: readonly QuoteImpact[],
): { revision: number; changes: QuoteChange[] } {
  validateImpacts(changes);
  const party = requireActiveParty(db, partyId);
  return {
    revision: party.revision,
    changes: readQuoteChanges(db, partyId, changes, party.rulesJson),
  };
}

function checkSource(
  db: DatabaseSync,
  partyId: string,
  command: QuoteEventCommand,
) {
  switch (command.kind) {
    case "game":
      if (
        db
          .prepare("SELECT 1 FROM games WHERE party_id = ? AND id = ?")
          .get(partyId, command.sourceId)
      )
        return;
      break;
    case "mission":
      if (
        db
          .prepare("SELECT 1 FROM missions WHERE party_id = ? AND id = ?")
          .get(partyId, command.sourceId)
      )
        return;
      break;
    case "correction":
      if (!command.sourceId) return;
      if (
        db
          .prepare("SELECT 1 FROM market_events WHERE party_id = ? AND id = ?")
          .get(partyId, command.sourceId)
      )
        return;
      break;
    case "optional":
      if (
        db
          .prepare(
            "SELECT 1 FROM optional_events WHERE party_id = ? AND id = ?",
          )
          .get(partyId, command.sourceId)
      )
        return;
      break;
  }
  throw new MarketError("invalid_event");
}

export function applyQuoteEvent(
  db: DatabaseSync,
  partyId: string,
  command: QuoteEventCommand,
): QuoteEvent {
  return transaction(db, () =>
    applyQuoteEventInTransaction(db, partyId, command),
  );
}

/** For callers that settle a game or mission in the same writer transaction. */
export function applyQuoteEventInTransaction(
  db: DatabaseSync,
  partyId: string,
  command: QuoteEventCommand,
): QuoteEvent {
  if (!db.isTransaction) throw new Error("Quote events require a transaction");
  validateImpacts(command.changes);
  const reason = command.reason.trim();
  if (
    !reason ||
    reason.length > 240 ||
    !command.idempotencyKey.trim() ||
    command.idempotencyKey.length > 128 ||
    (command.difficulty !== undefined &&
      !isActivityDifficulty(command.difficulty))
  ) {
    throw new MarketError("invalid_event");
  }

  const request = JSON.stringify({
    kind: command.kind,
    sourceId: command.sourceId,
    reason,
    changes: command.changes.map(({ companyId, impactBps }) => [
      companyId,
      impactBps,
    ]),
    expectedRevision: command.expectedRevision,
    ...(command.difficulty === undefined
      ? {}
      : { difficulty: command.difficulty }),
  });

  const previous = db
    .prepare(
      `SELECT id, revision, kind, reason, created_at AS createdAt, request_json AS requestJson
     FROM market_events WHERE party_id = ? AND idempotency_key = ?`,
    )
    .get(partyId, command.idempotencyKey) as EventRow | undefined;
  if (previous) {
    const { requestJson, ...event } = previous;
    if (requestJson !== request) throw new MarketError("request_conflict");
    const changes = db
      .prepare(
        `SELECT company_id AS companyId, before_quote AS beforeQuote, quote FROM price_points
       WHERE party_id = ? AND event_id = ? ORDER BY rowid`,
      )
      .all(partyId, event.id) as QuoteChange[];
    return { ...event, changes };
  }

  const party = requireActiveParty(db, partyId);
  if (
    command.expectedRevision !== undefined &&
    party.revision !== command.expectedRevision
  ) {
    throw new MarketError("revision_conflict");
  }
  checkSource(db, partyId, command);

  const event: QuoteEvent = {
    id: randomUUID(),
    kind: command.kind,
    reason,
    revision: party.revision + 1,
    createdAt: new Date().toISOString(),
    changes: readQuoteChanges(db, partyId, command.changes, party.rulesJson),
  };

  db.prepare(
    `INSERT INTO market_events (party_id,id,revision,kind,reason,idempotency_key,game_id,mission_id,optional_event_id,created_at,request_json)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    partyId,
    event.id,
    event.revision,
    event.kind,
    event.reason,
    command.idempotencyKey,
    command.kind === "game" ? command.sourceId : null,
    command.kind === "mission" ? command.sourceId : null,
    command.kind === "optional" ? command.sourceId : null,
    event.createdAt,
    request,
  );

  const updateCompany = db.prepare(
    "UPDATE companies SET quote = ?, quote_revision = ? WHERE party_id = ? AND id = ?",
  );
  const recordQuote = db.prepare(
    `INSERT INTO price_points (party_id,company_id,revision,event_id,before_quote,quote,created_at)
     VALUES (?,?,?,?,?,?,?)`,
  );
  for (const change of event.changes) {
    updateCompany.run(change.quote, event.revision, partyId, change.companyId);
    recordQuote.run(
      partyId,
      change.companyId,
      event.revision,
      event.id,
      change.beforeQuote,
      change.quote,
      event.createdAt,
    );
  }
  db.prepare("UPDATE parties SET revision = ? WHERE id = ?").run(
    event.revision,
    partyId,
  );
  return event;
}
