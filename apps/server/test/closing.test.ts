import type {
  FinalResults,
  MarketSummary,
  PublicSnapshot,
} from "@nyarsborsen/shared/live";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import type { PlayerMission } from "@nyarsborsen/shared/missions";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";

const endpoint = "/api/parties";
const hostSecret = "fictional-closing-test";
const headers = (token?: string) =>
  token ? { authorization: `Bearer ${token}` } : undefined;

type App = ReturnType<typeof createApp>;
type Host = LobbyHost & { token: string };
type Player = LobbyPlayer & { token: string };

function post(app: App, url: string, token?: string, payload?: object) {
  return app.inject({ method: "POST", url, headers: headers(token), payload });
}

async function newParty(app: App, name: string) {
  const created = await post(app, endpoint, undefined, { name, hostSecret });
  expect(created.statusCode).toBe(201);
  return created.json<Host>();
}

async function setup(app: App) {
  const host = await newParty(app, "Frostbörsen");
  const path = `${endpoint}/${host.party.id}`;
  const players = await Promise.all(
    ["Afton", "Islykta", "Norrsken"].map(async (name) => {
      const joined = await post(app, `${endpoint}/join`, undefined, {
        joinCode: host.party.joinCode,
        name,
        companyName: `${name} AB`,
      });
      expect(joined.statusCode).toBe(201);
      return joined.json<Player>();
    }),
  );
  expect(
    (
      await post(app, `${path}/market/status`, host.token, {
        state: "open",
        idempotencyKey: "test-open",
      })
    ).statusCode,
  ).toBe(200);
  return { host, path, players };
}

async function snapshot(app: App, path: string) {
  const result = await app.inject(`${path}/snapshot/public`);
  expect(result.statusCode).toBe(200);
  return result.json<PublicSnapshot>();
}

async function claimMission(app: App, path: string, player: Player) {
  const assigned = await post(app, `${path}/missions/assign`, player.token);
  expect(assigned.statusCode).toBe(200);
  const mission = assigned.json<PlayerMission>();
  expect(
    (await post(app, `${path}/missions/${mission.id}/claim`, player.token))
      .statusCode,
  ).toBe(200);
  return mission;
}

