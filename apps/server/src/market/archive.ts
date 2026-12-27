import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.js";
import type { PartyRepository } from "../db/repository.js";
import { LobbyError } from "../lobby/errors.js";
import { requireFields } from "../lobby/validation.js";
import { requireMarketKey } from "./status.js";

type ArchiveReceipt = { state: "archived"; revision: number };

export function archiveParty(
  db: DatabaseSync,
  scoped: PartyRepository,
  input: unknown,
): ArchiveReceipt {
  const { expectedRevision, idempotencyKey } = requireFields(input);
  if (
    typeof expectedRevision !== "number" ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0
  ) {
    throw new LobbyError(
      400,
      "invalid_revision",
      "Bekräftelsen saknar en giltig börsrevision.",
    );
  }
  const key = `archive:${requireMarketKey(idempotencyKey)}`;

  return transaction(db, () => {
    const party = scoped.getParty();
    if (!party)
      throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");

    const previous = db
      .prepare(
        "SELECT revision FROM market_events WHERE party_id = ? AND idempotency_key = ?",
      )
      .get(party.id, key) as { revision: number } | undefined;
    if (previous) {
      if (previous.revision === expectedRevision + 1) {
        return { state: "archived", revision: previous.revision };
      }
      throw new LobbyError(
        409,
        "request_conflict",
        "Bekräftelsekoden har redan använts.",
      );
    }
    if (party.state !== "closed") {
      throw new LobbyError(
        409,
        "archive_unavailable",
        "Stäng börsen innan du arkiverar sällskapet.",
      );
    }
    if (party.revision !== expectedRevision) {
      throw new LobbyError(
        409,
        "stale_market_revision",
        "Börsläget har ändrats. Kontrollera läget innan du arkiverar.",
      );
    }

    const revision = party.revision + 1;
    const createdAt = new Date().toISOString();
    db.prepare(
      "UPDATE parties SET state = 'archived', revision = ? WHERE id = ?",
    ).run(revision, party.id);
    db.prepare(
      `INSERT INTO market_events (party_id,id,revision,kind,reason,idempotency_key,created_at,request_json)
       VALUES (?,?,?,'status',?,?,?,?)`,
    ).run(
      party.id,
      randomUUID(),
      revision,
      "Sällskapet har arkiverats.",
      key,
      createdAt,
      JSON.stringify({ expectedRevision }),
    );

    return { state: "archived", revision };
  });
}
