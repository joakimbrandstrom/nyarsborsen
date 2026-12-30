import { DEFAULT_MARKET_RULES, type MarketRules } from "@nyarsborsen/shared";
import type {
  LobbyHost,
  LobbyPlayer,
  PublicParty,
} from "@nyarsborsen/shared/lobby";
import type { TradeReceipt } from "@nyarsborsen/shared/trading";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

  async function setup(rules?: MarketRules) {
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

    if (rules) {
      const configured = await hostPost("/market/rules", rules);
      expect(configured.statusCode).toBe(200);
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
    const legacyRequest = db
      .prepare(
        "SELECT request_json AS requestJson FROM market_events WHERE party_id = ? AND id = ?",
      )
      .get(host.party.id, event.id) as { requestJson: string };
    expect(JSON.parse(legacyRequest.requestJson)).toEqual({
      kind: "game",
      sourceId: game.id,
      reason: `Resultat för ${gameName}`,
      changes: outcomes.map(({ companyId }) => [companyId, 2_000]),
      expectedRevision: preview.revision,
    });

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

  it("scales preset effects for tied results and an enabled last-place penalty", async () => {
    const rules = { ...DEFAULT_MARKET_RULES, lastPlacePenalty: true };
    const {
      host,
      third,
      game,
      gamePath,
      outcomes,
      halt,
      hostPost,
      readPublic,
    } = await setup(rules);
    expect((await hostPost("/market/status", halt)).statusCode).toBe(200);
    const allOutcomes = [
      ...outcomes,
      { companyId: third.player.company.id, outcome: "last" },
    ];
    const previewResponse = await hostPost(`${gamePath}/preview`, {
      outcomes: allOutcomes,
      difficulty: "easy",
    });
    expect(previewResponse.statusCode).toBe(200);
    const preview = previewResponse.json<Preview>();
    const expected = [
      {
        companyId: outcomes[0].companyId,
        beforeQuote: 10_000,
        quote: 10_500,
        outcome: "first",
        baseImpactBps: 2_000,
        impactBps: 500,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: outcomes[1].companyId,
        beforeQuote: 10_000,
        quote: 10_500,
        outcome: "first",
        baseImpactBps: 2_000,
        impactBps: 500,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: third.player.company.id,
        beforeQuote: 10_000,
        quote: 9_750,
        outcome: "last",
        baseImpactBps: -1_000,
        impactBps: -250,
        lastPlace: false,
        lastPlaceChoice: null,
      },
    ];
    expect(preview.changes).toEqual(expected);

    const settle = {
      outcomes: allOutcomes,
      difficulty: "easy",
      expectedRevision: preview.revision,
      idempotencyKey: "settle-easy",
    };
    const result = await hostPost(`${gamePath}/settle`, settle);
    expect(result.statusCode).toBe(200);
    const event = result.json<Settlement>();
    expect(event.changes).toEqual(
      expected.map(({ companyId, beforeQuote, quote }) => ({
        companyId,
        beforeQuote,
        quote,
      })),
    );
    const retry = await hostPost(`${gamePath}/settle`, settle);
    expect(retry.statusCode).toBe(200);
    expect(retry.json<Settlement>()).toEqual(event);
    const conflict = await hostPost(`${gamePath}/settle`, {
      ...settle,
      difficulty: "normal",
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ error: "request_conflict" });
    const duplicateKey = await hostPost(`${gamePath}/settle`, {
      ...settle,
      idempotencyKey: "another-settlement-key",
    });
    expect(duplicateKey.statusCode).toBe(409);
    expect(duplicateKey.json()).toMatchObject({
      error: "game_already_settled",
    });
    expect(
      db
        .prepare(
          "SELECT count(*) AS total FROM game_results WHERE party_id = ? AND game_id = ?",
        )
        .get(host.party.id, game.id)?.total,
    ).toBe(3);
    expect(
      db
        .prepare(
          "SELECT count(*) AS total FROM market_events WHERE party_id = ? AND game_id = ?",
        )
        .get(host.party.id, game.id)?.total,
    ).toBe(1);
    const stored = db
      .prepare(
        "SELECT request_json AS requestJson FROM market_events WHERE party_id = ? AND id = ?",
      )
      .get(host.party.id, event.id) as { requestJson: string };
    expect(JSON.parse(stored.requestJson)).toMatchObject({
      difficulty: "easy",
      changes: [
        [outcomes[0].companyId, 500],
        [outcomes[1].companyId, 500],
        [third.player.company.id, -250],
      ],
    });
    const publicAfter = await readPublic();
    for (const { companyId, quote } of expected) {
      expect(
        publicAfter.companies.find(({ id }) => id === companyId),
      ).toMatchObject({ quote, quoteRevision: event.revision });
    }
  });

  it("applies normal and hard presets while keeping custom percentages exact", async () => {
    const { third, gamePath, outcomes, halt, hostPost } = await setup();
    expect((await hostPost("/market/status", halt)).statusCode).toBe(200);
    const requestOutcomes = [
      outcomes[0],
      {
        companyId: outcomes[1].companyId,
        outcome: "custom",
        impactBps: -333,
      },
      { companyId: third.player.company.id, outcome: "duel" },
    ];
    const hard = await hostPost(`${gamePath}/preview`, {
      outcomes: requestOutcomes,
      difficulty: "hard",
    });
    expect(hard.statusCode).toBe(200);
    expect(hard.json<Preview>().changes).toEqual([
      {
        companyId: outcomes[0].companyId,
        beforeQuote: 10_000,
        quote: 12_000,
        outcome: "first",
        baseImpactBps: 2_000,
        impactBps: 2_000,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: outcomes[1].companyId,
        beforeQuote: 10_000,
        quote: 9_667,
        outcome: "custom",
        baseImpactBps: -333,
        impactBps: -333,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: third.player.company.id,
        beforeQuote: 10_000,
        quote: 10_500,
        outcome: "duel",
        baseImpactBps: 500,
        impactBps: 500,
        lastPlace: false,
        lastPlaceChoice: null,
      },
    ]);

    const easy = await hostPost(`${gamePath}/preview`, {
      outcomes: requestOutcomes,
      difficulty: "easy",
    });
    expect(easy.statusCode).toBe(200);
    expect(easy.json<Preview>().changes).toEqual([
      {
        companyId: outcomes[0].companyId,
        beforeQuote: 10_000,
        quote: 10_500,
        outcome: "first",
        baseImpactBps: 2_000,
        impactBps: 500,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: outcomes[1].companyId,
        beforeQuote: 10_000,
        quote: 9_667,
        outcome: "custom",
        baseImpactBps: -333,
        impactBps: -333,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: third.player.company.id,
        beforeQuote: 10_000,
        quote: 10_125,
        outcome: "duel",
        baseImpactBps: 500,
        impactBps: 125,
        lastPlace: false,
        lastPlaceChoice: null,
      },
    ]);

    const normal = await hostPost(`${gamePath}/preview`, {
      outcomes: requestOutcomes,
      difficulty: "normal",
    });
    expect(normal.statusCode).toBe(200);
    const preview = normal.json<Preview>();
    expect(preview.changes).toEqual([
      {
        companyId: outcomes[0].companyId,
        beforeQuote: 10_000,
        quote: 11_000,
        outcome: "first",
        baseImpactBps: 2_000,
        impactBps: 1_000,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: outcomes[1].companyId,
        beforeQuote: 10_000,
        quote: 9_667,
        outcome: "custom",
        baseImpactBps: -333,
        impactBps: -333,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: third.player.company.id,
        beforeQuote: 10_000,
        quote: 10_250,
        outcome: "duel",
        baseImpactBps: 500,
        impactBps: 250,
        lastPlace: false,
        lastPlaceChoice: null,
      },
    ]);
    const settled = await hostPost(`${gamePath}/settle`, {
      outcomes: requestOutcomes,
      difficulty: "normal",
      expectedRevision: preview.revision,
      idempotencyKey: "settle-normal-custom",
    });
    expect(settled.statusCode).toBe(200);
    expect(settled.json<Settlement>().changes).toEqual(
      preview.changes.map(({ companyId, beforeQuote, quote }) => ({
        companyId,
        beforeQuote,
        quote,
      })),
    );
  });

  it("rejects invalid difficulty and out-of-range outcomes without clamping", async () => {
    const { game, third, gamePath, outcomes, halt, hostPost, readPublic } =
      await setup();
    expect((await hostPost("/market/status", halt)).statusCode).toBe(200);
    const before = await readPublic();
    for (const difficulty of [null, "", "extreme", 0, {}]) {
      const preview = await hostPost(`${gamePath}/preview`, {
        outcomes,
        difficulty,
      });
      expect(preview.statusCode).toBe(400);
      expect(preview.json()).toMatchObject({ error: "invalid_difficulty" });
      const settle = await hostPost(`${gamePath}/settle`, {
        outcomes,
        difficulty,
        expectedRevision: before.revision,
        idempotencyKey: "invalid-difficulty-settlement",
      });
      expect(settle.statusCode).toBe(400);
      expect(settle.json()).toMatchObject({ error: "invalid_difficulty" });
    }

    const disabledPenalty = await hostPost(`${gamePath}/preview`, {
      outcomes: [
        ...outcomes,
        { companyId: third.player.company.id, outcome: "last" },
      ],
      difficulty: "easy",
    });
    expect(disabledPenalty.statusCode).toBe(400);
    expect(disabledPenalty.json()).toMatchObject({
      error: "last_place_disabled",
    });

    for (const impactBps of [5_001, -5_001]) {
      const outOfBounds = await hostPost(`${gamePath}/preview`, {
        outcomes: [
          { companyId: outcomes[0].companyId, outcome: "custom", impactBps },
        ],
        difficulty: "easy",
      });
      expect(outOfBounds.statusCode).toBe(400);
      expect(outOfBounds.json()).toMatchObject({
        error: "invalid_outcomes",
      });
    }
    expect(await readPublic()).toEqual(before);
    expect(
      db.prepare("SELECT state FROM games WHERE id = ?").get(game.id)?.state,
    ).toBe("announced");
    expect(
      db.prepare("SELECT count(*) AS total FROM game_results").get()?.total,
    ).toBe(0);
  });

  it("rounds negative scaled effects half-up", async () => {
    const rules = {
      ...DEFAULT_MARKET_RULES,
      initialQuote: 100,
      floor: 1,
      lastPlacePenalty: true,
    };
    const { third, gamePath, halt, hostPost } = await setup(rules);
    expect((await hostPost("/market/status", halt)).statusCode).toBe(200);
    const resultOutcomes = [
      { companyId: third.player.company.id, outcome: "last" },
    ];
    const previewResponse = await hostPost(`${gamePath}/preview`, {
      outcomes: resultOutcomes,
      difficulty: "easy",
    });
    expect(previewResponse.statusCode).toBe(200);
    const preview = previewResponse.json<Preview>();
    expect(preview.changes).toEqual([
      {
        companyId: third.player.company.id,
        beforeQuote: 100,
        quote: 98,
        outcome: "last",
        baseImpactBps: -1_000,
        impactBps: -250,
        lastPlace: false,
        lastPlaceChoice: null,
      },
    ]);
    const settled = await hostPost(`${gamePath}/settle`, {
      outcomes: resultOutcomes,
      difficulty: "easy",
      expectedRevision: preview.revision,
      idempotencyKey: "settle-negative-rounding",
    });
    expect(settled.statusCode).toBe(200);
    expect(settled.json<Settlement>().changes).toEqual([
      {
        companyId: third.player.company.id,
        beforeQuote: 100,
        quote: 98,
      },
    ]);
  });

  it("rounds positive and negative half-boundary impacts to integer basis points and audits difficulty", async () => {
    const rules = {
      ...DEFAULT_MARKET_RULES,
      lastPlacePenalty: true,
      impacts: {
        ...DEFAULT_MARKET_RULES.impacts,
        first: 2_001,
        last: -2_001,
      },
    };
    const { host, third, gamePath, outcomes, halt, hostPost, readPublic } =
      await setup(rules);
    expect((await hostPost("/market/status", halt)).statusCode).toBe(200);
    const resultOutcomes = [
      { companyId: outcomes[0].companyId, outcome: "first" },
      { companyId: third.player.company.id, outcome: "last" },
    ];
    const previewResponse = await hostPost(`${gamePath}/preview`, {
      outcomes: resultOutcomes,
      difficulty: "normal",
    });
    expect(previewResponse.statusCode).toBe(200);
    const preview = previewResponse.json<Preview>();
    expect(preview.changes).toEqual([
      {
        companyId: outcomes[0].companyId,
        beforeQuote: 10_000,
        quote: 11_001,
        outcome: "first",
        baseImpactBps: 2_001,
        impactBps: 1_001,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: third.player.company.id,
        beforeQuote: 10_000,
        quote: 8_999,
        outcome: "last",
        baseImpactBps: -2_001,
        impactBps: -1_001,
        lastPlace: false,
        lastPlaceChoice: null,
      },
    ]);
    for (const change of preview.changes) {
      expect(Number.isSafeInteger(change.impactBps)).toBe(true);
    }

    const settle = {
      outcomes: resultOutcomes,
      difficulty: "normal",
      expectedRevision: preview.revision,
      idempotencyKey: "settle-half-boundary",
    };
    const response = await hostPost(`${gamePath}/settle`, settle);
    expect(response.statusCode).toBe(200);
    const event = response.json<Settlement>();
    expect(event.changes).toEqual([
      {
        companyId: outcomes[0].companyId,
        beforeQuote: 10_000,
        quote: 11_001,
      },
      {
        companyId: third.player.company.id,
        beforeQuote: 10_000,
        quote: 8_999,
      },
    ]);
    const retry = await hostPost(`${gamePath}/settle`, settle);
    expect(retry.statusCode).toBe(200);
    expect(retry.json<Settlement>()).toEqual(event);
    const conflict = await hostPost(`${gamePath}/settle`, {
      ...settle,
      difficulty: "easy",
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ error: "request_conflict" });

    const stored = db
      .prepare(
        "SELECT request_json AS requestJson FROM market_events WHERE party_id = ? AND id = ?",
      )
      .get(host.party.id, event.id) as { requestJson: string };
    expect(JSON.parse(stored.requestJson)).toMatchObject({
      difficulty: "normal",
      changes: [
        [outcomes[0].companyId, 1_001],
        [third.player.company.id, -1_001],
      ],
    });
    const publicAfter = await readPublic();
    expect(
      publicAfter.companies.find(({ id }) => id === outcomes[0].companyId),
    ).toMatchObject({ quote: 11_001, quoteRevision: event.revision });
    expect(
      publicAfter.companies.find(({ id }) => id === third.player.company.id),
    ).toMatchObject({ quote: 8_999, quoteRevision: event.revision });
  });
});

