import type {
  HostSnapshot,
  PlayerSnapshot,
  PublicSnapshot,
} from "@nyarsborsen/shared/live";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";

const endpoint = "/api/parties";
const hostSecret = "fictional-market-index-host-secret";
const auth = (token?: string) =>
  token ? { authorization: `Bearer ${token}` } : undefined;

type Host = LobbyHost & { token: string };
type Player = LobbyPlayer & { token: string };
type App = ReturnType<typeof createApp>;

const apps: App[] = [];

afterEach(async () => {
  while (apps.length > 0) await apps.pop()?.close();
});

function track(app: App): App {
  apps.push(app);
  return app;
}

function post(app: App, url: string, token?: string, payload?: object) {
  return app.inject({ method: "POST", url, headers: auth(token), payload });
}

async function createParty(
  app: App,
  name = "Indexbörsen",
  players = [
    { name: "Snöflingan", companyName: "Aurora AB" },
    { name: "Norrskenet", companyName: "Björnen AB" },
    { name: "Gnistret", companyName: "Cykel AB" },
  ],
) {
  const created = await post(app, endpoint, undefined, { name, hostSecret });
  expect(created.statusCode).toBe(201);
  const host = created.json<Host>();
  const joined: Player[] = [];
  for (const player of players) {
    const response = await post(app, `${endpoint}/join`, undefined, {
      joinCode: host.party.joinCode,
      ...player,
    });
    expect(response.statusCode).toBe(201);
    joined.push(response.json<Player>());
  }
  return {
    host,
    players: joined,
    path: `${endpoint}/${host.party.id}`,
  };
}

async function snapshot(app: App, path: string) {
  const response = await app.inject(`${path}/snapshot/public`);
  expect(response.statusCode).toBe(200);
  return response.json<PublicSnapshot>();
}

async function openMarket(app: App, path: string, token: string) {
  const response = await post(app, `${path}/market/status`, token, {
    state: "open",
    idempotencyKey: "open-index-market",
  });
  expect(response.statusCode).toBe(200);
  return response.json<{ revision: number; createdAt: string }>();
}

async function haltMarket(app: App, path: string, token: string) {
  const response = await post(app, `${path}/market/status`, token, {
    state: "halted",
    idempotencyKey: "halt-index-market",
  });
  expect(response.statusCode).toBe(200);
}

