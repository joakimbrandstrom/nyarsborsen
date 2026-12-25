import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { openDatabase, transaction } from "../src/db/database.js";
import { applyQuoteEvent } from "../src/market/events.js";
import { executeTrade, getPortfolio } from "../src/trading/service.js";
import {
  fixtureCompanyId,
  fixtureParticipantId,
  fixtureParties,
  fixtureTime,
  seedFixtures,
} from "./fixtures.js";

const partyId = fixtureParties.winter.id;
const buyerId = fixtureParticipantId;
const companyId = "102f6183-2b64-4fc6-9aa3-dabc21a3a837";
const foreignCompanyId = "a5055247-fd85-4da9-b0be-52d280d09ab0";
const companyName = "Grankotte AB";
const buy = {
  companyId,
  side: "buy",
  quantity: 7,
  expectedQuote: 10_000,
  expectedQuoteRevision: 0,
  idempotencyKey: "buy-grankotte",
} as const;

function seedCompany(
  db: DatabaseSync,
  ownerParty: string,
  id: string,
  name: string,
) {
  const ownerId = "second-participant";
  const ownerName = "Norrglittret";
  db.prepare(
    "INSERT INTO participants (party_id,id,name,name_key,joined_at) VALUES (?,?,?,?,?)",
  ).run(ownerParty, ownerId, ownerName, ownerName.toLowerCase(), fixtureTime);
  db.prepare(
    "INSERT INTO companies (party_id,id,owner_id,name,name_key,initial_quote,quote) VALUES (?,?,?,?,?,10000,10000)",
  ).run(ownerParty, id, ownerId, name, name.toLowerCase());
  db.prepare(
    "INSERT INTO price_points (party_id,company_id,revision,quote,created_at) VALUES (?,?,0,10000,?)",
  ).run(ownerParty, id, fixtureTime);
  db.prepare(
    "INSERT INTO cash_entries (party_id,participant_id,id,kind,delta,created_at) VALUES (?,?,'second-starting-cash','starting_cash',1000000,?)",
  ).run(ownerParty, ownerId, fixtureTime);
}

