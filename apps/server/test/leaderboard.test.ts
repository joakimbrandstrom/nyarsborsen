import { DEFAULT_MARKET_RULES } from "@nyarsborsen/shared";
import type { PublicSnapshot } from "@nyarsborsen/shared/live";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import { expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";

const endpoint = "/api/parties";
const hostSecret = "fictional-leaderboard-test";
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

type Host = LobbyHost & { token: string };
type Player = LobbyPlayer & { token: string };
type App = ReturnType<typeof createApp>;

function standingsByCompany(snapshot: PublicSnapshot) {
  return new Map(
    snapshot.standings.map((standing) => [standing.companyId, standing]),
  );
}

async function post(app: App, url: string, token?: string, payload?: object) {
  return app.inject({
    method: "POST",
    url,
    headers: token ? auth(token) : undefined,
    payload,
  });
}

async function setup(
  players = ["Afton", "Islykta", "Norrsken"],
  initialCash?: number,
) {
  const db = openDatabase(":memory:");
  const app = createApp(undefined, db, { hostSecret });
  const created = await post(app, endpoint, undefined, {
    name: "Avkastningsbörsen",
    hostSecret,
  });
  expect(created.statusCode).toBe(201);
  const host = created.json<Host>();
  const base = `${endpoint}/${host.party.id}`;
  async function hostPost(path: string, payload: object) {
    const response = await post(app, `${base}${path}`, host.token, payload);
    expect(response.statusCode, response.body).toBe(200);
    return response;
  }
  if (initialCash !== undefined) {
    await hostPost("/market/rules", {
      ...DEFAULT_MARKET_RULES,
      initialCash,
      optionalEvents: { ...DEFAULT_MARKET_RULES.optionalEvents },
      impacts: { ...DEFAULT_MARKET_RULES.impacts },
    });
  }
  const joined: Player[] = [];
  for (const name of players) {
    const response = await post(app, `${endpoint}/join`, undefined, {
      joinCode: host.party.joinCode,
      name,
      companyName: `${name} AB`,
    });
    expect(response.statusCode).toBe(201);
    joined.push(response.json<Player>());
  }
  await hostPost("/market/status", {
    state: "open",
    idempotencyKey: "leaderboard-open",
  });
  async function snapshot() {
    const response = await app.inject(`${base}/snapshot/public`);
    expect(response.statusCode).toBe(200);
    return response.json<PublicSnapshot>();
  }
  async function trade(
    player: Player,
    companyId: string,
    quantity: number,
    key: string,
  ) {
    const response = await post(app, `${base}/trades`, player.token, {
      companyId,
      side: "buy",
      quantity,
      expectedQuote: 10_000,
      expectedQuoteRevision: 0,
      idempotencyKey: key,
    });
    expect(response.statusCode, response.body).toBe(200);
  }
  async function startActivity(name: string, key: string) {
    const created = await hostPost("/games", { name, idempotencyKey: key });
    const game = created.json<{ id: string }>();
    await hostPost(`/games/${game.id}/start`, {
      idempotencyKey: `${key}-start`,
    });
    return game.id;
  }
  async function settleActivity(
    gameId: string,
    outcomes: { companyId: string; outcome: "custom"; impactBps: number }[],
    key: string,
  ) {
    const current = await snapshot();
    return hostPost(`/games/${gameId}/settle`, {
      outcomes,
      difficulty: "hard",
      expectedRevision: current.party.revision,
      idempotencyKey: `${key}-settle`,
    });
  }
  async function closeActivity(gameId: string, key: string) {
    return hostPost(`/games/${gameId}/close`, {
      idempotencyKey: `${key}-close`,
    });
  }
  async function completeActivity(
    name: string,
    key: string,
    outcomes: { companyId: string; outcome: "custom"; impactBps: number }[],
  ) {
    const gameId = await startActivity(name, key);
    await settleActivity(gameId, outcomes, key);
    await closeActivity(gameId, key);
    return gameId;
  }
  return {
    app,
    db,
    host,
    players: joined,
    base,
    hostPost,
    snapshot,
    trade,
    startActivity,
    settleActivity,
    closeActivity,
    completeActivity,
  };
}

it("publishes public net values and returns without private holdings and omits movement before a baseline exists", async () => {
  const world = await setup();
  try {
    const {
      app,
      db,
      base,
      players,
      trade,
      snapshot,
      startActivity,
      settleActivity,
      closeActivity,
    } = world;
    const [first, second, third] = players;
    if (!first || !second || !third) throw new Error("Missing test players");
    const companyA = first.player.company.id;
    const companyB = second.player.company.id;

    const initial = await snapshot();
    expect(initial.standings).toHaveLength(3);
    expect(
      initial.standings.every(
        (standing) =>
          standing.netValue === "1000000" &&
          standing.returnBps === "0" &&
          standing.rankMovement === null,
      ),
    ).toBe(true);

    await trade(second, companyA, 10, "return-gain-buy");
    await trade(third, companyB, 10, "return-loss-buy");

    const gameId = await startActivity(
      "Avkastningsprovet",
      "leaderboard-returns",
    );
    await settleActivity(
      gameId,
      [
        { companyId: companyA, outcome: "custom", impactBps: 2_000 },
        { companyId: companyB, outcome: "custom", impactBps: -1_000 },
      ],
      "leaderboard-returns",
    );

    const settled = await snapshot();
    expect(
      settled.standings.map(({ companyId, netValue, returnBps }) => ({
        companyId,
        netValue,
        returnBps,
      })),
    ).toEqual([
      {
        companyId: second.player.company.id,
        netValue: "1020000",
        returnBps: "200",
      },
      {
        companyId: first.player.company.id,
        netValue: "1000000",
        returnBps: "0",
      },
      {
        companyId: third.player.company.id,
        netValue: "990000",
        returnBps: "-100",
      },
    ]);
    expect(
      settled.standings.every((standing) => standing.rankMovement === null),
    ).toBe(true);
    const publicStandings = JSON.stringify(settled.standings);
    for (const privateValue of [
      "holdings",
      "cash",
      "quantity",
      "trades",
      second.player.id,
      third.player.id,
    ]) {
      expect(publicStandings).not.toContain(privateValue);
    }
    expect(
      db
        .prepare(
          "SELECT count(*) AS total FROM activity_leaderboard_snapshots WHERE party_id = ?",
        )
        .get(world.host.party.id)?.total,
    ).toBe(0);

    await closeActivity(gameId, "leaderboard-returns");
    const closed = await snapshot();
    expect(
      closed.standings.map(({ companyId, rankMovement }) => ({
        companyId,
        rankMovement,
      })),
    ).toEqual([
      {
        companyId: second.player.company.id,
        rankMovement: { direction: "flat", positions: 0, previousRank: 1 },
      },
      {
        companyId: first.player.company.id,
        rankMovement: { direction: "flat", positions: 0, previousRank: 2 },
      },
      {
        companyId: third.player.company.id,
        rankMovement: { direction: "flat", positions: 0, previousRank: 3 },
      },
    ]);

    const player = await app.inject({
      url: `${base}/snapshot/player`,
      headers: auth(second.token),
    });
    expect(player.statusCode).toBe(200);
    const playerSnapshot = player.json<{
      standings: PublicSnapshot["standings"];
    }>();
    expect(playerSnapshot.standings).toEqual(closed.standings);
  } finally {
    await world.app.close();
  }
});

it("compares movement with the last completed activity and handles up, down, flat and cancelled activities", async () => {
  const world = await setup();
  try {
    const { db, players, trade, snapshot, hostPost, host, completeActivity } =
      world;
    const [first, second, third] = players;
    if (!first || !second || !third) throw new Error("Missing test players");
    const companyA = first.player.company.id;
    const companyB = second.player.company.id;

    await trade(second, companyA, 10, "movement-buy-a");
    await trade(third, companyB, 10, "movement-buy-b");
    await completeActivity("Första aktiviteten", "movement-one", [
      { companyId: companyA, outcome: "custom", impactBps: 2_000 },
      { companyId: companyB, outcome: "custom", impactBps: -1_000 },
    ]);

    const cancelled = await hostPost("/games", {
      name: "Inställd aktivitet",
      idempotencyKey: "movement-cancelled",
    });
    const cancelledGame = cancelled.json<{ id: string }>();
    await hostPost(`/games/${cancelledGame.id}/cancel`, {
      idempotencyKey: "movement-cancel-key",
    });
    expect(
      db
        .prepare(
          "SELECT count(*) AS total FROM activity_leaderboard_snapshots WHERE party_id = ?",
        )
        .get(host.party.id)?.total,
    ).toBe(1);

    const gameId = await world.startActivity(
      "Andra aktiviteten",
      "movement-two",
    );
    await world.settleActivity(
      gameId,
      [
        { companyId: companyA, outcome: "custom", impactBps: -4_000 },
        { companyId: companyB, outcome: "custom", impactBps: 4_000 },
      ],
      "movement-two",
    );

    const settled = await snapshot();
    expect(
      settled.standings.map(({ companyId, returnBps, rankMovement }) => ({
        companyId,
        returnBps,
        rankMovement,
      })),
    ).toEqual([
      {
        companyId: third.player.company.id,
        returnBps: "260",
        rankMovement: { direction: "up", positions: 2, previousRank: 3 },
      },
      {
        companyId: first.player.company.id,
        returnBps: "0",
        rankMovement: { direction: "flat", positions: 0, previousRank: 2 },
      },
      {
        companyId: second.player.company.id,
        returnBps: "-280",
        rankMovement: { direction: "down", positions: 2, previousRank: 1 },
      },
    ]);

    await world.closeActivity(gameId, "movement-two");
    const afterClose = await snapshot();
    expect(
      afterClose.standings.every(
        (standing) => standing.rankMovement?.direction === "flat",
      ),
    ).toBe(true);
    expect(
      afterClose.standings.map(({ companyId, returnBps }) => ({
        companyId,
        returnBps,
      })),
    ).toEqual(
      settled.standings.map(({ companyId, returnBps }) => ({
        companyId,
        returnBps,
      })),
    );
    expect(
      db
        .prepare(
          "SELECT count(*) AS total FROM activity_leaderboard_snapshots WHERE party_id = ?",
        )
        .get(host.party.id)?.total,
    ).toBe(2);
  } finally {
    await world.app.close();
  }
});

it("shares tied ranks in both snapshots and computes movement from the shared competition rank", async () => {
  const world = await setup(["Afton", "Islykta", "Norrsken", "Skymning"]);
  try {
    const {
      players,
      trade,
      completeActivity,
      startActivity,
      settleActivity,
      snapshot,
    } = world;
    const [first, second, third, fourth] = players;
    if (!first || !second || !third || !fourth) {
      throw new Error("Missing test players");
    }
    const companyA = first.player.company.id;
    await trade(second, companyA, 10, "tie-buy-10");
    await trade(third, companyA, 5, "tie-buy-5");

    await completeActivity("Lika ställning", "tie-baseline", [
      { companyId: companyA, outcome: "custom", impactBps: 0 },
    ]);
    const baseline = await snapshot();
    expect(baseline.standings.map(({ rankMovement }) => rankMovement)).toEqual([
      { direction: "flat", positions: 0, previousRank: 1 },
      { direction: "flat", positions: 0, previousRank: 1 },
      { direction: "flat", positions: 0, previousRank: 1 },
      { direction: "flat", positions: 0, previousRank: 1 },
    ]);

    const gameId = await startActivity("Tie-uppgörelsen", "tie-second");
    await settleActivity(
      gameId,
      [{ companyId: companyA, outcome: "custom", impactBps: 2_000 }],
      "tie-second",
    );
    const after = await snapshot();
    expect(
      after.standings.map(({ companyId, rankMovement }) => ({
        companyId,
        rankMovement,
      })),
    ).toEqual([
      {
        companyId: second.player.company.id,
        rankMovement: { direction: "flat", positions: 0, previousRank: 1 },
      },
      {
        companyId: third.player.company.id,
        rankMovement: { direction: "down", positions: 1, previousRank: 1 },
      },
      {
        companyId: first.player.company.id,
        rankMovement: { direction: "down", positions: 2, previousRank: 1 },
      },
      {
        companyId: fourth.player.company.id,
        rankMovement: { direction: "down", positions: 2, previousRank: 1 },
      },
    ]);
  } finally {
    await world.app.close();
  }
});

it("keeps final standings and movement frozen after market closure", async () => {
  const world = await setup();
  try {
    const {
      app,
      db,
      players,
      trade,
      completeActivity,
      startActivity,
      settleActivity,
      snapshot,
    } = world;
    const [first, second, third] = players;
    if (!first || !second || !third) throw new Error("Missing test players");
    const companyA = first.player.company.id;
    const companyB = second.player.company.id;
    await trade(second, companyA, 10, "final-buy-a");
    await trade(third, companyB, 10, "final-buy-b");
    await completeActivity("Grunden", "final-baseline", [
      { companyId: companyA, outcome: "custom", impactBps: 2_000 },
      { companyId: companyB, outcome: "custom", impactBps: -1_000 },
    ]);

    const activeGameId = await startActivity(
      "Sista aktiviteten",
      "final-active",
    );
    await settleActivity(
      activeGameId,
      [
        { companyId: companyA, outcome: "custom", impactBps: -4_000 },
        { companyId: companyB, outcome: "custom", impactBps: 4_000 },
      ],
      "final-active",
    );
    const beforeClose = await snapshot();
    const close = await world.hostPost("/market/close", {
      expectedRevision: beforeClose.party.revision,
      idempotencyKey: "final-close",
    });
    const finalResults = close.json();
    const closed = await snapshot();
    expect(closed.finalResults).toEqual(finalResults);
    expect(closed.standings).toEqual(beforeClose.standings);
    expect(
      closed.standings.find(
        ({ companyId }) => companyId === third.player.company.id,
      )?.rankMovement,
    ).toEqual({ direction: "up", positions: 2, previousRank: 3 });

    const frozenStandings = closed.standings;
    const frozenResults = closed.finalResults;
    await world.closeActivity(activeGameId, "final-active-after-close");
    const afterLateActivityClose = await snapshot();
    expect(afterLateActivityClose.standings).toEqual(frozenStandings);
    expect(afterLateActivityClose.finalResults).toEqual(frozenResults);
    expect(
      db
        .prepare(
          "SELECT count(*) AS total FROM activity_leaderboard_snapshots WHERE party_id = ?",
        )
        .get(world.host.party.id)?.total,
    ).toBe(1);

    const exportResponse = await app.inject({
      url: `${world.base}/market/export`,
      headers: auth(world.host.token),
    });
    expect(exportResponse.statusCode).toBe(200);
    expect(exportResponse.json().results).toEqual(finalResults);
  } finally {
    await world.app.close();
  }
});

it("uses configured starting cash and omits percentages when starting cash is zero", async () => {
  const custom = await setup(["Afton", "Islykta"], 1_500_000);
  try {
    const [first, second] = custom.players;
    if (!first || !second) throw new Error("Missing test players");
    expect(
      (await custom.snapshot()).standings.map(({ returnBps }) => returnBps),
    ).toEqual(["0", "0"]);
    await custom.trade(second, first.player.company.id, 10, "custom-cash-buy");
    await custom.completeActivity("Startkapitalprovet", "custom-cash", [
      {
        companyId: first.player.company.id,
        outcome: "custom",
        impactBps: 2_000,
      },
    ]);
    const after = await custom.snapshot();
    const secondStanding = standingsByCompany(after).get(
      second.player.company.id,
    );
    expect(secondStanding?.netValue).toBe("1520000");
    expect(secondStanding?.returnBps).toBe("133");
  } finally {
    await custom.app.close();
  }

  const zero = await setup(["Afton", "Islykta"], 0);
  try {
    const snapshot = await zero.snapshot();
    expect(snapshot.standings).toHaveLength(2);
    expect(
      snapshot.standings.every(
        (standing) =>
          standing.netValue === "0" &&
          standing.returnBps === null &&
          standing.rankMovement === null,
      ),
    ).toBe(true);
  } finally {
    await zero.app.close();
  }
});
