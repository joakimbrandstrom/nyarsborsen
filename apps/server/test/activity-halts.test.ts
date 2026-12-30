import { DEFAULT_MARKET_RULES } from "@nyarsborsen/shared";
import type {
  LobbyHost,
  LobbyPlayer,
  PublicParty,
} from "@nyarsborsen/shared/lobby";
import type { PublicSnapshot } from "@nyarsborsen/shared/live";
import type { TradeReceipt } from "@nyarsborsen/shared/trading";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";

const endpoint = "/api/parties";
const hostSecret = "fictional-activity-halt-secret";
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

type Game = {
  id: string;
  name: string;
  state: string;
  activityState: string;
  startedAt: string | null;
  closedAt: string | null;
  cancelledAt: string | null;
};

type Setup = Awaited<ReturnType<typeof createSetup>>;

async function createSetup(
  app: ReturnType<typeof createApp>,
  host: LobbyHost & { token: string },
  players: (LobbyPlayer & { token: string })[],
) {
  const partyPath = `${endpoint}/${host.party.id}`;
  const hostPost = (path: string, payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: `${partyPath}${path}`,
      headers: auth(host.token),
      payload,
    });
  const publicSnapshot = async () => {
    const response = await app.inject(`${partyPath}/snapshot/public`);
    expect(response.statusCode).toBe(200);
    return response.json<PublicSnapshot>();
  };
  const trade = (
    token: string,
    companyId: string,
    side: "buy" | "sell",
    key: string,
    quote = 10_000,
    revision = 0,
  ) =>
    app.inject({
      method: "POST",
      url: `${partyPath}/trades`,
      headers: auth(token),
      payload: {
        companyId,
        side,
        quantity: 1,
        expectedQuote: quote,
        expectedQuoteRevision: revision,
        idempotencyKey: key,
      },
    });
  let gameCounter = 0;
  const createGame = async (
    name: string,
    key = `create-game-${++gameCounter}`,
  ) => {
    const response = await hostPost("/games", { name, idempotencyKey: key });
    expect(response.statusCode).toBe(200);
    return response.json<Game>();
  };
  const startGame = (gameId: string, key: string) =>
    hostPost(`/games/${gameId}/start`, { idempotencyKey: key });
  const closeGame = (gameId: string, key: string) =>
    hostPost(`/games/${gameId}/close`, { idempotencyKey: key });
  const cancelGame = (gameId: string, key: string) =>
    hostPost(`/games/${gameId}/cancel`, { idempotencyKey: key });
  return {
    app,
    host,
    players,
    partyPath,
    hostPost,
    publicSnapshot,
    trade,
    createGame,
    startGame,
    closeGame,
    cancelGame,
  };
}

async function setupApp(
  app: ReturnType<typeof createApp>,
  options: { openMarket?: boolean } = {},
): Promise<Setup> {
  const created = await app.inject({
    method: "POST",
    url: endpoint,
    payload: { name: "Aktivitetsbörsen", hostSecret },
  });
  expect(created.statusCode).toBe(201);
  const host = created.json<LobbyHost & { token: string }>();
  async function join(name: string, companyName: string) {
    const response = await app.inject({
      method: "POST",
      url: `${endpoint}/join`,
      payload: { joinCode: host.party.joinCode, name, companyName },
    });
    expect(response.statusCode).toBe(201);
    return response.json<LobbyPlayer & { token: string }>();
  }
  const players = [
    await join("Snöflingan", "Flinga AB"),
    await join("Norrskenet", "Midnatt AB"),
    await join("Gnistan", "Iskristall AB"),
  ];
  const setup = await createSetup(app, host, players);
  if (options.openMarket !== false) {
    const opening = await setup.hostPost("/market/status", {
      state: "open",
      idempotencyKey: "open-market",
    });
    expect(opening.statusCode).toBe(200);
  }
  return setup;
}

function createTestApp() {
  return createApp(undefined, openDatabase(":memory:"), { hostSecret });
}