describe("activity difficulty persistence", () => {
  it("preserves committed scaled results and idempotent retries after restart", async () => {
    const directory = mkdtempSync(join(tmpdir(), "nyarsborsen-difficulty-"));
    const file = join(directory, "party.sqlite");
    let app = createApp(undefined, openDatabase(file), { hostSecret });
    try {
      const created = await app.inject({
        method: "POST",
        url: endpoint,
        payload: { name: "Vinterbörsen", hostSecret },
      });
      expect(created.statusCode).toBe(201);
      const host = created.json<LobbyHost & { token: string }>();
      const partyPath = `${endpoint}/${host.party.id}`;
      const joined = await app.inject({
        method: "POST",
        url: `${endpoint}/join`,
        payload: {
          joinCode: host.party.joinCode,
          name: "Snöflingan",
          companyName: "Flinga AB",
        },
      });
      expect(joined.statusCode).toBe(201);
      const player = joined.json<LobbyPlayer & { token: string }>();
      const send = (path: string, payload: object) =>
        app.inject({
          method: "POST",
          url: `${partyPath}${path}`,
          headers: auth(host.token),
          payload,
        });
      expect((await send("/roster", { locked: true })).statusCode).toBe(200);
      expect(
        (
          await send("/market/status", {
            state: "open",
            idempotencyKey: "persist-open",
          })
        ).statusCode,
      ).toBe(200);
      const gameResponse = await send("/games", {
        name: gameName,
        idempotencyKey: "persist-game",
      });
      expect(gameResponse.statusCode).toBe(200);
      const game = gameResponse.json<Game>();
      expect(
        (
          await send("/market/status", {
            state: "halted",
            reason: "Pappersstafetten börjar",
            idempotencyKey: "persist-halt",
          })
        ).statusCode,
      ).toBe(200);
      const outcomes = [
        { companyId: player.player.company.id, outcome: "first" },
      ];
      const previewResponse = await send(`/games/${game.id}/preview`, {
        outcomes,
        difficulty: "easy",
      });
      expect(previewResponse.statusCode).toBe(200);
      const preview = previewResponse.json<Preview>();
      const settle = {
        outcomes,
        difficulty: "easy",
        expectedRevision: preview.revision,
        idempotencyKey: "persist-settle",
      };
      const settledResponse = await send(`/games/${game.id}/settle`, settle);
      expect(settledResponse.statusCode).toBe(200);
      const event = settledResponse.json<Settlement>();
      expect(event.changes).toEqual([
        {
          companyId: player.player.company.id,
          beforeQuote: 10_000,
          quote: 10_500,
        },
      ]);

      await app.close();
      app = createApp(undefined, openDatabase(file), { hostSecret });
      const retry = await app.inject({
        method: "POST",
        url: `${partyPath}/games/${game.id}/settle`,
        headers: auth(host.token),
        payload: settle,
      });
      expect(retry.statusCode).toBe(200);
      expect(retry.json<Settlement>()).toEqual(event);
      const publicSnapshot = await app.inject(`${partyPath}/public`);
      expect(publicSnapshot.statusCode).toBe(200);
      expect(
        publicSnapshot
          .json<PublicParty>()
          .companies.find(({ id }) => id === player.player.company.id),
      ).toMatchObject({ quote: 10_500, quoteRevision: event.revision });
      expect(
        app.db?.prepare("SELECT state FROM games WHERE id = ?").get(game.id),
      ).toEqual({ state: "settled" });
      expect(
        app.db?.prepare("SELECT count(*) AS total FROM game_results").get(),
      ).toEqual({ total: 1 });
      expect(
        app.db
          ?.prepare(
            "SELECT count(*) AS total FROM market_events WHERE game_id = ?",
          )
          .get(game.id),
      ).toEqual({ total: 1 });
      const storedAudit = app.db
        ?.prepare(
          "SELECT request_json AS requestJson FROM market_events WHERE id = ?",
        )
        .get(event.id) as { requestJson: string } | undefined;
      expect(JSON.parse(storedAudit?.requestJson ?? "{}")).toMatchObject({
        difficulty: "easy",
        changes: [[player.player.company.id, 500]],
      });
    } finally {
      await app.close().catch(() => {});
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
