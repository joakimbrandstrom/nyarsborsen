import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.js";
import { LobbyError } from "../lobby/errors.js";
import { requireFields, requireName } from "../lobby/validation.js";
import { applyQuoteEventInTransaction, previewQuoteChanges } from "./events.js";
import { readPartyMarketState } from "./market-state.js";
import { requireMarketKey } from "./status.js";

function requireHalt(db: DatabaseSync, partyId: string): void {
  if (readPartyMarketState(db, partyId)?.state !== "halted") {
    throw new LobbyError(
      409,
      "market_not_halted",
      "Pausa handeln innan du rättar en kurs.",
    );
  }
}

function readCorrection(input: unknown) {
  const { reason, sourceId, changes, expectedRevision, idempotencyKey } =
    requireFields(input);
  if (
    !Array.isArray(changes) ||
    changes.length === 0 ||
    (sourceId !== undefined && typeof sourceId !== "string")
  ) {
    throw new LobbyError(
      400,
      "invalid_correction",
      "Ange minst ett bolag och en rättelse.",
    );
  }
  const parsed = changes.map((item: unknown) => {
    const { companyId, impactBps } = requireFields(item);
    if (
      typeof companyId !== "string" ||
      typeof impactBps !== "number" ||
      !Number.isSafeInteger(impactBps)
    ) {
      throw new LobbyError(
        400,
        "invalid_correction",
        "Ange ett bolag och en giltig kursändring.",
      );
    }
    return { companyId, impactBps };
  });
  return {
    reason: requireName(reason, 240, "Anledningen"),
    sourceId,
    changes: parsed,
    expectedRevision,
    idempotencyKey,
  };
}

export function previewCorrection(
  db: DatabaseSync,
  partyId: string,
  input: unknown,
) {
  const { changes, reason, sourceId } = readCorrection(input);
  requireHalt(db, partyId);
  if (
    sourceId &&
    !db
      .prepare("SELECT 1 FROM market_events WHERE party_id = ? AND id = ?")
      .get(partyId, sourceId)
  ) {
    throw new LobbyError(
      404,
      "event_missing",
      "Händelsen som ska rättas finns inte.",
    );
  }
  return { reason, ...previewQuoteChanges(db, partyId, changes) };
}

export function settleCorrection(
  db: DatabaseSync,
  partyId: string,
  input: unknown,
) {
  const { changes, reason, sourceId, expectedRevision, idempotencyKey } =
    readCorrection(input);
  if (
    typeof expectedRevision !== "number" ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0
  ) {
    throw new LobbyError(
      400,
      "invalid_revision",
      "Förhandsgranska rättelsen före bekräftelse.",
    );
  }
  const key = `correction:${requireMarketKey(idempotencyKey)}`;
  return transaction(db, () => {
    const previous = db
      .prepare(
        "SELECT 1 FROM market_events WHERE party_id = ? AND idempotency_key = ?",
      )
      .get(partyId, key);
    if (!previous) requireHalt(db, partyId);
    return applyQuoteEventInTransaction(db, partyId, {
      kind: "correction",
      idempotencyKey: key,
      sourceId,
      reason,
      changes,
      expectedRevision,
    });
  });
}