describe("activity-driven trading halts", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    app = createTestApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it("halts both sides on start, keeps settlement halted and reopens on close", async () => {
    const {
      partyPath,
      players,
      hostPost,
      publicSnapshot,
      trade,
      createGame,
      startGame,
      closeGame,
    } = await setupApp(app);
    const target = players[0].player.company.id;
    const game = await createGame("Pappersstafetten");

    await hostPost("/market/status", {
      state: "halted",
      reason: "temporary",
      idempotencyKey: "temporary-halt",
    });
    await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "reopen-before-activity",
    });
    expect(
      (await trade(players[2].token, target, "buy", "buy-before-start"))
        .statusCode,
    ).toBe(200);

    const started = await startGame(game.id, "start-1");
    expect(started.statusCode).toBe(200);
    expect(started.json<Game>()).toMatchObject({
      id: game.id,
      state: "announced",
      activityState: "active",
    });
    expect(started.json<Game>().startedAt).not.toBeNull();
    const retryStart = await startGame(game.id, "start-1");
    expect(retryStart.statusCode).toBe(200);
    expect(retryStart.json<Game>()).toEqual(started.json<Game>());
    const conflictStart = await startGame(game.id, "start-2");
    expect(conflictStart.statusCode).toBe(409);
    expect(conflictStart.json()).toMatchObject({
      error: "activity_already_started",
    });

    const halted = await publicSnapshot();
    expect(halted.party.state).toBe("halted");
    expect(halted.party.marketStatus).toMatchObject({
      state: "halted",
      tradingOpen: false,
      manualHalt: false,
      activityHalt: true,
      canReopen: false,
    });
    expect(halted.activeActivity).toMatchObject({
      id: game.id,
      name: "Pappersstafetten",
    });
    expect(halted.news[0]?.reason).toContain("Pappersstafetten");

    const blockedBuy = await trade(
      players[2].token,
      target,
      "buy",
      "buy-during-activity",
    );
    expect(blockedBuy.statusCode).toBe(409);
    expect(blockedBuy.json()).toMatchObject({ error: "market_not_open" });
    expect(blockedBuy.json().message).toContain("aktivitet");
    const blockedSell = await trade(
      players[2].token,
      target,
      "sell",
      "sell-during-activity",
    );
    expect(blockedSell.statusCode).toBe(409);
    expect(blockedSell.json()).toMatchObject({ error: "market_not_open" });
    expect(
      (await app.inject(`${partyPath}/snapshot/public`)).json<PublicSnapshot>()
        .tradeTotals,
    ).toContainEqual({ companyId: target, bought: "1", sold: "0" });

    const outcomes = [
      { companyId: target, outcome: "first" as const },
      { companyId: players[1].player.company.id, outcome: "second" as const },
    ];
    const preview = await hostPost(`/games/${game.id}/preview`, { outcomes });
    expect(preview.statusCode).toBe(200);
    expect((await publicSnapshot()).party.state).toBe("halted");

    const settled = await hostPost(`/games/${game.id}/settle`, {
      outcomes,
      expectedRevision: preview.json<{ revision: number }>().revision,
      idempotencyKey: "settle-activity",
    });
    expect(settled.statusCode).toBe(200);
    const afterSettle = await publicSnapshot();
    expect(afterSettle.party.state).toBe("halted");
    expect(afterSettle.activeActivity?.name).toBe("Pappersstafetten");
    expect(
      (await trade(players[2].token, target, "sell", "sell-after-settle"))
        .statusCode,
    ).toBe(409);

    const deniedReopen = await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "manual-reopen-during-activity",
    });
    expect(deniedReopen.statusCode).toBe(409);
    expect(deniedReopen.json()).toMatchObject({ error: "activity_active" });
    expect(deniedReopen.json().message).toContain("Pappersstafetten");
    expect((await publicSnapshot()).party.state).toBe("halted");

    const retryStartAfterSettle = await startGame(game.id, "start-1");
    expect(retryStartAfterSettle.statusCode).toBe(200);
    expect(retryStartAfterSettle.json<Game>()).toMatchObject({
      id: game.id,
      startedAt: started.json<Game>().startedAt,
      activityState: "active",
    });

    const closed = await closeGame(game.id, "close-1");
    expect(closed.statusCode).toBe(200);
    expect(closed.json<Game>()).toMatchObject({
      state: "settled",
      activityState: "closed",
    });
    const reopened = await publicSnapshot();
    expect(reopened.party.state).toBe("open");
    expect(reopened.party.marketStatus).toMatchObject({
      state: "open",
      tradingOpen: true,
      manualHalt: false,
      activityHalt: false,
    });
    expect(reopened.activeActivity).toBeNull();
    const retryClose = await closeGame(game.id, "close-1");
    expect(retryClose.statusCode).toBe(200);
    expect(retryClose.json<Game>()).toEqual(closed.json<Game>());
    const conflictClose = await closeGame(game.id, "close-2");
    expect(conflictClose.statusCode).toBe(409);
    expect(conflictClose.json()).toMatchObject({
      error: "activity_already_closed",
    });

    const event = settled.json<{ revision: number }>();
    const sale = await trade(
      players[2].token,
      target,
      "sell",
      "sell-after-close",
      12_000,
      event.revision,
    );
    expect(sale.statusCode).toBe(200);
    expect(sale.json<TradeReceipt>()).toMatchObject({
      total: 12_000,
      holdingQuantity: 0,
    });
  });

  it("cancelling an active activity restores trading and closing a cancelled activity is safe", async () => {
    const {
      players,
      publicSnapshot,
      trade,
      createGame,
      startGame,
      cancelGame,
      closeGame,
    } = await setupApp(app);
    const target = players[0].player.company.id;
    const game = await createGame("Stjärnbanan");
    const started = await startGame(game.id, "start-cancel");
    expect(started.statusCode).toBe(200);
    expect((await publicSnapshot()).party.state).toBe("halted");

    const cancelled = await cancelGame(game.id, "cancel-1");
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json<Game>()).toMatchObject({
      state: "cancelled",
      activityState: "cancelled",
    });
    expect(cancelled.json<Game>().cancelledAt).not.toBeNull();
    const afterCancel = await publicSnapshot();
    expect(afterCancel.party.state).toBe("open");
    expect(afterCancel.activeActivity).toBeNull();
    expect(
      (await trade(players[2].token, target, "buy", "buy-after-cancel"))
        .statusCode,
    ).toBe(200);

    const retryCancel = await cancelGame(game.id, "cancel-1");
    expect(retryCancel.statusCode).toBe(200);
    expect(retryCancel.json<Game>()).toEqual(cancelled.json<Game>());
    const conflictCancel = await cancelGame(game.id, "cancel-2");
    expect(conflictCancel.statusCode).toBe(409);
    expect(conflictCancel.json()).toMatchObject({
      error: "activity_already_cancelled",
    });

    const closed = await closeGame(game.id, "close-cancelled");
    expect(closed.statusCode).toBe(200);
    expect(closed.json<Game>()).toMatchObject({
      state: "cancelled",
      activityState: "cancelled",
    });
    expect(closed.json<Game>().closedAt).not.toBeNull();
    expect((await publicSnapshot()).party.state).toBe("open");
  });

  it("preserves manual halts before and during an activity", async () => {
    const { hostPost, publicSnapshot, createGame, startGame, closeGame } =
      await setupApp(app);
    const marginal = await createGame("Manual före start");
    expect(
      (
        await hostPost("/market/status", {
          state: "halted",
          reason: "Manuell paus",
          idempotencyKey: "manual-before",
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await startGame(marginal.id, "start-manual-before")).statusCode,
    ).toBe(200);
    const duringManual = await publicSnapshot();
    expect(duringManual.party.state).toBe("halted");
    expect(duringManual.party.marketStatus).toMatchObject({
      manualHalt: true,
      activityHalt: true,
    });
    // Cancel releases the activity halt, but the manual halt remains.
    expect(
      (
        await hostPost(`/games/${marginal.id}/cancel`, {
          idempotencyKey: "cancel-manual-before",
        })
      ).statusCode,
    ).toBe(200);
    const afterCancel = await publicSnapshot();
    expect(afterCancel.party.state).toBe("halted");
    expect(afterCancel.party.marketStatus).toMatchObject({
      manualHalt: true,
      activityHalt: false,
    });
    expect(afterCancel.activeActivity).toBeNull();
    expect(
      (
        await hostPost("/market/status", {
          state: "open",
          idempotencyKey: "manual-open-after-cancel",
        })
      ).statusCode,
    ).toBe(200);
    expect((await publicSnapshot()).party.state).toBe("open");

    const manualDuring = await createGame("Manual under aktivitet");
    expect(
      (await startGame(manualDuring.id, "start-manual-during")).statusCode,
    ).toBe(200);
    expect(
      (
        await hostPost("/market/status", {
          state: "halted",
          reason: "Manuell paus under aktivitet",
          idempotencyKey: "manual-during",
        })
      ).statusCode,
    ).toBe(200);
    const both = await publicSnapshot();
    expect(both.party.marketStatus).toMatchObject({
      manualHalt: true,
      activityHalt: true,
    });
    // Settle then close the activity; manual hold must remain.
    const outcomes = [
      { companyId: both.party.companies[0]!.id, outcome: "first" as const },
    ];
    const preview = await hostPost(`/games/${manualDuring.id}/preview`, {
      outcomes,
    });
    expect(preview.statusCode).toBe(200);
    expect(
      (
        await hostPost(`/games/${manualDuring.id}/settle`, {
          outcomes,
          expectedRevision: preview.json<{ revision: number }>().revision,
          idempotencyKey: "settle-manual-during",
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await closeGame(manualDuring.id, "close-manual-during")).statusCode,
    ).toBe(200);
    const closed = await publicSnapshot();
    expect(closed.party.state).toBe("halted");
    expect(closed.party.marketStatus).toMatchObject({
      manualHalt: true,
      activityHalt: false,
    });
    expect(
      (
        await hostPost("/market/status", {
          state: "open",
          idempotencyKey: "manual-open-final",
        })
      ).statusCode,
    ).toBe(200);
    expect((await publicSnapshot()).party.state).toBe("open");
  });

  it("keeps the activity halt through corrections and optional events", async () => {
    const {
      hostPost,
      publicSnapshot,
      trade,
      players,
      createGame,
      startGame,
      cancelGame,
    } = await setupApp(app, { openMarket: false });
    const rules = {
      ...DEFAULT_MARKET_RULES,
      optionalEvents: {
        ...DEFAULT_MARKET_RULES.optionalEvents,
        insider: true,
      },
    };
    expect((await hostPost("/market/rules", rules)).statusCode).toBe(200);
    expect(
      (
        await hostPost("/market/status", {
          state: "open",
          idempotencyKey: "open-for-corrections",
        })
      ).statusCode,
    ).toBe(200);
    const target = players[0].player.company.id;
    const game = await createGame("Rättelseaktivitet");
    expect((await startGame(game.id, "start-corrections")).statusCode).toBe(
      200,
    );

    const correction = {
      reason: "Rättelse under aktivitet",
      changes: [{ companyId: target, impactBps: 1000 }],
      idempotencyKey: "correction-during-activity",
    };
    const preview = await hostPost("/market/corrections/preview", correction);
    expect(preview.statusCode).toBe(200);
    const settledCorrection = await hostPost("/market/corrections/settle", {
      ...correction,
      expectedRevision: preview.json<{ revision: number }>().revision,
    });
    expect(settledCorrection.statusCode).toBe(200);

    const launch = await hostPost("/optional-events/launch", {
      type: "insider",
      participantId: players[0].player.id,
      category: "knowledge",
      idempotencyKey: "insider-during-activity",
    });
    expect(launch.statusCode).toBe(200);
    const event = launch.json<{ id: string }>();
    const beforeEventSettle = await publicSnapshot();
    const settledEvent = await hostPost(`/optional-events/${event.id}/settle`, {
      expectedRevision: beforeEventSettle.party.revision,
      idempotencyKey: "settle-insider-during-activity",
    });
    expect(settledEvent.statusCode).toBe(200);

    let snapshot = await publicSnapshot();
    expect(snapshot.party.state).toBe("halted");
    expect(snapshot.activeActivity?.id).toBe(game.id);
    expect(
      (
        await trade(
          players[1].token,
          target,
          "buy",
          "blocked-after-correction",
          10_000,
          1,
        )
      ).statusCode,
    ).toBe(409);

    expect((await cancelGame(game.id, "cancel-corrections")).statusCode).toBe(
      200,
    );
    snapshot = await publicSnapshot();
    expect(snapshot.party.state).toBe("open");
    expect(snapshot.activeActivity).toBeNull();
  });

  it("keeps a permanently closed market closed after an activity closes", async () => {
    const { hostPost, publicSnapshot, createGame, startGame, closeGame } =
      await setupApp(app);
    const game = await createGame("Finalstängning");
    expect((await startGame(game.id, "start-final")).statusCode).toBe(200);
    const earlyClose = await hostPost("/market/close", {
      expectedRevision: (await publicSnapshot()).party.revision,
      idempotencyKey: "close-market-results-pending",
    });
    expect(earlyClose.statusCode).toBe(409);
    expect(earlyClose.json()).toMatchObject({
      error: "activity_results_pending",
    });
    const preview = await hostPost(`/games/${game.id}/preview`, {
      outcomes: [
        {
          companyId: (await publicSnapshot()).party.companies[0]!.id,
          outcome: "first",
        },
      ],
    });
    expect(preview.statusCode).toBe(200);
    expect(
      (
        await hostPost(`/games/${game.id}/settle`, {
          outcomes: [
            {
              companyId: (await publicSnapshot()).party.companies[0]!.id,
              outcome: "first",
            },
          ],
          expectedRevision: preview.json<{ revision: number }>().revision,
          idempotencyKey: "settle-final",
        })
      ).statusCode,
    ).toBe(200);
    const beforeClose = await publicSnapshot();
    const closedMarket = await hostPost("/market/close", {
      expectedRevision: beforeClose.party.revision,
      idempotencyKey: "close-market-final",
    });
    expect(closedMarket.statusCode).toBe(200);
    expect((await publicSnapshot()).party.state).toBe("closed");

    expect(
      (await closeGame(game.id, "close-activity-after-final")).statusCode,
    ).toBe(200);
    const afterActivityClose = await publicSnapshot();
    expect(afterActivityClose.party.state).toBe("closed");
    expect(afterActivityClose.activeActivity).toBeNull();
    const reopen = await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "reopen-after-final",
    });
    expect(reopen.statusCode).toBe(409);
    expect(reopen.json()).toMatchObject({
      error: "invalid_market_transition",
    });
    expect((await publicSnapshot()).party.state).toBe("closed");
  });

  it("allows only one active activity and serializes concurrent trades with start", async () => {
    const {
      players,
      publicSnapshot,
      trade,
      createGame,
      startGame,
      cancelGame,
    } = await setupApp(app);
    const first = await createGame("Första aktiviteten");
    const second = await createGame("Andra aktiviteten");
    const target = players[0].player.company.id;

    const [startFirst, startSecond] = await Promise.all([
      startGame(first.id, "concurrent-start-first"),
      startGame(second.id, "concurrent-start-second"),
    ]);
    const successfulStarts = [startFirst, startSecond].filter(
      (response) => response.statusCode === 200,
    );
    const rejectedStarts = [startFirst, startSecond].filter(
      (response) => response.statusCode === 409,
    );
    expect(successfulStarts).toHaveLength(1);
    expect(rejectedStarts).toHaveLength(1);
    expect(rejectedStarts[0]!.json()).toMatchObject({
      error: "activity_active",
    });
    const activeId = successfulStarts[0]!.json<Game>().id;
    const otherId = activeId === first.id ? second.id : first.id;

    const tradeResponses = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        trade(
          players[2].token,
          target,
          index % 2 === 0 ? "buy" : "sell",
          `concurrent-trade-${index}`,
        ),
      ),
    );
    for (const response of tradeResponses) {
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ error: "market_not_open" });
    }
    const snapshot = await publicSnapshot();
    expect(snapshot.party.state).toBe("halted");
    expect(snapshot.tradeTotals).toContainEqual({
      companyId: target,
      bought: "0",
      sold: "0",
    });

    expect(
      (await startGame(otherId, "start-second-after-active")).statusCode,
    ).toBe(409);
    expect((await cancelGame(activeId, "cancel-active")).statusCode).toBe(200);
    const afterCancel = await publicSnapshot();
    expect(afterCancel.party.state).toBe("open");
    expect((await startGame(otherId, "start-second-now")).statusCode).toBe(200);
    expect((await publicSnapshot()).activeActivity?.id).toBe(otherId);
  });

  it("serializes trades racing activity start and close without partial commits", async () => {
    const {
      players,
      hostPost,
      publicSnapshot,
      trade,
      createGame,
      startGame,
      closeGame,
    } = await setupApp(app);
    const game = await createGame("Kapplöpningen");
    const target = players[0].player.company.id;
    const buy = (key: string) => trade(players[2].token, target, "buy", key);

    const startRace = await Promise.all([
      startGame(game.id, "race-start"),
      ...Array.from({ length: 8 }, (_, index) =>
        buy(`race-start-buy-${index}`),
      ),
    ]);
    expect(startRace[0]!.statusCode).toBe(200);
    let committedBeforeStart = 0;
    for (const response of startRace.slice(1)) {
      expect([200, 409]).toContain(response.statusCode);
      if (response.statusCode === 200) {
        committedBeforeStart += 1;
        expect(response.json<TradeReceipt>().quantity).toBe(1);
      } else {
        expect(response.json()).toMatchObject({ error: "market_not_open" });
      }
    }
    const halted = await publicSnapshot();
    expect(halted.party.state).toBe("halted");
    expect(halted.tradeTotals).toContainEqual({
      companyId: target,
      bought: String(committedBeforeStart),
      sold: "0",
    });
    expect((await buy("race-after-start")).statusCode).toBe(409);

    const preview = await hostPost(`/games/${game.id}/preview`, {
      outcomes: [{ companyId: target, outcome: "first" }],
    });
    expect(preview.statusCode).toBe(200);
    const settleResponse = await hostPost(`/games/${game.id}/settle`, {
      outcomes: [{ companyId: target, outcome: "first" }],
      expectedRevision: preview.json<{ revision: number }>().revision,
      idempotencyKey: "race-settle",
    });
    expect(settleResponse.statusCode).toBe(200);
    const settledRevision = settleResponse.json<{ revision: number }>()
      .revision;

    const closeRace = await Promise.all([
      closeGame(game.id, "race-close"),
      ...Array.from({ length: 8 }, (_, index) =>
        trade(
          players[2].token,
          target,
          "buy",
          `race-close-buy-${index}`,
          12_000,
          settledRevision,
        ),
      ),
    ]);
    expect(closeRace[0]!.statusCode).toBe(200);
    let committedAfterClose = 0;
    for (const response of closeRace.slice(1)) {
      expect([200, 409]).toContain(response.statusCode);
      if (response.statusCode === 200) committedAfterClose += 1;
      else expect(response.json()).toMatchObject({ error: "market_not_open" });
    }
    const reopened = await publicSnapshot();
    expect(reopened.party.state).toBe("open");
    expect(reopened.tradeTotals).toContainEqual({
      companyId: target,
      bought: String(committedBeforeStart + committedAfterClose),
      sold: "0",
    });
  });

  it("recovers active halt state after restart and releases it on close", async () => {
    const directory = mkdtempSync(join(tmpdir(), "nyarsborsen-activity-"));
    const path = join(directory, "party.sqlite");
    try {
      let persistedToken = "";
      let persistedPlayerToken = "";
      let persistedPartyPath = "";
      let gameId = "";
      let target = "";
      {
        const fileDb = openDatabase(path);
        const fileApp = createApp(undefined, fileDb, { hostSecret });
        const setup = await setupApp(fileApp);
        persistedToken = setup.host.token;
        persistedPlayerToken = setup.players[2]!.token;
        persistedPartyPath = setup.partyPath;
        target = setup.players[0].player.company.id;
        const game = await setup.createGame("Överlevnad");
        gameId = game.id;
        expect(
          (await setup.startGame(game.id, "start-before-restart")).statusCode,
        ).toBe(200);
        expect((await setup.publicSnapshot()).party.state).toBe("halted");
        await fileApp.close();
      }

      {
        const restartedDb = openDatabase(path);
        const restartedApp = createApp(undefined, restartedDb, { hostSecret });
        try {
          const snapshotResponse = await restartedApp.inject(
            `${persistedPartyPath}/snapshot/public`,
          );
          expect(snapshotResponse.statusCode).toBe(200);
          const snapshot = snapshotResponse.json<PublicSnapshot>();
          expect(snapshot.party.state).toBe("halted");
          expect(snapshot.marketStatus).toMatchObject({
            activityHalt: true,
            tradingOpen: false,
          });
          expect(snapshot.activeActivity).toMatchObject({
            id: gameId,
            name: "Överlevnad",
          });
          const blocked = await restartedApp.inject({
            method: "POST",
            url: `${persistedPartyPath}/trades`,
            headers: auth(persistedPlayerToken),
            payload: {
              companyId: target,
              side: "buy",
              quantity: 1,
              expectedQuote: 10_000,
              expectedQuoteRevision: 0,
              idempotencyKey: "trade-after-restart",
            },
          });
          expect(blocked.statusCode).toBe(409);
          expect(blocked.json()).toMatchObject({ error: "market_not_open" });

          const preview = await restartedApp.inject({
            method: "POST",
            url: `${persistedPartyPath}/games/${gameId}/preview`,
            headers: auth(persistedToken),
            payload: {
              outcomes: [{ companyId: target, outcome: "first" }],
            },
          });
          expect(preview.statusCode).toBe(200);
          const settled = await restartedApp.inject({
            method: "POST",
            url: `${persistedPartyPath}/games/${gameId}/settle`,
            headers: auth(persistedToken),
            payload: {
              outcomes: [{ companyId: target, outcome: "first" }],
              expectedRevision: preview.json<{ revision: number }>().revision,
              idempotencyKey: "settle-after-restart",
            },
          });
          expect(settled.statusCode).toBe(200);
          const closed = await restartedApp.inject({
            method: "POST",
            url: `${persistedPartyPath}/games/${gameId}/close`,
            headers: auth(persistedToken),
            payload: { idempotencyKey: "close-after-restart" },
          });
          expect(closed.statusCode).toBe(200);
          const reopened = (
            await restartedApp.inject(`${persistedPartyPath}/snapshot/public`)
          ).json<PublicSnapshot>();
          expect(reopened.party.state).toBe("open");
          expect(reopened.activeActivity).toBeNull();
          const retryStart = await restartedApp.inject({
            method: "POST",
            url: `${persistedPartyPath}/games/${gameId}/start`,
            headers: auth(persistedToken),
            payload: { idempotencyKey: "start-before-restart" },
          });
          expect(retryStart.statusCode).toBe(200);
          expect(retryStart.json<Game>().activityState).toBe("closed");
        } finally {
          await restartedApp.close();
        }
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects starting or closing activities in invalid lifecycle states", async () => {
    const {
      hostPost,
      createGame,
      startGame,
      closeGame,
      cancelGame,
      publicSnapshot,
    } = await setupApp(app);
    const announced = await createGame("Väntande");
    const closeNotStarted = await closeGame(announced.id, "close-not-started");
    expect(closeNotStarted.statusCode).toBe(409);
    expect(closeNotStarted.json()).toMatchObject({
      error: "activity_not_started",
    });
    const started = await startGame(announced.id, "start-invalid");
    expect(started.statusCode).toBe(200);
    const closeUnsettled = await closeGame(announced.id, "close-unsettled");
    expect(closeUnsettled.statusCode).toBe(409);
    expect(closeUnsettled.json()).toMatchObject({
      error: "activity_results_pending",
    });
    const preview = await hostPost(`/games/${announced.id}/preview`, {
      outcomes: [
        {
          companyId: (await publicSnapshot()).party.companies[0]!.id,
          outcome: "first",
        },
      ],
    });
    expect(preview.statusCode).toBe(200);
    expect(
      (
        await hostPost(`/games/${announced.id}/settle`, {
          outcomes: [
            {
              companyId: (await publicSnapshot()).party.companies[0]!.id,
              outcome: "first",
            },
          ],
          expectedRevision: preview.json<{ revision: number }>().revision,
          idempotencyKey: "settle-invalid",
        })
      ).statusCode,
    ).toBe(200);
    const cancelSettled = await cancelGame(announced.id, "cancel-settled");
    expect(cancelSettled.statusCode).toBe(409);
    expect(cancelSettled.json()).toMatchObject({
      error: "activity_already_settled",
    });
    const otherGame = await createGame("Annan aktivitet");
    const reusedKey = await startGame(otherGame.id, "start-invalid");
    expect(reusedKey.statusCode).toBe(409);
    expect(reusedKey.json()).toMatchObject({ error: "request_conflict" });
    const startedLobby = await setupApp(app, { openMarket: false });
    const lobbyGame = await startedLobby.createGame("Lobbyaktivitet");
    const lobbyStart = await startedLobby.startGame(
      lobbyGame.id,
      "start-lobby",
    );
    expect(lobbyStart.statusCode).toBe(409);
    expect(lobbyStart.json()).toMatchObject({ error: "activity_unavailable" });
    const partyResponse = await app.inject(`${startedLobby.partyPath}/public`);
    expect(partyResponse.statusCode).toBe(200);
    expect(partyResponse.json<PublicParty>().state).toBe("lobby");
  });
});