describe("NYÅRS10 market index", () => {
  it("starts at 100, freezes the opening roster, ignores trades and non-price commits, and records one batch point per committed quote event", async () => {
    const db = openDatabase(":memory:");
    const app = track(createApp(undefined, db, { hostSecret }));
    const setup = await createParty(app);
    const { host, players, path } = setup;

    const updateInitial = db.prepare(
      `UPDATE companies SET initial_quote = ?, quote = ?
       WHERE party_id = ? AND id = ?`,
    );
    const updateBaseline = db.prepare(
      `UPDATE price_points SET quote = ?
       WHERE party_id = ? AND company_id = ? AND revision = 0`,
    );
    const secondId = players[1]!.player.company.id;
    const thirdId = players[2]!.player.company.id;
    updateInitial.run(20_000, 20_000, host.party.id, secondId);
    updateBaseline.run(20_000, host.party.id, secondId);
    updateInitial.run(50_000, 50_000, host.party.id, thirdId);
    updateBaseline.run(50_000, host.party.id, thirdId);

    expect((await snapshot(app, path)).marketIndex).toBeNull();

    const opened = await openMarket(app, path, host.token);
    const initial = await snapshot(app, path);
    const index = initial.marketIndex;
    expect(index).toMatchObject({
      name: "NYÅRS10",
      baseValue: 100,
      value: 100,
      changePercent: 0,
      memberCompanyIds: players.map(({ player }) => player.company.id),
    });
    expect(index?.points).toEqual([
      {
        revision: opened.revision,
        value: 100,
        changePercent: 0,
        createdAt: opened.createdAt,
      },
    ]);

    expect(() =>
      db
        .prepare(
          `INSERT INTO market_index_members
            (party_id, company_id, initial_quote, ordinal, added_at)
           VALUES (?, ?, 10000, 99, '2026-12-31T20:00:00.000Z')`,
        )
        .run(host.party.id, players[0]!.player.company.id),
    ).toThrow(/frozen/);
    expect(() =>
      db
        .prepare(
          "UPDATE market_index_members SET initial_quote = 1 WHERE party_id = ? AND company_id = ?",
        )
        .run(host.party.id, players[0]!.player.company.id),
    ).toThrow(/immutable/);

    const trade = await post(app, `${path}/trades`, players[0]!.token, {
      companyId: secondId,
      side: "buy",
      quantity: 1,
      expectedQuote: 20_000,
      expectedQuoteRevision: 0,
      idempotencyKey: "index-trade",
    });
    expect(trade.statusCode).toBe(200);
    expect((await snapshot(app, path)).marketIndex).toEqual(index);

    const game = await post(app, `${path}/games`, host.token, {
      name: "Indexaktiviteten",
      idempotencyKey: "index-game",
    });
    expect(game.statusCode).toBe(200);
    const gameId = game.json<{ id: string }>().id;
    expect(
      (
        await post(app, `${path}/games/${gameId}/start`, host.token, {
          idempotencyKey: "index-start",
        })
      ).statusCode,
    ).toBe(200);
    const outcomes = [
      { companyId: players[0]!.player.company.id, outcome: "first" },
      { companyId: secondId, outcome: "custom", impactBps: -1000 },
    ];
    const preview = await post(
      app,
      `${path}/games/${gameId}/preview`,
      host.token,
      {
        outcomes,
      },
    );
    expect(preview.statusCode).toBe(200);
    expect((await snapshot(app, path)).marketIndex).toEqual(index);

    const settled = await post(
      app,
      `${path}/games/${gameId}/settle`,
      host.token,
      {
        outcomes,
        difficulty: "hard",
        expectedRevision: preview.json<{ revision: number }>().revision,
        idempotencyKey: "index-settle",
      },
    );
    expect(settled.statusCode).toBe(200);
    const event = settled.json<{
      id: string;
      revision: number;
      createdAt: string;
      changes: { companyId: string; beforeQuote: number; quote: number }[];
    }>();
    expect(event.changes).toHaveLength(2);

    const after = await snapshot(app, path);
    expect(after.marketIndex).toMatchObject({
      name: "NYÅRS10",
      value: 103.33,
      changePercent: 3.33,
      memberCompanyIds: index?.memberCompanyIds,
    });
    expect(after.marketIndex?.points).toHaveLength(2);
    expect(after.marketIndex?.points.at(-1)).toEqual({
      revision: event.revision,
      value: 103.33,
      changePercent: 3.33,
      createdAt: event.createdAt,
    });

    const playerResponse = await app.inject({
      url: `${path}/snapshot/player`,
      headers: auth(players[0]!.token),
    });
    expect(playerResponse.statusCode).toBe(200);
    expect(playerResponse.json<PlayerSnapshot>().marketIndex).toEqual(
      after.marketIndex,
    );
    const hostResponse = await app.inject({
      url: `${path}/snapshot/host`,
      headers: auth(host.token),
    });
    expect(hostResponse.statusCode).toBe(200);
    expect(hostResponse.json<HostSnapshot>().marketIndex).toEqual(
      after.marketIndex,
    );

    expect(
      (
        await post(app, `${path}/games/${gameId}/close`, host.token, {
          idempotencyKey: "index-close-activity",
        })
      ).statusCode,
    ).toBe(200);
    await haltMarket(app, path, host.token);
    const halted = await snapshot(app, path);
    expect(halted.marketIndex).toEqual(after.marketIndex);
  });

  it("handles fewer than ten companies, rising and falling quotes, previews, replays and half-up rounding", async () => {
    const app = track(
      createApp(undefined, openDatabase(":memory:"), { hostSecret }),
    );
    const { host, path } = await createParty(app, "Tvåbolagsbörsen", [
      { name: "Snöflingan", companyName: "Flinga AB" },
      { name: "Norrskenet", companyName: "Midnatt AB" },
    ]);
    await openMarket(app, path, host.token);
    await haltMarket(app, path, host.token);
    const companyIds = (await snapshot(app, path)).party.companies.map(
      ({ id }) => id,
    );
    expect(companyIds).toHaveLength(2);
    const firstId = companyIds[0]!;
    const secondId = companyIds[1]!;

    async function settleCorrection(
      key: string,
      changes: { companyId: string; impactBps: number }[],
    ) {
      const current = await snapshot(app, path);
      const preview = await post(
        app,
        `${path}/market/corrections/preview`,
        host.token,
        { reason: `Kursjustering ${key}`, changes },
      );
      expect(preview.statusCode).toBe(200);
      const response = await post(
        app,
        `${path}/market/corrections/settle`,
        host.token,
        {
          reason: `Kursjustering ${key}`,
          changes,
          expectedRevision: preview.json<{ revision: number }>().revision,
          idempotencyKey: key,
        },
      );
      expect(response.statusCode).toBe(200);
      return {
        current,
        event: response.json<{ revision: number; createdAt: string }>(),
      };
    }

    const rising = await settleCorrection("index-rising", [
      { companyId: firstId, impactBps: 1000 },
      { companyId: secondId, impactBps: 1000 },
    ]);
    const risingSnapshot = await snapshot(app, path);
    expect(risingSnapshot.marketIndex?.value).toBe(110);
    expect(risingSnapshot.marketIndex?.changePercent).toBe(10);
    expect(risingSnapshot.marketIndex?.points.at(-1)).toEqual({
      revision: rising.event.revision,
      value: 110,
      changePercent: 10,
      createdAt: rising.event.createdAt,
    });

    const preview = await post(
      app,
      `${path}/market/corrections/preview`,
      host.token,
      {
        reason: "Förhandsvisning",
        changes: [
          { companyId: firstId, impactBps: -1000 },
          { companyId: secondId, impactBps: -1000 },
        ],
      },
    );
    expect(preview.statusCode).toBe(200);
    expect((await snapshot(app, path)).marketIndex).toEqual(
      risingSnapshot.marketIndex,
    );

    const falling = await settleCorrection("index-falling", [
      { companyId: firstId, impactBps: -1000 },
      { companyId: secondId, impactBps: -1000 },
    ]);
    const fallingSnapshot = await snapshot(app, path);
    expect(fallingSnapshot.marketIndex?.value).toBe(99);
    expect(fallingSnapshot.marketIndex?.changePercent).toBe(-1);
    expect(fallingSnapshot.marketIndex?.points).toHaveLength(3);
    expect(fallingSnapshot.marketIndex?.points.at(-1)).toMatchObject({
      revision: falling.event.revision,
      value: 99,
      changePercent: -1,
    });

    const retry = await post(
      app,
      `${path}/market/corrections/settle`,
      host.token,
      {
        reason: "Kursjustering index-falling",
        changes: [
          { companyId: firstId, impactBps: -1000 },
          { companyId: secondId, impactBps: -1000 },
        ],
        expectedRevision: falling.event.revision - 1,
        idempotencyKey: "index-falling",
      },
    );
    expect(retry.statusCode).toBe(200);
    expect((await snapshot(app, path)).marketIndex).toEqual(
      fallingSnapshot.marketIndex,
    );

    // Quotes become 9900 and 9901: ratios 0.99 and 0.9901 average 0.99005,
    // which rounds half-up to an index of 99.01 and -0.99 % at two decimals.
    const rounded = await settleCorrection("index-rounded", [
      { companyId: firstId, impactBps: 0 },
      { companyId: secondId, impactBps: 1 },
    ]);
    const roundedSnapshot = await snapshot(app, path);
    expect(roundedSnapshot.party.companies.map(({ quote }) => quote)).toEqual([
      9900, 9901,
    ]);
    expect(roundedSnapshot.marketIndex).toMatchObject({
      value: 99.01,
      changePercent: -0.99,
    });
    expect(roundedSnapshot.marketIndex?.points.at(-1)).toEqual({
      revision: rounded.event.revision,
      value: 99.01,
      changePercent: -0.99,
      createdAt: rounded.event.createdAt,
    });
  });

  it("freezes the closed index across restart and starts a fresh isolated index for a new game", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nyarsborsen-index-"));
    const file = join(directory, "index.sqlite");
    try {
      let db = openDatabase(file);
      let app = createApp(undefined, db, { hostSecret });
      const setup = await createParty(app, "Första indexbörsen", [
        { name: "Snöflingan", companyName: "Flinga AB" },
        { name: "Norrskenet", companyName: "Midnatt AB" },
      ]);
      const { host, players, path } = setup;
      const oldPartyId = host.party.id;
      await openMarket(app, path, host.token);
      await haltMarket(app, path, host.token);
      const companyId = players[0]!.player.company.id;
      const preview = await post(
        app,
        `${path}/market/corrections/preview`,
        host.token,
        {
          reason: "Slutlig kurs",
          changes: [{ companyId, impactBps: 2000 }],
        },
      );
      expect(preview.statusCode).toBe(200);
      const settled = await post(
        app,
        `${path}/market/corrections/settle`,
        host.token,
        {
          reason: "Slutlig kurs",
          changes: [{ companyId, impactBps: 2000 }],
          expectedRevision: preview.json<{ revision: number }>().revision,
          idempotencyKey: "index-final-correction",
        },
      );
      expect(settled.statusCode).toBe(200);
      const beforeClose = await snapshot(app, path);
      expect(beforeClose.marketIndex?.value).toBe(110);
      const closed = await post(app, `${path}/market/close`, host.token, {
        expectedRevision: beforeClose.party.revision,
        idempotencyKey: "index-final-close",
      });
      expect(closed.statusCode).toBe(200);
      const finalSnapshot = await snapshot(app, path);
      expect(finalSnapshot.party.state).toBe("closed");
      expect(finalSnapshot.marketIndex).toEqual(beforeClose.marketIndex);

      await app.close();
      db = openDatabase(file);
      app = track(createApp(undefined, db, { hostSecret }));
      const restarted = await snapshot(app, path);
      expect(restarted.marketIndex).toEqual(finalSnapshot.marketIndex);

      const restartedWithToken = await app.inject({
        url: `${endpoint}/host-session`,
        method: "POST",
        payload: { joinCode: host.party.joinCode, hostSecret },
      });
      expect(restartedWithToken.statusCode).toBe(200);
      const hostToken = restartedWithToken.json<{ token: string }>().token;
      const newGame = await post(app, `${path}/restart`, hostToken, {
        expectedRevision: restarted.party.revision,
        idempotencyKey: "index-new-game",
      });
      expect(newGame.statusCode).toBe(200);
      const next = newGame.json<Host>();
      const nextPath = `${endpoint}/${next.party.id}`;
      expect((await snapshot(app, nextPath)).marketIndex).toBeNull();
      expect(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM market_index_members WHERE party_id = ?",
          )
          .get(next.party.id),
      ).toEqual({ count: 0 });

      const joined = await post(app, `${endpoint}/join`, undefined, {
        joinCode: next.party.joinCode,
        name: "Ny Deltagare",
        companyName: "Nya Bolaget AB",
      });
      expect(joined.statusCode).toBe(201);
      const newPlayer = joined.json<Player>();
      await openMarket(app, nextPath, next.token);
      const fresh = await snapshot(app, nextPath);
      expect(fresh.marketIndex).toMatchObject({
        name: "NYÅRS10",
        baseValue: 100,
        value: 100,
        changePercent: 0,
        memberCompanyIds: [newPlayer.player.company.id],
      });
      expect(fresh.marketIndex?.points).toHaveLength(1);
      expect(fresh.marketIndex?.memberCompanyIds).not.toContain(companyId);
      expect((await snapshot(app, path)).marketIndex).toEqual(
        finalSnapshot.marketIndex,
      );
      expect(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM market_index_members WHERE party_id = ?",
          )
          .get(next.party.id),
      ).toEqual({ count: 1 });
      expect(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM market_index_openings WHERE party_id = ?",
          )
          .get(next.party.id),
      ).toEqual({ count: 1 });

      const standalone = await createParty(app, "Fristående börsen", [
        { name: "Ensam", companyName: "Ensam AB" },
      ]);
      await openMarket(app, standalone.path, standalone.host.token);
      db.prepare("DELETE FROM parties WHERE id = ?").run(
        standalone.host.party.id,
      );
      expect(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM market_index_members WHERE party_id = ?",
          )
          .get(standalone.host.party.id),
      ).toEqual({ count: 0 });
      expect(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM market_index_openings WHERE party_id = ?",
          )
          .get(standalone.host.party.id),
      ).toEqual({ count: 0 });
      expect(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM market_index_openings WHERE party_id = ?",
          )
          .get(oldPartyId),
      ).toEqual({ count: 1 });
      apps.splice(apps.indexOf(app), 1);
      await app.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
