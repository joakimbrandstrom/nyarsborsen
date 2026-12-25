import type {
  LobbyHost,
  LobbyPlayer,
  PublicParty,
} from "@nyarsborsen/shared/lobby";
import type { TradeReceipt } from "@nyarsborsen/shared/trading";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";

const endpoint = "/api/parties";
const hostSecret = "fictional-game-host-credential";
const gameName = "Pappersstafetten";
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

type Game = { id: string; name: string; state: string };
type Preview = {
  revision: number;
  changes: { companyId: string; beforeQuote: number; quote: number }[];
};
type Settlement = Preview & { id: string };

describe("physical-game settlement through HTTP", () => {
  let db: ReturnType<typeof openDatabase>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    app = createApp(undefined, db, { hostSecret });
  });

  afterEach(async () => {
    await app.close();
  });

  async function setup() {
    const created = await app.inject({
      method: "POST",
      url: endpoint,
      payload: { name: "Vinterbörsen", hostSecret },
    });
    expect(created.statusCode).toBe(201);
    const host = created.json<LobbyHost & { token: string }>();
    const partyPath = `${endpoint}/${host.party.id}`;

    async function join(name: string, companyName: string) {
      const response = await app.inject({
        method: "POST",
        url: `${endpoint}/join`,
        payload: { joinCode: host.party.joinCode, name, companyName },
      });
      expect(response.statusCode).toBe(201);
      return response.json<LobbyPlayer & { token: string }>();
    }

    const first = await join("Snöflingan", "Flinga AB");
    const second = await join("Norrskenet", "Midnatt AB");
    const third = await join("Gnistan", "Iskristall AB");

    function hostPost(path: string, payload: Record<string, unknown>) {
      return app.inject({
        method: "POST",
        url: `${partyPath}${path}`,
        headers: auth(host.token),
        payload,
      });
    }

    async function readPublic() {
      const response = await app.inject(`${partyPath}/public`);
      expect(response.statusCode).toBe(200);
      return response.json<PublicParty>();
    }

    const locked = await hostPost("/roster", { locked: true });
    expect(locked.statusCode).toBe(200);
    const opening = await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "market-open",
    });
    expect(opening.statusCode).toBe(200);
    const announcement = {
      name: gameName,
      idempotencyKey: "announce-paper-relay",
    };
    const gameResponse = await hostPost("/games", announcement);
    expect(gameResponse.statusCode).toBe(200);
    const game = gameResponse.json<Game>();
    expect(game).toMatchObject({ name: gameName, state: "announced" });
    expect(game.id).toBeTruthy();

    const gamePath = `/games/${game.id}`;
    const outcomes = [
      { companyId: first.player.company.id, outcome: "first" },
      { companyId: second.player.company.id, outcome: "first" },
    ] as const;
    const halt = {
      state: "halted",
      reason: "Pappersstafetten börjar",
      idempotencyKey: "market-halt",
    };
    return {
      host,
      third,
      partyPath,
      game,
      gamePath,
      announcement,
      outcomes,
      halt,
      hostPost,
      readPublic,
    };
  }

  it("settles explicitly tied results once and allows trading again at the new quote", async () => {
    const {
      host,
      third,
      partyPath,
      game,
      gamePath,
      announcement,
      outcomes,
      halt,
      hostPost,
      readPublic,
    } = await setup();

    const duplicateGame = await hostPost("/games", announcement);
    expect(duplicateGame.json<Game>()).toEqual(game);
    const target = outcomes[0].companyId;
    const trade = (
      side: "buy" | "sell",
      quote: number,
      revision: number,
      key: string,
    ) =>
      app.inject({
        method: "POST",
        url: `${partyPath}/trades`,
        headers: auth(third.token),
        payload: {
          companyId: target,
          side,
          quantity: 1,
          expectedQuote: quote,
          expectedQuoteRevision: revision,
          idempotencyKey: key,
        },
      });

    expect((await trade("buy", 10_000, 0, "buy-before-halt")).statusCode).toBe(
      200,
    );
    const unpausedPreview = await hostPost(`${gamePath}/preview`, { outcomes });
    expect(unpausedPreview.statusCode).toBe(409);
    expect(unpausedPreview.json()).toMatchObject({
      error: "market_not_halted",
    });
    const unpausedSettlement = await hostPost(`${gamePath}/settle`, {
      outcomes,
      expectedRevision: (await readPublic()).revision,
      idempotencyKey: "unpaused-settlement",
    });
    expect(unpausedSettlement.statusCode).toBe(409);
    expect(unpausedSettlement.json()).toMatchObject({
      error: "market_not_halted",
    });

    const paused = await hostPost("/market/status", halt);
    expect(paused.statusCode).toBe(200);
    expect((await hostPost("/market/status", halt)).json()).toEqual(
      paused.json(),
    );
    const publicBefore = await readPublic();
    expect(publicBefore.state).toBe("halted");
    const blockedTrade = await trade("buy", 10_000, 0, "buy-during-halt");
    expect(blockedTrade.statusCode).toBe(409);
    expect(blockedTrade.json()).toMatchObject({ error: "market_not_open" });

    const eventCount = db.prepare(
      "SELECT count(*) AS total FROM market_events WHERE party_id = ?",
    );
    const originalEventCount = Number(eventCount.get(host.party.id)?.total);
    const previewResponse = await hostPost(`${gamePath}/preview`, { outcomes });
    expect(previewResponse.statusCode).toBe(200);
    const preview = previewResponse.json<Preview>();
    expect(preview.revision).toBe(publicBefore.revision);
    for (const result of outcomes) {
      expect(
        preview.changes.find(({ companyId }) => companyId === result.companyId),
      ).toMatchObject({
        beforeQuote: 10_000,
        quote: 12_000,
        outcome: "first",
        impactBps: 2_000,
      });
    }
    expect(await readPublic()).toEqual(publicBefore);
    expect(
      db.prepare("SELECT count(*) AS total FROM game_results").get()?.total,
    ).toBe(0);
    expect(eventCount.get(host.party.id)?.total).toBe(originalEventCount);

    const settle = {
      outcomes,
      expectedRevision: preview.revision,
      idempotencyKey: "settle-paper-relay",
    };
    const result = await hostPost(`${gamePath}/settle`, settle);
    expect(result.statusCode).toBe(200);
    const event = result.json<Settlement>();
    expect(event.id).toBeTruthy();
    expect(event.revision).toBe(preview.revision + 1);
    expect(event.changes).toEqual(
      preview.changes.map(({ companyId, beforeQuote, quote }) => ({
        companyId,
        beforeQuote,
        quote,
      })),
    );
    const retry = await hostPost(`${gamePath}/settle`, settle);
    expect(retry.statusCode).toBe(200);
    expect(retry.json<Settlement>()).toEqual(event);
    expect(eventCount.get(host.party.id)?.total).toBe(originalEventCount + 1);

    const publicAfter = await readPublic();
    for (const result of outcomes) {
      expect(
        publicAfter.companies.find(({ id }) => id === result.companyId),
      ).toMatchObject({
        quote: 12_000,
        quoteRevision: event.revision,
      });
    }
    expect(
      publicAfter.companies.find(({ id }) => id === third.player.company.id)
        ?.quote,
    ).toBe(10_000);
    expect(publicAfter.state).toBe("halted");
    expect(
      db
        .prepare(
          "SELECT reason FROM market_events WHERE party_id = ? AND id = ?",
        )
        .get(host.party.id, event.id)?.reason,
    ).toContain(gameName);

    const reopened = await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "market-reopen",
    });
    expect(reopened.statusCode).toBe(200);
    expect((await readPublic()).state).toBe("open");
    const stale = await trade("sell", 10_000, 0, "sell-stale-quote");
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "stale_quote" });
    const sale = await trade(
      "sell",
      12_000,
      event.revision,
      "sell-current-quote",
    );
    expect(sale.statusCode).toBe(200);
    expect(sale.json<TradeReceipt>()).toMatchObject({
      total: 12_000,
      cash: 1_002_000,
      holdingQuantity: 0,
    });
  });

  it("restricts preview access and rolls back an invalid result batch", async () => {
    const {
      third,
      partyPath,
      game,
      gamePath,
      outcomes,
      halt,
      hostPost,
      readPublic,
    } = await setup();
    expect((await hostPost("/market/status", halt)).statusCode).toBe(200);
    const before = await readPublic();

    const playerGames = await app.inject({
      url: `${partyPath}/games`,
      headers: auth(third.token),
    });
    expect(playerGames.statusCode).toBe(403);
    const playerPreview = await app.inject({
      method: "POST",
      url: `${partyPath}${gamePath}/preview`,
      headers: auth(third.token),
      payload: { outcomes },
    });
    expect(playerPreview.statusCode).toBe(403);
    expect(playerPreview.json()).not.toHaveProperty("changes");

    const disabledPenalty = await hostPost(`${gamePath}/preview`, {
      outcomes: [
        ...outcomes,
        { companyId: third.player.company.id, outcome: "last" },
      ],
    });
    expect(disabledPenalty.statusCode).toBe(400);
    expect(disabledPenalty.json()).toMatchObject({
      error: "last_place_disabled",
    });

    const invalid = await hostPost(`${gamePath}/settle`, {
      outcomes: [
        outcomes[0],
        {
          companyId: "e8f1249c-dd83-4d60-a823-d06c48d8c13a",
          outcome: "second",
        },
      ],
      expectedRevision: before.revision,
      idempotencyKey: "try-settlement",
    });
    expect(invalid.statusCode).toBeGreaterThanOrEqual(400);
    expect(invalid.statusCode).toBeLessThan(500);
    expect(await readPublic()).toEqual(before);
    expect(
      db.prepare("SELECT state FROM games WHERE id = ?").get(game.id)?.state,
    ).toBe("announced");
    expect(
      db.prepare("SELECT count(*) AS total FROM game_results").get()?.total,
    ).toBe(0);
    expect(
      db
        .prepare(
          "SELECT count(*) AS total FROM price_points WHERE revision > 0",
        )
        .get()?.total,
    ).toBe(0);

    const corrected = await hostPost(`${gamePath}/settle`, {
      outcomes,
      expectedRevision: before.revision,
      idempotencyKey: "try-settlement",
    });
    expect(corrected.statusCode).toBe(200);
  });

  it("requires a fresh revision after the market changes during a preview", async () => {
    const { gamePath, outcomes, halt, hostPost, readPublic } = await setup();
    expect((await hostPost("/market/status", halt)).statusCode).toBe(200);
    const previewResponse = await hostPost(`${gamePath}/preview`, { outcomes });
    expect(previewResponse.statusCode).toBe(200);
    const preview = previewResponse.json<Preview>();
    expect(
      (
        await hostPost("/market/status", {
          state: "open",
          idempotencyKey: "open-again",
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await hostPost("/market/status", {
          ...halt,
          idempotencyKey: "halt-again",
        })
      ).statusCode,
    ).toBe(200);

    const current = await readPublic();
    expect(current.revision).toBeGreaterThan(preview.revision);
    const stale = await hostPost(`${gamePath}/settle`, {
      outcomes,
      expectedRevision: preview.revision,
      idempotencyKey: "stale-settlement",
    });
    expect(stale.statusCode).toBe(409);
    expect(await readPublic()).toEqual(current);
    expect(
      db.prepare("SELECT count(*) AS total FROM game_results").get()?.total,
    ).toBe(0);
  });
});
