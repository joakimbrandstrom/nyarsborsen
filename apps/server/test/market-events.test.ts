import { DEFAULT_MARKET_RULES } from "@nyarsborsen/shared";
import { describe, expect, it } from "vitest";
import { openDatabase, transaction } from "../src/db/database.js";
import {
  applyQuoteEvent,
  applyQuoteEventInTransaction,
  previewQuoteChanges,
} from "../src/market/events.js";
import type { QuoteEventCommand } from "../src/market/events.js";
import { configureMarketRules } from "../src/market/rules.js";
import { fixtureCompanyId, fixtureParties, seedFixtures } from "./fixtures.js";

const partyId = fixtureParties.winter.id;
const adjustment: QuoteEventCommand = {
  kind: "correction",
  reason: "Rättelse av registrerat resultat",
  idempotencyKey: "adjustment-1",
  expectedRevision: 0,
  changes: [{ companyId: fixtureCompanyId, impactBps: 2000 }],
};

function setup(open = true) {
  const db = openDatabase(":memory:");
  seedFixtures(db);
  if (open)
    db.prepare("UPDATE parties SET state = 'open' WHERE id = ?").run(partyId);
  return db;
}

describe("market rules and quote audit", () => {
  it("applies exact committed changes once even when replayed after later changes", () => {
    using db = setup();
    const preview = previewQuoteChanges(db, partyId, adjustment.changes);
    expect(preview).toEqual({
      revision: 0,
      changes: [
        { companyId: fixtureCompanyId, beforeQuote: 10000, quote: 12000 },
      ],
    });
    expect(
      db.prepare("SELECT count(*) AS total FROM market_events").get()?.total,
    ).toBe(0);
    const first = applyQuoteEvent(db, partyId, adjustment);
    const correction = applyQuoteEvent(db, partyId, {
      ...adjustment,
      sourceId: first.id,
      idempotencyKey: "second-adjustment",
      expectedRevision: 1,
      changes: [{ companyId: fixtureCompanyId, impactBps: -1000 }],
    });
    expect(correction.changes[0]).toMatchObject({
      beforeQuote: 12000,
      quote: 10800,
    });
    expect(applyQuoteEvent(db, partyId, adjustment)).toEqual(first);
    expect(() =>
      applyQuoteEvent(db, partyId, { ...adjustment, reason: "Annat skäl" }),
    ).toThrow("request_conflict");
    expect(
      db
        .prepare(
          "SELECT revision, quote FROM price_points WHERE party_id = ? ORDER BY revision",
        )
        .all(partyId),
    ).toEqual([
      { revision: 0, quote: 10000 },
      { revision: 1, quote: 12000 },
      { revision: 2, quote: 10800 },
    ]);
    expect(
      db
        .prepare("SELECT quote FROM companies WHERE party_id = ? AND id = ?")
        .get(fixtureParties.midnight.id, fixtureCompanyId)?.quote,
    ).toBe(10000);
    expect(() =>
      db
        .prepare("UPDATE market_events SET reason = 'Raderad' WHERE id = ?")
        .run(first.id),
    ).toThrow(/immutable/);
    expect(() =>
      db.prepare("DELETE FROM price_points WHERE event_id = ?").run(first.id),
    ).toThrow(/immutable/);
    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO price_points
         SELECT party_id, company_id, revision, event_id, before_quote, 1, created_at
         FROM price_points WHERE event_id = ?`,
        )
        .run(first.id),
    ).toThrow(/immutable/);
    db.prepare("DELETE FROM parties WHERE id = ?").run(partyId);
    expect(
      db.prepare("SELECT count(*) AS total FROM market_events").get()?.total,
    ).toBe(0);
  });

  it("rolls back a batch if a target is missing or a caller cannot finish settlement", () => {
    using db = setup();
    expect(() =>
      applyQuoteEvent(db, partyId, {
        ...adjustment,
        changes: [
          ...adjustment.changes,
          { companyId: "missing", impactBps: 1000 },
        ],
      }),
    ).toThrow("company_missing");
    expect(() =>
      transaction(db, () => {
        applyQuoteEventInTransaction(db, partyId, adjustment);
        throw new Error("settlement interrupted");
      }),
    ).toThrow("settlement interrupted");
    expect(
      db.prepare("SELECT count(*) AS total FROM market_events").get()?.total,
    ).toBe(0);
    expect(
      db.prepare("SELECT quote FROM companies WHERE party_id = ?").get(partyId)
        ?.quote,
    ).toBe(10000);
    expect(() =>
      applyQuoteEvent(db, partyId, { ...adjustment, expectedRevision: 5 }),
    ).toThrow("revision_conflict");
  });

  it("allows pre-open configuration for existing companies and locks it once open", () => {
    using db = setup(false);
    const rules = {
      ...DEFAULT_MARKET_RULES,
      initialQuote: 20000,
      initialCash: 750000,
    };
    expect(() => applyQuoteEvent(db, partyId, adjustment)).toThrow(
      "market_inactive",
    );
    expect(configureMarketRules(db, partyId, rules)).toEqual(rules);
    expect(
      db
        .prepare(
          "SELECT initial_quote, quote FROM companies WHERE party_id = ?",
        )
        .get(partyId),
    ).toEqual({
      initial_quote: 20000,
      quote: 20000,
    });
    expect(
      db
        .prepare("SELECT delta FROM cash_entries WHERE party_id = ?")
        .get(partyId)?.delta,
    ).toBe(750000);
    db.prepare("UPDATE parties SET state = 'open' WHERE id = ?").run(partyId);
    expect(() =>
      configureMarketRules(db, partyId, DEFAULT_MARKET_RULES),
    ).toThrow("rules_locked");
    expect(() =>
      db
        .prepare("UPDATE parties SET rules_json = '{}' WHERE id = ?")
        .run(partyId),
    ).toThrow(/locked/);
  });
});
