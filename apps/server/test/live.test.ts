import { setTimeout as deadline } from "node:timers/promises";
import type {
  HostSnapshot,
  PlayerSnapshot,
  PublicSnapshot,
} from "@nyarsborsen/shared/live";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import type { TradeReceipt } from "@nyarsborsen/shared/trading";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";
import { applyQuoteEvent } from "../src/market/events.js";

const endpoint = "/api/parties";
const hostSecret = "fictional-live-host-credential";
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

type Host = LobbyHost & { token: string };
type Player = LobbyPlayer & { token: string };

describe("live party synchronization", () => {
  let app: ReturnType<typeof createApp>;
  let database: ReturnType<typeof openDatabase>;

  beforeEach(() => {
    database = openDatabase(":memory:");
    app = createApp(undefined, database, { hostSecret });
  });

  afterEach(async () => {
    await app.close();
  });

  async function createParty(name: string) {
    const response = await app.inject({
      method: "POST",
      url: endpoint,
      payload: { name, hostSecret },
    });
    expect(response.statusCode).toBe(201);
    return response.json<Host>();
  }

  async function joinParty(host: Host, name: string, companyName: string) {
    const response = await app.inject({
      method: "POST",
      url: `${endpoint}/join`,
      payload: { joinCode: host.party.joinCode, name, companyName },
    });
    expect(response.statusCode).toBe(201);
    return response.json<Player>();
  }

  async function setup() {
    const host = await createParty("Vinterbörsen");
    const partyPath = `${endpoint}/${host.party.id}`;
    const first = await joinParty(host, "Snöflingan", "Flinga AB");
    const second = await joinParty(host, "Norrskenet", "Midnatt AB");
    const third = await joinParty(host, "Gnistan", "Iskristall AB");

    async function hostPost(path: string, payload: Record<string, unknown>) {
      const response = await app.inject({
        method: "POST",
        url: `${partyPath}${path}`,
        headers: auth(host.token),
        payload,
      });
      expect(response.statusCode).toBe(200);
      return response;
    }

    async function publicSnapshot() {
      const response = await app.inject(`${partyPath}/snapshot/public`);
      expect(response.statusCode).toBe(200);
      return response.json<PublicSnapshot>();
    }

    async function playerSnapshot(player: Player) {
      const response = await app.inject({
        url: `${partyPath}/snapshot/player`,
        headers: auth(player.token),
      });
      expect(response.statusCode).toBe(200);
      return response.json<PlayerSnapshot>();
    }

    return {
      host,
      first,
      second,
      third,
      partyPath,
      hostPost,
      publicSnapshot,
      playerSnapshot,
    };
  }

  it("publishes only committed, party-scoped company trade totals", async () => {
    const { first, third, partyPath, hostPost, publicSnapshot } = await setup();
    const companyId = first.player.company.id;
    await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "totals-open",
    });
    expect((await publicSnapshot()).tradeTotals).toContainEqual({
      companyId,
      bought: "0",
      sold: "0",
    });

    const buy = {
      companyId,
      side: "buy",
      quantity: 3,
      expectedQuote: 10_000,
      expectedQuoteRevision: 0,
      idempotencyKey: "totals-buy",
    };
    async function trade(payload: Record<string, unknown>) {
      return app.inject({
        method: "POST",
        url: `${partyPath}/trades`,
        headers: auth(third.token),
        payload,
      });
    }

    expect((await trade(buy)).statusCode).toBe(200);
    expect((await trade(buy)).statusCode).toBe(200);
    expect(
      (
        await trade({
          ...buy,
          side: "sell",
          quantity: 1,
          idempotencyKey: "totals-sell",
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await trade({
          ...buy,
          side: "sell",
          quantity: 100,
          idempotencyKey: "totals-rejected",
        })
      ).statusCode,
    ).toBe(409);

    const totals = (await publicSnapshot()).tradeTotals;
    expect(totals).toContainEqual({ companyId, bought: "3", sold: "1" });
    expect(totals).toHaveLength(3);
    expect(
      totals.every(
        (item) => Object.keys(item).sort().join() === "bought,companyId,sold",
      ),
    ).toBe(true);
    expect(JSON.stringify(totals)).not.toContain(third.player.id);

    const other = await createParty("En annan börs");
    const otherOwner = await joinParty(other, "Månsken", "Ljus AB");
    const otherBuyer = await joinParty(other, "Flingan", "Frost AB");
    const otherPath = `${endpoint}/${other.party.id}`;
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${otherPath}/market/status`,
          headers: auth(other.token),
          payload: { state: "open", idempotencyKey: "other-open" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${otherPath}/trades`,
          headers: auth(otherBuyer.token),
          payload: {
            ...buy,
            companyId: otherOwner.player.company.id,
            quantity: 5,
            idempotencyKey: "other-buy",
          },
        })
      ).statusCode,
    ).toBe(200);
    const otherSnapshot = await app.inject(`${otherPath}/snapshot/public`);
    expect(otherSnapshot.json<PublicSnapshot>().tradeTotals).toEqual(
      expect.arrayContaining([
        {
          companyId: otherOwner.player.company.id,
          bought: "5",
          sold: "0",
        },
      ]),
    );
    expect((await publicSnapshot()).tradeTotals).toEqual(totals);
  });

  it("shows identical trade totals in player, host and public snapshots", async () => {
    const {
      host,
      first,
      second,
      third,
      partyPath,
      hostPost,
      publicSnapshot,
      playerSnapshot,
    } = await setup();
    const companyId = first.player.company.id;
    await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "scopes-open",
    });
    async function trade(payload: Record<string, unknown>) {
      return app.inject({
        method: "POST",
        url: `${partyPath}/trades`,
        headers: auth(third.token),
        payload,
      });
    }
    expect(
      (
        await trade({
          companyId,
          side: "buy",
          quantity: 3,
          expectedQuote: 10_000,
          expectedQuoteRevision: 0,
          idempotencyKey: "scopes-buy",
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await trade({
          companyId,
          side: "sell",
          quantity: 1,
          expectedQuote: 10_000,
          expectedQuoteRevision: 0,
          idempotencyKey: "scopes-sell",
        })
      ).statusCode,
    ).toBe(200);

    const publicData = await publicSnapshot();
    const traderSnapshot = await playerSnapshot(third);
    const bystanderSnapshot = await playerSnapshot(second);
    const hostResponse = await app.inject({
      url: `${partyPath}/snapshot/host`,
      headers: auth(host.token),
    });
    expect(hostResponse.statusCode).toBe(200);
    const hostData = hostResponse.json<HostSnapshot>();

    const expectedTotals = expect.arrayContaining([
      { companyId, bought: "3", sold: "1" },
    ]);
    expect(publicData.tradeTotals).toEqual(expectedTotals);
    expect(publicData.tradeTotals).toHaveLength(3);
    for (const snapshot of [
      traderSnapshot,
      bystanderSnapshot,
      hostData,
    ] as const) {
      expect(snapshot.tradeTotals).toEqual(publicData.tradeTotals);
    }
    // The totals are party-scoped even though only the trader holds shares.
    expect(traderSnapshot.portfolio.holdings).toMatchObject([
      { companyId, quantity: 2 },
    ]);
    expect(bystanderSnapshot.portfolio.holdings).toEqual([]);
  });

  it("counts each committed trade once across retries and rejections", async () => {
    const { first, third, partyPath, hostPost, publicSnapshot } = await setup();
    const companyId = first.player.company.id;
    await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "once-open",
    });
    const before = await publicSnapshot();
    const buy = {
      companyId,
      side: "buy",
      quantity: 3,
      expectedQuote: 10_000,
      expectedQuoteRevision: 0,
      idempotencyKey: "once-buy",
    };
    async function trade(payload: Record<string, unknown>) {
      return app.inject({
        method: "POST",
        url: `${partyPath}/trades`,
        headers: auth(third.token),
        payload,
      });
    }

    const accepted = await trade(buy);
    expect(accepted.statusCode).toBe(200);
    const receipt = accepted.json<TradeReceipt>();
    const afterBuy = await publicSnapshot();
    expect(afterBuy.party.revision).toBe(before.party.revision + 1);
    expect(afterBuy.tradeTotals).toContainEqual({
      companyId,
      bought: "3",
      sold: "0",
    });

    const retry = await trade(buy);
    expect(retry.statusCode).toBe(200);
    expect(retry.json<TradeReceipt>()).toEqual(receipt);
    const afterRetry = await publicSnapshot();
    expect(afterRetry.party.revision).toBe(afterBuy.party.revision);
    expect(afterRetry.tradeTotals).toEqual(afterBuy.tradeTotals);

    const stale = await trade({
      ...buy,
      expectedQuoteRevision: 42,
      idempotencyKey: "once-stale",
    });
    expect(stale.statusCode).toBe(409);
    const overSold = await trade({
      ...buy,
      side: "sell",
      quantity: 100,
      idempotencyKey: "once-overdraw",
    });
    expect(overSold.statusCode).toBe(409);
    const afterRejections = await publicSnapshot();
    expect(afterRejections.party.revision).toBe(afterBuy.party.revision);
    expect(afterRejections.tradeTotals).toEqual(afterBuy.tradeTotals);

    const next = await trade({
      ...buy,
      side: "sell",
      quantity: 1,
      idempotencyKey: "once-sell",
    });
    expect(next.statusCode).toBe(200);
    const afterSell = await publicSnapshot();
    expect(afterSell.party.revision).toBe(afterBuy.party.revision + 1);
    expect(afterSell.tradeTotals).toContainEqual({
      companyId,
      bought: "3",
      sold: "1",
    });
  });

  it("keeps committed trade totals visible while trading is halted", async () => {
    const { first, third, partyPath, hostPost, publicSnapshot } = await setup();
    const companyId = first.player.company.id;
    await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "halt-open",
    });
    const buy = {
      companyId,
      side: "buy",
      quantity: 3,
      expectedQuote: 10_000,
      expectedQuoteRevision: 0,
    };
    async function trade(payload: Record<string, unknown>) {
      return app.inject({
        method: "POST",
        url: `${partyPath}/trades`,
        headers: auth(third.token),
        payload,
      });
    }
    expect(
      (await trade({ ...buy, idempotencyKey: "halt-buy" })).statusCode,
    ).toBe(200);
    expect(
      (
        await trade({
          ...buy,
          side: "sell",
          quantity: 1,
          idempotencyKey: "halt-sell",
        })
      ).statusCode,
    ).toBe(200);
    const committed = await publicSnapshot();
    expect(committed.tradeTotals).toContainEqual({
      companyId,
      bought: "3",
      sold: "1",
    });

    await hostPost("/market/status", {
      state: "halted",
      reason: "Pappersstafetten börjar",
      idempotencyKey: "halt-market",
    });
    const halted = await publicSnapshot();
    expect(halted.party.state).toBe("halted");
    expect(halted.tradeTotals).toEqual(committed.tradeTotals);

    const rejected = await trade({
      ...buy,
      idempotencyKey: "halt-rejected",
    });
    expect(rejected.statusCode).toBe(409);
    expect((await publicSnapshot()).tradeTotals).toEqual(committed.tradeTotals);
  });

  it("keeps trade totals exact beyond SQLite's integer sum limit", async () => {
    const { first, third, publicSnapshot } = await setup();
    const insert = database.prepare(`
      INSERT INTO trades
        (party_id, id, participant_id, company_id, side, quantity, quote,
         quote_revision, idempotency_key, created_at)
      VALUES (?, ?, ?, ?, 'buy', ?, 1, 0, ?, ?)
    `);
    for (let index = 0; index < 1025; index++) {
      insert.run(
        first.party.id,
        `large-trade-${index}`,
        third.player.id,
        first.player.company.id,
        Number.MAX_SAFE_INTEGER,
        `large-key-${index}`,
        "2026-01-01T00:00:00.000Z",
      );
    }

    expect((await publicSnapshot()).tradeTotals).toContainEqual({
      companyId: first.player.company.id,
      bought: (BigInt(Number.MAX_SAFE_INTEGER) * 1025n).toString(),
      sold: "0",
    });
  });

  it("reflects committed trades and quote changes without publishing previews", async () => {
    const {
      first,
      second,
      third,
      partyPath,
      hostPost,
      publicSnapshot,
      playerSnapshot,
    } = await setup();

    await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "live-open",
    });
    const beforeTrade = await publicSnapshot();
    const trade = await app.inject({
      method: "POST",
      url: `${partyPath}/trades`,
      headers: auth(third.token),
      payload: {
        companyId: first.player.company.id,
        side: "buy",
        quantity: 2,
        expectedQuote: 10_000,
        expectedQuoteRevision: 0,
        idempotencyKey: "live-buy",
      },
    });
    expect(trade.statusCode).toBe(200);
    const afterTrade = await publicSnapshot();
    expect(afterTrade.party.revision).toBeGreaterThan(
      beforeTrade.party.revision,
    );
    expect(afterTrade.news).toEqual(beforeTrade.news);
    expect((await playerSnapshot(third)).portfolio).toMatchObject({
      cash: 980_000,
      netValue: "1000000",
      holdings: [
        { companyId: first.player.company.id, quantity: 2, value: "20000" },
      ],
    });

    const game = (
      await hostPost("/games", {
        name: "Pappersstafetten",
        idempotencyKey: "live-game",
      })
    ).json<{ id: string }>();
    expect((await publicSnapshot()).announcedGames).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: game.id, state: "announced" }),
      ]),
    );
    const halt = (
      await hostPost("/market/status", {
        state: "halted",
        reason: "Pappersstafetten börjar",
        idempotencyKey: "live-halt",
      })
    ).json<{ revision: number }>();
    const beforeSettlement = await publicSnapshot();
    expect(beforeSettlement.party.state).toBe("halted");
    expect(beforeSettlement.news).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "status",
          revision: halt.revision,
          reason: "Pappersstafetten börjar",
        }),
      ]),
    );

    const outcomes = [
      { companyId: first.player.company.id, outcome: "first" },
      {
        companyId: second.player.company.id,
        outcome: "custom",
        impactBps: -1_000,
      },
    ];
    await hostPost(`/games/${game.id}/preview`, { outcomes });
    expect(await publicSnapshot()).toEqual(beforeSettlement);
    const settlement = (
      await hostPost(`/games/${game.id}/settle`, {
        outcomes,
        expectedRevision: beforeSettlement.party.revision,
        idempotencyKey: "live-settlement",
      })
    ).json<{ id: string; revision: number }>();

    const afterSettlement = await publicSnapshot();
    expect(
      afterSettlement.announcedGames.some(({ id }) => id === game.id),
    ).toBe(false);
    expect(afterSettlement.news[0]).toMatchObject({
      id: settlement.id,
      revision: settlement.revision,
      kind: "game",
      changes: expect.arrayContaining([
        {
          companyId: first.player.company.id,
          beforeQuote: 10_000,
          quote: 12_000,
        },
        {
          companyId: second.player.company.id,
          beforeQuote: 10_000,
          quote: 9_000,
        },
      ]),
    });
    expect(afterSettlement.news.map(({ revision }) => revision)).toEqual(
      afterSettlement.news
        .map(({ revision }) => revision)
        .sort((a, b) => b - a),
    );
    expect(
      afterSettlement.news.every(({ createdAt }) =>
        Number.isFinite(Date.parse(createdAt)),
      ),
    ).toBe(true);
    expect(
      afterSettlement.history.find(
        ({ companyId }) => companyId === first.player.company.id,
      )?.points,
    ).toMatchObject([
      { revision: 0, quote: 10_000 },
      { revision: settlement.revision, quote: 12_000 },
    ]);
    expect(afterSettlement.standings[0]).toMatchObject({
      companyId: third.player.company.id,
      companyName: third.player.company.name,
      investorName: third.player.name,
      netValue: "1004000",
    });
    expect((await playerSnapshot(third)).portfolio.netValue).toBe("1004000");
  });

  it("preserves the revision-0 initial point and all quote events after many changes", async () => {
    const { host, first, hostPost, publicSnapshot } = await setup();
    await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "history-open",
    });
    const companyId = first.player.company.id;
    for (let index = 0; index < 70; index += 1) {
      applyQuoteEvent(database, host.party.id, {
        kind: "correction",
        reason: `Historikprov ${index + 1}`,
        idempotencyKey: `history-correction-${index + 1}`,
        changes: [
          {
            companyId,
            impactBps: index % 2 === 0 ? 100 : -100,
          },
        ],
      });
    }
    const snapshot = await publicSnapshot();
    const points =
      snapshot.history.find((item) => item.companyId === companyId)?.points ??
      [];
    const latest = snapshot.party.revision;
    expect(points).toHaveLength(71);
    expect(points[0]).toMatchObject({ revision: 0, quote: 10_000 });
    expect(points.at(-1)).toMatchObject({
      revision: latest,
      quote: snapshot.party.companies.find(({ id }) => id === companyId)?.quote,
    });
    const revisions = points.map(({ revision }) => revision);
    expect(revisions[1]).toBeGreaterThan(0);
    expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
    expect(new Set(revisions).size).toBe(71);
    expect(
      snapshot.history
        .filter(({ companyId: id }) => id !== companyId)
        .every(({ points: otherPoints }) => otherPoints.length === 1),
    ).toBe(true);
  });

  it("publishes persisted first-place winners on game news with ties and empty no-first results", async () => {
    const { first, second, third, hostPost, publicSnapshot, playerSnapshot } =
      await setup();
    await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "winner-open",
    });
    const tiedGame = (
      await hostPost("/games", {
        name: "Tredje ronden",
        idempotencyKey: "winner-tied-game",
      })
    ).json<{ id: string }>();
    await hostPost("/market/status", {
      state: "halted",
      reason: "Tredje ronden börjar",
      idempotencyKey: "winner-halt",
    });
    const beforeTied = await publicSnapshot();
    const tiedSettlement = (
      await hostPost(`/games/${tiedGame.id}/settle`, {
        outcomes: [
          { companyId: first.player.company.id, outcome: "first" },
          { companyId: second.player.company.id, outcome: "first" },
          { companyId: third.player.company.id, outcome: "second" },
        ],
        expectedRevision: beforeTied.party.revision,
        idempotencyKey: "winner-tied-settle",
      })
    ).json<{ id: string }>();

    const noFirstGame = (
      await hostPost("/games", {
        name: "Fjärde ronden",
        idempotencyKey: "winner-no-first-game",
      })
    ).json<{ id: string }>();
    const beforeNoFirst = await publicSnapshot();
    const noFirstSettlement = (
      await hostPost(`/games/${noFirstGame.id}/settle`, {
        outcomes: [{ companyId: third.player.company.id, outcome: "second" }],
        expectedRevision: beforeNoFirst.party.revision,
        idempotencyKey: "winner-no-first-settle",
      })
    ).json<{ id: string }>();

    const snapshot = await publicSnapshot();
    const tiedNews = snapshot.news.find(({ id }) => id === tiedSettlement.id);
    expect(tiedNews?.winnerCompanyIds).toEqual([
      first.player.company.id,
      second.player.company.id,
    ]);
    expect(
      snapshot.news.find(({ id }) => id === noFirstSettlement.id)
        ?.winnerCompanyIds,
    ).toEqual([]);
    expect(
      snapshot.news.find(({ kind }) => kind === "status"),
    ).not.toHaveProperty("winnerCompanyIds");

    const player = await playerSnapshot(third);
    expect(
      player.news.find(({ id }) => id === tiedSettlement.id)?.winnerCompanyIds,
    ).toEqual(tiedNews?.winnerCompanyIds);
    expect(
      player.news.find(({ id }) => id === noFirstSettlement.id)
        ?.winnerCompanyIds,
    ).toEqual([]);

    const publicResponse = await app.inject(
      `${endpoint}/${first.party.id}/snapshot/public`,
    );
    expect(publicResponse.body).not.toContain(first.player.id);
    expect(publicResponse.body).not.toContain(second.player.id);
    expect(publicResponse.body).not.toContain(third.player.id);
  });

  it("keeps game winners party-scoped and leaves mission and status news private", async () => {
    const {
      host,
      first,
      second,
      partyPath,
      hostPost,
      publicSnapshot,
      playerSnapshot,
    } = await setup();
    await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "privacy-open",
    });
    const game = (
      await hostPost("/games", {
        name: "Pappersjakten",
        idempotencyKey: "privacy-game",
      })
    ).json<{ id: string }>();
    await hostPost("/market/status", {
      state: "halted",
      reason: "Pappersjakten börjar",
      idempotencyKey: "privacy-halt",
    });
    const beforeGame = await publicSnapshot();
    const settlement = (
      await hostPost(`/games/${game.id}/settle`, {
        outcomes: [{ companyId: first.player.company.id, outcome: "first" }],
        expectedRevision: beforeGame.party.revision,
        idempotencyKey: "privacy-settle",
      })
    ).json<{ id: string }>();

    const otherHost = await createParty("Främmande börsen");
    const otherPlayer = await joinParty(otherHost, "Stormen", "Storm AB");
    const now = new Date().toISOString();
    database
      .prepare(
        `INSERT INTO games (party_id, id, name, state, created_at, settled_at)
         VALUES (?, ?, ?, 'settled', ?, ?)`,
      )
      .run(otherHost.party.id, game.id, "Annan aktivitet", now, now);
    database
      .prepare(
        `INSERT INTO game_results (party_id, game_id, company_id, outcome)
         VALUES (?, ?, ?, 'first')`,
      )
      .run(otherHost.party.id, game.id, otherPlayer.player.company.id);

    const missionId = "privacy-secret-mission";
    const missionContent = "Hitta den hemliga pappersstjärnan";
    database
      .prepare(
        `INSERT INTO missions (
          party_id, id, participant_id, template_id, content, state,
          assigned_at, claimed_at, reviewed_at
        ) VALUES (?, ?, ?, ?, ?, 'approved', ?, ?, ?)`,
      )
      .run(
        host.party.id,
        missionId,
        first.player.id,
        "pappersstjärna",
        missionContent,
        now,
        now,
        now,
      );
    applyQuoteEvent(database, host.party.id, {
      kind: "mission",
      sourceId: missionId,
      reason: missionContent,
      idempotencyKey: "privacy-mission",
      changes: [{ companyId: second.player.company.id, impactBps: 1_500 }],
    });

    const snapshot = await publicSnapshot();
    const gameNews = snapshot.news.find(({ id }) => id === settlement.id);
    expect(gameNews?.winnerCompanyIds).toEqual([first.player.company.id]);
    expect(gameNews?.winnerCompanyIds).not.toContain(
      otherPlayer.player.company.id,
    );
    for (const news of snapshot.news.filter(({ kind }) => kind !== "game")) {
      expect(news).not.toHaveProperty("winnerCompanyIds");
    }

    const publicResponse = await app.inject(`${partyPath}/snapshot/public`);
    for (const privateValue of [
      missionId,
      missionContent,
      otherPlayer.player.company.id,
      otherPlayer.player.id,
      first.player.id,
      second.player.id,
    ]) {
      expect(publicResponse.body).not.toContain(privateValue);
    }

    const player = await playerSnapshot(second);
    expect(
      player.news.find(({ id }) => id === settlement.id)?.winnerCompanyIds,
    ).toEqual([first.player.company.id]);
    expect(JSON.stringify(player)).not.toContain(missionContent);
  });

  it("keeps live snapshots scoped to the viewer and party", async () => {
    const { host, first, second, partyPath } = await setup();
    const otherHost = await createParty("Främmande börsen");
    const otherPlayer = await joinParty(otherHost, "Stormen", "Storm AB");
    const read = (scope: "public" | "player" | "host", token?: string) =>
      app.inject({
        url: `${partyPath}/snapshot/${scope}`,
        ...(token ? { headers: auth(token) } : {}),
      });

    const publicResponse = await read("public");
    expect(publicResponse.statusCode).toBe(200);
    expect(publicResponse.headers["cache-control"]).toContain("no-store");
    const publicSnapshot = publicResponse.json<PublicSnapshot>();
    expect(publicSnapshot).not.toHaveProperty("participants");
    expect(publicSnapshot).not.toHaveProperty("portfolio");
    expect(
      publicSnapshot.party.companies.map(({ ceoName }) => ceoName),
    ).toEqual(expect.arrayContaining([first.player.name, second.player.name]));
    expect(
      publicSnapshot.standings.map(({ investorName }) => investorName),
    ).toEqual(expect.arrayContaining([first.player.name, second.player.name]));
    expect(publicResponse.body).not.toContain(first.player.id);
    expect(publicResponse.body).not.toContain(second.player.id);
    expect(publicResponse.body).not.toContain(otherPlayer.player.company.name);

    const playerResponse = await read("player", first.token);
    expect(playerResponse.statusCode).toBe(200);
    expect(playerResponse.json<PlayerSnapshot>().player.id).toBe(
      first.player.id,
    );
    expect(playerResponse.json()).not.toHaveProperty("participants");
    expect(playerResponse.body).not.toContain(second.player.id);
    expect(playerResponse.json<PlayerSnapshot>().party.companies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: second.player.company.id,
          ceoName: second.player.name,
        }),
      ]),
    );

    const hostResponse = await read("host", host.token);
    expect(hostResponse.statusCode).toBe(200);
    expect(
      hostResponse.json<HostSnapshot>().participants.map(({ id }) => id),
    ).toEqual(expect.arrayContaining([first.player.id, second.player.id]));
    expect(hostResponse.json()).not.toHaveProperty("portfolio");

    for (const response of [publicResponse, playerResponse, hostResponse]) {
      for (const secret of [
        hostSecret,
        host.token,
        first.token,
        second.token,
        otherHost.token,
        otherPlayer.token,
      ]) {
        expect(response.body).not.toContain(secret);
      }
    }
    expect((await read("player")).statusCode).toBe(401);
    expect((await read("host", first.token)).statusCode).toBe(403);
    expect((await read("player", host.token)).statusCode).toBe(403);
    expect((await read("host", otherHost.token)).statusCode).toBe(401);
    expect((await read("player", otherPlayer.token)).statusCode).toBe(401);
  });

  it("publishes mission quote changes without the private mission details", async () => {
    const { host, first, second, partyPath, hostPost, publicSnapshot } =
      await setup();
    await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "mission-open",
    });

    const missionId = "fixture-secret-mission";
    const missionContent = "Hitta den hemliga pappersstjärnan";
    const now = new Date().toISOString();
    database
      .prepare(
        `
        INSERT INTO missions (
          party_id, id, participant_id, template_id, content, state,
          assigned_at, claimed_at, reviewed_at
        ) VALUES (?, ?, ?, ?, ?, 'approved', ?, ?, ?)
      `,
      )
      .run(
        host.party.id,
        missionId,
        first.player.id,
        "pappersstjärna",
        missionContent,
        now,
        now,
        now,
      );
    const event = applyQuoteEvent(database, host.party.id, {
      kind: "mission",
      sourceId: missionId,
      reason: missionContent,
      idempotencyKey: "mission-approval",
      changes: [{ companyId: first.player.company.id, impactBps: 1_500 }],
    });

    const snapshot = await publicSnapshot();
    expect(snapshot.news[0]).toMatchObject({
      id: event.id,
      kind: "mission",
      changes: [
        {
          companyId: first.player.company.id,
          beforeQuote: 10_000,
          quote: 11_500,
        },
      ],
    });
    const anotherPlayer = await app.inject({
      url: `${partyPath}/snapshot/player`,
      headers: auth(second.token),
    });
    expect(anotherPlayer.statusCode).toBe(200);
    for (const body of [JSON.stringify(snapshot), anotherPlayer.body]) {
      expect(body).not.toContain(missionId);
      expect(body).not.toContain(missionContent);
    }
  });

  it("streams only newer committed revisions and resumes at the current revision", async () => {
    const { partyPath, hostPost, publicSnapshot } = await setup();
    const initialRevision = (await publicSnapshot()).party.revision;
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const first = await subscribe(`${origin}${partyPath}/events`);
    let disconnectedAt: number;

    try {
      expect(await first.nextRevision()).toEqual({ revision: initialRevision });
      const opened = (
        await hostPost("/market/status", {
          state: "open",
          idempotencyKey: "stream-open",
        })
      ).json<{ revision: number }>();
      expect(await first.nextRevision()).toEqual({ revision: opened.revision });
      await hostPost("/market/status", {
        state: "open",
        idempotencyKey: "stream-open",
      });

      const halted = (
        await hostPost("/market/status", {
          state: "halted",
          idempotencyKey: "stream-halt",
        })
      ).json<{ revision: number }>();
      expect(await first.nextRevision()).toEqual({ revision: halted.revision });
      disconnectedAt = halted.revision;
    } finally {
      await first.close();
    }

    await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "stream-reopen",
    });
    await hostPost("/market/status", {
      state: "halted",
      idempotencyKey: "stream-halt-again",
    });
    const currentRevision = (await publicSnapshot()).party.revision;
    expect(currentRevision).toBeGreaterThan(disconnectedAt);
    const resumed = await subscribe(
      `${origin}${partyPath}/events`,
      disconnectedAt,
    );
    try {
      expect(await resumed.nextRevision()).toEqual({
        revision: currentRevision,
      });
      expect(
        await Promise.race([
          app.close().then(() => true),
          deadline(2_000, false, { ref: false }),
        ]),
      ).toBe(true);
    } finally {
      await resumed.close();
    }
  }, 10_000);
});