it("snapshots tied awards once, freezes trade and valuation, and authorizes export after restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "nyarsborsen-closing-"));
  const file = join(directory, "test.sqlite");
  let app = createApp(undefined, openDatabase(file), { hostSecret });
  try {
    const {
      host,
      players: [first, second, third],
      path,
    } = await setup(app);
    if (!first || !second || !third) throw new Error("Missing test players");
    const foreignHost = await newParty(app, "Fjärrbörsen");
    const [firstId, secondId] = [
      first.player.company.id,
      second.player.company.id,
    ];
    const buyFrom = (companyId: string, idempotencyKey: string) => ({
      companyId,
      side: "buy",
      quantity: 2,
      expectedQuote: 10000,
      expectedQuoteRevision: 0,
      idempotencyKey,
    });
    for (const [buyer, companyId] of [
      [first, secondId],
      [second, firstId],
    ] as const) {
      expect(
        (
          await post(
            app,
            `${path}/trades`,
            buyer.token,
            buyFrom(companyId, "test-buy"),
          )
        ).statusCode,
      ).toBe(200);
    }

    const firstMission = await claimMission(app, path, first);
    const secondMission = await claimMission(app, path, second);
    const thirdMission = await claimMission(app, path, third);
    for (const mission of [firstMission, secondMission]) {
      expect(
        (
          await post(
            app,
            `${path}/host/missions/${mission.id}/review`,
            host.token,
            {
              decision: "approved",
            },
          )
        ).statusCode,
      ).toBe(200);
    }

    const game = await post(app, `${path}/games`, host.token, {
      name: "Vinterfinal",
      idempotencyKey: "create-game",
    });
    expect(game.statusCode).toBe(200);
    const gameId = game.json<{ id: string }>().id;
    const halted = await post(app, `${path}/market/status`, host.token, {
      state: "halted",
      idempotencyKey: "test-halt",
    });
    expect(halted.statusCode).toBe(200);
    const outcomes = [{ companyId: firstId, outcome: "first" }];
    expect(
      (
        await post(app, `${path}/games/${gameId}/preview`, host.token, {
          outcomes,
        })
      ).statusCode,
    ).toBe(200);

    const before = await snapshot(app, path);
    expect(before.finalResults).toBeNull();
    const archivePath = `${path}/archive`;
    expect(
      (
        await post(app, archivePath, host.token, {
          expectedRevision: before.party.revision,
          idempotencyKey: "too-early-archive",
        })
      ).json(),
    ).toMatchObject({ error: "archive_unavailable" });
    const close = {
      expectedRevision: before.party.revision,
      idempotencyKey: "test-close",
    };
    const closePath = `${path}/market/close`;
    const exportPath = `${path}/market/export`;
    expect(
      (await app.inject({ url: exportPath, headers: headers(host.token) }))
        .statusCode,
    ).toBe(409);
    expect((await post(app, closePath, first.token, close)).statusCode).toBe(
      403,
    );
    expect(
      (await post(app, closePath, foreignHost.token, close)).statusCode,
    ).toBe(401);
    expect(
      (
        await post(app, closePath, host.token, {
          ...close,
          expectedRevision: 0,
        })
      ).json(),
    ).toMatchObject({
      error: "stale_market_revision",
    });

    const [response, concurrentRetry] = await Promise.all([
      post(app, closePath, host.token, close),
      post(app, closePath, host.token, close),
    ]);
    expect(response.statusCode).toBe(200);
    const results = response.json<FinalResults>();
    expect(concurrentRetry.statusCode).toBe(200);
    expect(concurrentRetry.json()).toEqual(results);
    expect(results.revision).toBe(before.party.revision + 1);
    expect(results.standings.map(({ netValue }) => netValue)).toEqual([
      "1003000",
      "1003000",
      "1000000",
    ]);
    expect(results.companies.map(({ quote }) => quote)).toEqual([
      11500, 11500, 10000,
    ]);
    expect(results.awards).toEqual({
      investor: [firstId, secondId],
      growth: [firstId, secondId],
      missions: [firstId, secondId],
    });
    expect(results.mostApprovedMissions).toBe(1);

    expect((await post(app, closePath, host.token, close)).json()).toEqual(
      results,
    );
    expect(
      (
        await post(app, closePath, host.token, {
          ...close,
          idempotencyKey: "fresh-close",
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await post(app, `${path}/market/status`, host.token, {
          state: "open",
          idempotencyKey: "reopen",
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await post(
          app,
          `${path}/trades`,
          first.token,
          buyFrom(secondId, "closed-buy"),
        )
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await post(app, `${path}/games/${gameId}/settle`, host.token, {
          outcomes,
          ...close,
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await post(app, `${path}/market/corrections/settle`, host.token, {
          changes: [{ companyId: firstId, impactBps: 1000 }],
          reason: "Rättelse",
          ...close,
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await post(
          app,
          `${path}/host/missions/${thirdMission.id}/review`,
          host.token,
          { decision: "approved" },
        )
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await post(
          app,
          `${path}/host/missions/${firstMission.id}/review`,
          host.token,
          { decision: "approved" },
        )
      ).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ url: exportPath, headers: headers(first.token) }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          url: exportPath,
          headers: headers(foreignHost.token),
        })
      ).statusCode,
    ).toBe(401);
    expect((await app.inject(exportPath)).statusCode).toBe(401);

    const final = await snapshot(app, path);
    expect(final.party.state).toBe("closed");
    expect(final.finalResults).toEqual(results);
    expect(
      final.news.filter(({ reason }) => reason === "Börsen har stängt."),
    ).toHaveLength(1);
    expect(JSON.stringify(final)).not.toContain(firstMission.content);
    expect(JSON.stringify(final)).not.toContain(thirdMission.content);
    expect(JSON.stringify(final)).not.toContain(first.token);

    await app.close();
    app = createApp(undefined, openDatabase(file), { hostSecret });
    expect(await snapshot(app, path)).toEqual(final);
    const exported = await app.inject({
      url: exportPath,
      headers: headers(host.token),
    });
    expect(exported.statusCode).toBe(200);
    expect(exported.headers["content-disposition"]).toContain("attachment");
    expect(exported.json<MarketSummary>()).toEqual({
      version: 1,
      partyId: host.party.id,
      partyName: host.party.name,
      currency: "virtual_SEK",
      results,
    });
    expect(exported.body).not.toContain(firstMission.content);

    const archive = {
      expectedRevision: results.revision,
      idempotencyKey: "test-archive",
    };
    expect(
      (await post(app, archivePath, first.token, archive)).statusCode,
    ).toBe(403);
    expect(
      (await post(app, archivePath, foreignHost.token, archive)).statusCode,
    ).toBe(401);
    expect((await post(app, archivePath, undefined, archive)).statusCode).toBe(
      401,
    );
    const staleArchive = await post(app, archivePath, host.token, {
      ...archive,
      expectedRevision: results.revision - 1,
      idempotencyKey: "stale-archive",
    });
    expect(staleArchive.statusCode).toBe(409);
    expect(staleArchive.json()).toMatchObject({
      error: "stale_market_revision",
    });

    const [archived, concurrentArchiveRetry] = await Promise.all([
      post(app, archivePath, host.token, archive),
      post(app, archivePath, host.token, archive),
    ]);
    expect(archived.statusCode).toBe(200);
    expect(concurrentArchiveRetry.statusCode).toBe(200);
    expect(concurrentArchiveRetry.json()).toEqual(archived.json());
    expect(archived.json()).toEqual({
      state: "archived",
      revision: results.revision + 1,
    });
    const conflictingArchiveRetry = await post(app, archivePath, host.token, {
      ...archive,
      expectedRevision: results.revision + 1,
    });
    expect(conflictingArchiveRetry.statusCode).toBe(409);
    expect(conflictingArchiveRetry.json()).toMatchObject({
      error: "request_conflict",
    });
    expect((await snapshot(app, path)).party.state).toBe("archived");
    expect(
      app.db
        ?.prepare(
          "SELECT COUNT(*) AS count FROM market_events WHERE party_id = ? AND idempotency_key = 'archive:test-archive'",
        )
        .get(host.party.id)?.count,
    ).toBe(1);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it("rolls back closure on a failed event insert and compares growth at full precision", async () => {
  const db = openDatabase(":memory:");
  const app = createApp(undefined, db, { hostSecret });
  try {
    const {
      host,
      players: [first, second, third],
      path,
    } = await setup(app);
    if (!first || !second || !third) throw new Error("Missing test players");
    const prices = [
      [100, 150],
      [200, 300],
      [1000000, 1500001],
    ] as const;
    const updateCompany = db.prepare(
      "UPDATE companies SET initial_quote = ?, quote = ? WHERE party_id = ? AND id = ?",
    );
    for (const [index, player] of [first, second, third].entries()) {
      const pair = prices[index];
      if (!pair) throw new Error("Missing test price");
      updateCompany.run(...pair, host.party.id, player.player.company.id);
    }

    const before = await snapshot(app, path);
    const close = {
      expectedRevision: before.party.revision,
      idempotencyKey: "test-close",
    };
    db.exec(`
      CREATE TRIGGER reject_close BEFORE INSERT ON market_events
      WHEN NEW.idempotency_key LIKE 'close:%'
      BEGIN SELECT RAISE(ABORT, 'test failure'); END
    `);
    expect(
      (await post(app, `${path}/market/close`, host.token, close)).statusCode,
    ).toBe(500);
    expect(await snapshot(app, path)).toEqual(before);
    db.exec("DROP TRIGGER reject_close");

    const closed = await post(app, `${path}/market/close`, host.token, close);
    expect(closed.statusCode).toBe(200);
    expect(closed.json<FinalResults>().awards.growth).toEqual([
      third.player.company.id,
    ]);
    expect(() =>
      db
        .prepare(
          "UPDATE final_market_results SET results_json = '{}' WHERE party_id = ?",
        )
        .run(host.party.id),
    ).toThrow(/immutable/);
  } finally {
    await app.close();
  }
});
