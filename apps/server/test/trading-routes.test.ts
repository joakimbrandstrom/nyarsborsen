import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";
import { createLobby } from "../src/lobby/service.js";

const origin = "http://127.0.0.1:3000";
const authorization = (token: string) => ({ authorization: `Bearer ${token}` });

function setup() {
  const db = openDatabase(":memory:");
  const lobby = createLobby(db, origin);
  const host = lobby.createParty("Vintermarknaden", origin);
  const guestHost = lobby.createParty("Nyårsmarknaden", origin);
  const buyer = lobby.join(host.party.joinCode, "Snöfall", "Snöfall AB");
  const seller = lobby.join(
    host.party.joinCode,
    "Frostblomma",
    "Frostblomma AB",
  );
  const outsider = lobby.join(
    guestHost.party.joinCode,
    "Midnatt",
    "Midnatt AB",
  );
  const company = seller.scoped
    .listCompanies()
    .find(({ ownerId }) => ownerId === seller.session.participantId);
  if (!company) throw new Error("Missing test company");
  const command = {
    companyId: company.id,
    side: "buy",
    quantity: 2,
    expectedQuote: company.quote,
    expectedQuoteRevision: company.quoteRevision,
    idempotencyKey: "test-buy-two-shares",
  };
  db.prepare(
    "UPDATE parties SET state = 'open', roster_locked = 1 WHERE id = ?",
  ).run(host.party.id);
  return {
    app: createApp(undefined, db),
    db,
    host,
    buyer,
    seller,
    outsider,
    command,
    base: `/api/parties/${host.party.id}`,
  };
}

describe("trading HTTP contracts", () => {
  let world: ReturnType<typeof setup>;

  beforeEach(() => {
    world = setup();
  });

  afterEach(async () => {
    await world.app.close();
  });

  it("executes a player order and returns the original receipt on retry", async () => {
    const { app, base, buyer, seller, command } = world;
    const buy = () =>
      app.inject({
        method: "POST",
        url: `${base}/trades`,
        headers: authorization(buyer.token),
        payload: command,
      });

    const first = await buy();
    expect(first.statusCode).toBe(200);
    expect(first.headers["cache-control"]).toBe("no-store");
    expect(first.json()).toMatchObject({
      companyId: command.companyId,
      quantity: 2,
      quote: 10_000,
      total: 20_000,
      cash: 980_000,
      holdingQuantity: 2,
    });

    const replay = await buy();
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(first.json());

    const buyerPortfolio = await app.inject({
      url: `${base}/portfolio`,
      headers: authorization(buyer.token),
    });
    expect(buyerPortfolio.statusCode).toBe(200);
    expect(buyerPortfolio.headers["cache-control"]).toBe("no-store");
    expect(buyerPortfolio.json()).toMatchObject({
      cash: 980_000,
      netValue: "1000000",
      holdings: [{ companyId: command.companyId, quantity: 2, value: "20000" }],
    });

    const sellerPortfolio = await app.inject({
      url: `${base}/portfolio`,
      headers: authorization(seller.token),
    });
    expect(sellerPortfolio.statusCode).toBe(200);
    expect(sellerPortfolio.json()).toMatchObject({
      cash: 1_000_000,
      holdings: [],
    });
  });

  it("rejects public, host, and wrong-party sessions on both routes", async () => {
    const { app, base, host, outsider, command } = world;
    const denials = [
      { headers: {}, status: 401 },
      { headers: authorization(host.token), status: 403 },
      { headers: authorization(outsider.token), status: 401 },
    ];

    for (const { headers, status } of denials) {
      const portfolio = await app.inject({ url: `${base}/portfolio`, headers });
      expect(portfolio.statusCode).toBe(status);
      expect(portfolio.json()).not.toHaveProperty("holdings");

      const trade = await app.inject({
        method: "POST",
        url: `${base}/trades`,
        headers,
        payload: command,
      });
      expect(trade.statusCode).toBe(status);
      expect(trade.json()).not.toHaveProperty("cash");
    }

    expect(
      world.db.prepare("SELECT COUNT(*) AS count FROM trades").get()?.count,
    ).toBe(0);
  });

  it("returns request and market conflicts without changing the player's portfolio", async () => {
    const { app, base, buyer, command, db, host } = world;
    const buy = (payload: typeof command) =>
      app.inject({
        method: "POST",
        url: `${base}/trades`,
        headers: authorization(buyer.token),
        payload,
      });

    const stale = await buy({ ...command, expectedQuote: 9_000 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "stale_quote" });

    db.prepare("UPDATE parties SET state = 'halted' WHERE id = ?").run(
      host.party.id,
    );
    const halted = await buy(command);
    expect(halted.statusCode).toBe(409);
    expect(halted.json()).toMatchObject({ error: "market_not_open" });

    const portfolio = await app.inject({
      url: `${base}/portfolio`,
      headers: authorization(buyer.token),
    });
    expect(portfolio.json()).toMatchObject({ cash: 1_000_000, holdings: [] });
  });

  it("rejects malformed trades and rejects a replay key reused for another order", async () => {
    const { app, base, buyer, command, db } = world;
    const trade = (payload: unknown) =>
      app.inject({
        method: "POST",
        url: `${base}/trades`,
        headers: authorization(buyer.token),
        payload,
      });

    expect((await trade({ ...command, quantity: 0 })).statusCode).toBe(400);
    expect(
      (await trade({ ...command, expectedQuoteRevision: 1.5 })).statusCode,
    ).toBe(400);
    expect((await trade(null)).statusCode).toBe(400);

    const committed = await trade(command);
    expect(committed.statusCode).toBe(200);
    const conflictingReplay = await trade({ ...command, quantity: 3 });
    expect(conflictingReplay.statusCode).toBe(409);
    expect(conflictingReplay.json()).toMatchObject({
      error: "request_conflict",
    });
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM trades").get()?.count,
    ).toBe(1);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM cash_entries WHERE kind = 'trade'",
        )
        .get()?.count,
    ).toBe(1);
  });

  it("keeps trade cash, holdings and ledger consistent for concurrent retries", async () => {
    const { app, base, buyer, command, db } = world;
    const buy = () =>
      app.inject({
        method: "POST",
        url: `${base}/trades`,
        headers: authorization(buyer.token),
        payload: command,
      });

    const [first, retry] = await Promise.all([buy(), buy()]);
    expect(first.statusCode).toBe(200);
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toEqual(first.json());
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM trades").get()?.count,
    ).toBe(1);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM cash_entries WHERE kind = 'trade'",
        )
        .get()?.count,
    ).toBe(1);
    expect(
      db
        .prepare(
          "SELECT quantity FROM holdings WHERE party_id = ? AND participant_id = ? AND company_id = ?",
        )
        .get(
          world.host.party.id,
          buyer.session.participantId,
          command.companyId,
        )?.quantity,
    ).toBe(command.quantity);
    expect(
      db
        .prepare(
          "SELECT SUM(delta) AS cash FROM cash_entries WHERE party_id = ? AND participant_id = ?",
        )
        .get(world.host.party.id, buyer.session.participantId)?.cash,
    ).toBe(980_000);
  });
});