async function subscribe(url: string, lastRevision?: number) {
  const controller = new AbortController();
  const response = await fetch(url, {
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]),
    headers:
      lastRevision === undefined
        ? undefined
        : { "Last-Event-ID": String(lastRevision) },
  });
  const reader = response.body?.getReader();
  if (
    !reader ||
    !response.ok ||
    !response.headers.get("content-type")?.startsWith("text/event-stream")
  ) {
    controller.abort();
    throw new Error(
      `Expected an SSE stream, received status ${response.status}`,
    );
  }
  const decoder = new TextDecoder();
  let buffer = "";

  const stream = reader;
  async function nextRevision(): Promise<unknown> {
    for (;;) {
      const end = buffer.indexOf("\n\n");
      if (end === -1) {
        const chunk = await stream.read();
        if (chunk.done)
          throw new Error("SSE stream ended before a revision arrived");
        buffer += decoder
          .decode(chunk.value, { stream: true })
          .replaceAll("\r", "");
        continue;
      }

      const lines = buffer.slice(0, end).split("\n");
      buffer = buffer.slice(end + 2);
      if (lines.some((line) => line.trim() === "event: revision")) {
        const payload = lines
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        return JSON.parse(payload);
      }
    }
  }

  return {
    nextRevision,
    async close() {
      controller.abort();
      await reader.cancel().catch(() => undefined);
    },
  };
}