function setup(path = ":memory:") {
  const db = openDatabase(path);
  try {
    seedFixtures(db);
    transaction(db, () => {
      seedCompany(db, partyId, companyId, companyName);
      seedCompany(
        db,
        fixtureParties.midnight.id,
        foreignCompanyId,
        "Norrsken AB",
      );
      db.prepare("UPDATE parties SET state = 'open' WHERE id = ?").run(partyId);
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function buyPosition(db: DatabaseSync) {
  return executeTrade(db, partyId, buyerId, buy);
}

function expectCode(action: () => unknown, code: string) {
  expect(action).toThrow(expect.objectContaining({ code }));
}

describe("trading and portfolio valuation", () => {
  it("buys and sells at the committed quote and reprices holdings exactly", () => {
    using db = setup();
    expect(getPortfolio(db, partyId, buyerId)).toMatchObject({
      cash: 1_000_000,
      netValue: "1000000",
      holdings: [],
    });

    const first = buyPosition(db);
    expect(first).toMatchObject({
      companyId,
      side: "buy",
      quantity: 7,
      quote: 10_000,
      quoteRevision: 0,
      total: 70_000,
      cash: 930_000,
      holdingQuantity: 7,
    });
    expect(getPortfolio(db, partyId, buyerId)).toMatchObject({
      cash: 930_000,
      netValue: "1000000",
      holdings: [
        { companyId, companyName, quantity: 7, quote: 10_000, value: "70000" },
      ],
    });

    const priceEvent = applyQuoteEvent(db, partyId, {
      kind: "correction",
      reason: "Resultatet korrigerades",
      idempotencyKey: "raise-quote",
      changes: [{ companyId, impactBps: 2_000 }],
    });
    expect(getPortfolio(db, partyId, buyerId)).toMatchObject({
      cash: 930_000,
      netValue: "1014000",
      holdings: [{ companyId, quantity: 7, quote: 12_000, value: "84000" }],
    });

    const sale = executeTrade(db, partyId, buyerId, {
      companyId,
      side: "sell",
      quantity: 3,
      expectedQuote: 12_000,
      expectedQuoteRevision: priceEvent.revision,
      idempotencyKey: "sell-grankotte",
    });
    expect(sale).toMatchObject({
      companyId,
      side: "sell",
      quantity: 3,
      quote: 12_000,
      quoteRevision: priceEvent.revision,
      total: 36_000,
      cash: 966_000,
      holdingQuantity: 4,
    });
    expect(getPortfolio(db, partyId, buyerId)).toMatchObject({
      cash: 966_000,
      netValue: "1014000",
      holdings: [{ companyId, quantity: 4, quote: 12_000, value: "48000" }],
    });
    expect(
      db
        .prepare(
          "SELECT side,quote FROM trades WHERE party_id = ? ORDER BY rowid",
        )
        .all(partyId),
    ).toEqual([
      { side: "buy", quote: 10_000 },
      { side: "sell", quote: 12_000 },
    ]);
  });

  it("returns the original receipt on retry after later trades and a halt", () => {
    using db = setup();
    const first = buyPosition(db);
    expect(buyPosition(db)).toEqual(first);

    executeTrade(db, partyId, buyerId, {
      ...buy,
      idempotencyKey: "second-buy",
    });
    db.prepare("UPDATE parties SET state = 'halted' WHERE id = ?").run(partyId);
    expect(buyPosition(db)).toEqual(first);
    expectCode(
      () =>
        executeTrade(db, partyId, buyerId, {
          ...buy,
          quantity: buy.quantity + 1,
        }),
      "request_conflict",
    );
    expectCode(
      () =>
        executeTrade(db, partyId, buyerId, {
          ...buy,
          idempotencyKey: "halted-buy",
        }),
      "market_not_open",
    );
    db.prepare(
      "UPDATE parties SET state = 'closed', closed_at = ? WHERE id = ?",
    ).run(fixtureTime, partyId);
    expectCode(
      () =>
        executeTrade(db, partyId, buyerId, {
          ...buy,
          idempotencyKey: "closed-buy",
        }),
      "market_not_open",
    );
    expect(getPortfolio(db, partyId, buyerId)).toMatchObject({
      cash: 860_000,
      holdings: [{ companyId, quantity: 14 }],
    });
    expect(
      db.prepare("SELECT count(*) AS total FROM trades").get()?.total,
    ).toBe(2);
  });

  it("requires both the current quote amount and the current quote revision", () => {
    using db = setup();
    const event = applyQuoteEvent(db, partyId, {
      kind: "correction",
      reason: "Kursen uppdaterades",
      idempotencyKey: "raise-quote",
      changes: [{ companyId, impactBps: 2_000 }],
    });

    expectCode(
      () =>
        executeTrade(db, partyId, buyerId, {
          ...buy,
          expectedQuoteRevision: event.revision,
        }),
      "stale_quote",
    );
    expectCode(
      () =>
        executeTrade(db, partyId, buyerId, { ...buy, expectedQuote: 12_000 }),
      "stale_quote",
    );

    const accepted = executeTrade(db, partyId, buyerId, {
      ...buy,
      expectedQuote: 12_000,
      expectedQuoteRevision: event.revision,
    });
    expect(accepted.cash).toBe(916_000);
    expect(
      db.prepare("SELECT count(*) AS total FROM trades").get()?.total,
    ).toBe(1);
  });

  it("rejects foreign instruments, self-trading and insufficient funds or shares", () => {
    using db = setup();
    expectCode(
      () =>
        executeTrade(db, partyId, buyerId, {
          ...buy,
          companyId: foreignCompanyId,
        }),
      "company_missing",
    );
    expectCode(
      () =>
        executeTrade(db, partyId, buyerId, {
          ...buy,
          companyId: fixtureCompanyId,
        }),
      "self_trade",
    );
    expectCode(
      () => executeTrade(db, partyId, buyerId, { ...buy, quantity: 101 }),
      "insufficient_cash",
    );
    expectCode(
      () =>
        executeTrade(db, partyId, buyerId, {
          ...buy,
          side: "sell",
          quantity: 1,
        }),
      "insufficient_holdings",
    );
    expectCode(
      () => executeTrade(db, partyId, buyerId, { ...buy, quantity: 0.5 }),
      "invalid_trade",
    );
    expect(getPortfolio(db, partyId, buyerId)).toMatchObject({
      cash: 1_000_000,
      holdings: [],
    });
    expect(
      db.prepare("SELECT count(*) AS total FROM trades").get()?.total,
    ).toBe(0);
  });

  it("rolls back a partial trade when the cash ledger write fails", () => {
    using db = setup();
    db.exec(`
      CREATE TRIGGER reject_test_trade_entry BEFORE INSERT ON cash_entries
      WHEN NEW.kind = 'trade'
      BEGIN
        SELECT RAISE(ABORT, 'test ledger write failed');
      END;
    `);

    expect(() => buyPosition(db)).toThrow("test ledger write failed");
    expect(
      db.prepare("SELECT count(*) AS total FROM trades").get()?.total,
    ).toBe(0);
    expect(getPortfolio(db, partyId, buyerId)).toMatchObject({
      cash: 1_000_000,
      holdings: [],
    });

    db.exec("DROP TRIGGER reject_test_trade_entry");
    expect(buyPosition(db)).toMatchObject({
      cash: 930_000,
      holdingQuantity: 7,
    });
  });

  it("uses the committed ledger when two clients spend the same cash and persists receipts", async () => {
    const directory = mkdtempSync(join(tmpdir(), "nyarsborsen-trading-"));
    const path = join(directory, "market.sqlite");
    const largeBuy = { ...buy, quantity: 75 };

    try {
      let receipt: ReturnType<typeof executeTrade>;
      {
        using first = setup(path);
        using second = openDatabase(path);
        const [accepted, denied] = await Promise.allSettled([
          Promise.resolve().then(() =>
            executeTrade(first, partyId, buyerId, largeBuy),
          ),
          Promise.resolve().then(() =>
            executeTrade(second, partyId, buyerId, {
              ...largeBuy,
              idempotencyKey: "competing-buy",
            }),
          ),
        ]);
        if (accepted.status !== "fulfilled") throw accepted.reason;
        expect(denied).toMatchObject({
          status: "rejected",
          reason: { code: "insufficient_cash" },
        });
        receipt = accepted.value;
        expect(receipt.cash).toBe(250_000);
      }

      using reopened = openDatabase(path);
      expect(executeTrade(reopened, partyId, buyerId, largeBuy)).toEqual(
        receipt,
      );
      expect(getPortfolio(reopened, partyId, buyerId)).toMatchObject({
        cash: 250_000,
        netValue: "1000000",
        holdings: [{ companyId, quantity: 75, value: "750000" }],
      });
      expect(
        reopened.prepare("SELECT count(*) AS total FROM trades").get()?.total,
      ).toBe(1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps portfolio totals exact beyond the safe integer range", () => {
    using db = setup();
    const quantity = Number.MAX_SAFE_INTEGER;
    db.prepare(
      "INSERT INTO holdings (party_id,participant_id,company_id,quantity) VALUES (?,?,?,?)",
    ).run(partyId, buyerId, companyId, quantity);

    const holdingValue = BigInt(quantity) * 10_000n;
    expect(getPortfolio(db, partyId, buyerId)).toMatchObject({
      cash: 1_000_000,
      netValue: (holdingValue + 1_000_000n).toString(),
      holdings: [{ companyId, quantity, value: holdingValue.toString() }],
    });
  });
});
