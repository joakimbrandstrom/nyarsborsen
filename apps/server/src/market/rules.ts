import {
  DEFAULT_MARKET_RULES,
  validateMarketRules,
  type MarketRules,
} from "@nyarsborsen/shared";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.js";

export type MarketErrorCode =
  | "party_missing"
  | "company_missing"
  | "market_inactive"
  | "invalid_event"
  | "revision_conflict"
  | "request_conflict"
  | "rules_locked";

export class MarketError extends Error {
  constructor(public readonly code: MarketErrorCode) {
    super(code);
    this.name = "MarketError";
  }
}

export function readMarketRules(rulesJson: string): MarketRules {
  if (rulesJson === "{}") return validateMarketRules(DEFAULT_MARKET_RULES);
  const parsed: unknown = JSON.parse(rulesJson);
  if (
    parsed &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    !Object.hasOwn(parsed, "dividendsEnabled")
  ) {
    return validateMarketRules({ ...parsed, dividendsEnabled: false });
  }
  return validateMarketRules(parsed);
}

export function configureMarketRules(
  db: DatabaseSync,
  partyId: string,
  input: unknown,
): MarketRules {
  const rules = validateMarketRules(input);

  return transaction(db, () => {
    const party = db
      .prepare("SELECT state FROM parties WHERE id = ?")
      .get(partyId);
    if (!party) throw new MarketError("party_missing");
    if (party.state !== "lobby") throw new MarketError("rules_locked");

    db.prepare(
      "UPDATE parties SET rules_json = ?, revision = revision + 1 WHERE id = ?",
    ).run(JSON.stringify(rules), partyId);

    // Prior to opening, these are starting balances and quotes with no trades.
    db.prepare(
      "UPDATE companies SET initial_quote = ?, quote = ? WHERE party_id = ?",
    ).run(rules.initialQuote, rules.initialQuote, partyId);
    db.prepare(
      "UPDATE price_points SET quote = ? WHERE party_id = ? AND revision = 0",
    ).run(rules.initialQuote, partyId);
    db.prepare(
      "UPDATE cash_entries SET delta = ? WHERE party_id = ? AND kind = 'starting_cash'",
    ).run(rules.initialCash, partyId);

    return rules;
  });
}
