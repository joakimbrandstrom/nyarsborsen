import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.js";
import { LobbyError } from "../lobby/errors.js";
import { requireFields, requireName } from "../lobby/validation.js";
import { openMarketIndex } from "./market-index.js";
import { readActiveActivity } from "./market-state.js";
import { readMarketRules } from "./rules.js";

export function requireMarketKey(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) {
    throw new LobbyError(400, "invalid_key", "Bekräftelsekoden är ogiltig.");
  }
  return value;
}

type MarketState = "open" | "halted";
type StatusReceipt = {
  id: string;
  state: MarketState;
  revision: number;
  reason: string;
  createdAt: string;
};
type StatusRow = Omit<StatusReceipt, "state"> & { requestJson: string };

export function changeMarketStatus(
  db: DatabaseSync,
  partyId: string,
  input: unknown,
): StatusReceipt {
  const { state, reason, idempotencyKey } = requireFields(input);
  if (state !== "open" && state !== "halted") {
    throw new LobbyError(
      400,
      "invalid_market_state",
      "Välj om handeln ska öppnas eller pausas.",
    );
  }
  const note =
    reason === undefined
      ? state === "halted"
        ? "Handeln är pausad."
        : "Handeln är öppen."
      : requireName(reason, 240, "Anledningen");
  const key = `status:${requireMarketKey(idempotencyKey)}`;
  const request = JSON.stringify({ state, reason: note });

  return transaction(db, () => {
    const previous = db
      .prepare(
        `SELECT id, revision, reason, created_at AS createdAt, request_json AS requestJson
       FROM market_events WHERE party_id = ? AND idempotency_key = ?`,
      )
      .get(partyId, key) as StatusRow | undefined;
    if (previous) {
      const { requestJson, ...receipt } = previous;
      if (requestJson !== request) {
        throw new LobbyError(
          409,
          "request_conflict",
          "Bekräftelsekoden har redan använts.",
        );
      }
      return { ...receipt, state };
    }

    const party = db
      .prepare("SELECT state, revision, rules_json FROM parties WHERE id = ?")
      .get(partyId);
    if (!party)
      throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");

    const activeActivity =
      state === "open" ? readActiveActivity(db, partyId) : undefined;
    if (activeActivity) {
      throw new LobbyError(
        409,
        "activity_active",
        `Handeln kan inte öppnas medan aktiviteten "${activeActivity.name}" pågår. Avsluta eller avbryt aktiviteten först.`,
      );
    }

    const allowed =
      state === "open"
        ? party.state === "lobby" || party.state === "halted"
        : party.state === "open";
    if (!allowed) {
      throw new LobbyError(
        409,
        "invalid_market_transition",
        "Handeln kan inte ändras från det aktuella läget.",
      );
    }
    if (
      party.state === "lobby" &&
      !db
        .prepare("SELECT 1 FROM participants WHERE party_id = ? LIMIT 1")
        .get(partyId)
    ) {
      throw new LobbyError(
        409,
        "roster_empty",
        "Minst en deltagare måste gå med innan handeln öppnar.",
      );
    }

    const receipt: StatusReceipt = {
      id: randomUUID(),
      state,
      revision: Number(party.revision) + 1,
      reason: note,
      createdAt: new Date().toISOString(),
    };
    if (party.state === "lobby") {
      const lockedRules = readMarketRules(String(party.rules_json));
      db.prepare("UPDATE parties SET rules_json = ? WHERE id = ?").run(
        JSON.stringify(lockedRules),
        partyId,
      );
      openMarketIndex(db, partyId, receipt.revision, receipt.createdAt);
    }
    db.prepare(
      "UPDATE parties SET state = ?, revision = ?, roster_locked = 1 WHERE id = ?",
    ).run(state, receipt.revision, partyId);
    db.prepare(
      `INSERT INTO market_events (party_id,id,revision,kind,reason,idempotency_key,created_at,request_json)
       VALUES (?,?,?,'status',?,?,?,?)`,
    ).run(
      partyId,
      receipt.id,
      receipt.revision,
      note,
      key,
      receipt.createdAt,
      request,
    );

    return receipt;
  });
}
