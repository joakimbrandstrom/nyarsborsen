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

type Database = ReturnType<typeof openDatabase>;

function persistedClosedResults(
  prefix: string,
  {
    secondQuote,
    secondNetValue = "1000000",
    investor = [`${prefix}-company-a`],
    investorNames,
    missions = [`${prefix}-company-b`],
    mostApprovedMissions = 1,
  }: {
    secondQuote: number;
    secondNetValue?: string;
    investor?: string[];
    investorNames?: string[];
    missions?: string[];
    mostApprovedMissions?: number;
  },
) {
  const companyA = `${prefix}-company-a`;
  const companyB = `${prefix}-company-b`;
  return {
    closedAt: "2026-12-31T23:00:00.000Z",
    revision: 2,
    companies: [
      {
        id: companyA,
        name: "Gammalt Bolag AB",
        initialQuote: 10000,
        quote: 12000,
        quoteRevision: 1,
      },
      {
        id: companyB,
        name: "Nytt Bolag AB",
        initialQuote: 10000,
        quote: secondQuote,
        quoteRevision: 1,
      },
    ],
    standings: [
      {
        companyId: companyA,
        companyName: "Gammalt Bolag AB",
        netValue: "1200000",
      },
      {
        companyId: companyB,
        companyName: "Nytt Bolag AB",
        netValue: secondNetValue,
      },
    ],
    awards: {
      investor,
      ...(investorNames === undefined ? {} : { investorNames }),
      growth: [companyA],
      missions,
    },
    mostApprovedMissions,
  };
}

function readPersistedResultsJson(db: Database, partyId: string) {
  return (
    db
      .prepare(
        "SELECT results_json AS json FROM final_market_results WHERE party_id = ?",
      )
      .get(partyId) as { json: string }
  ).json;
}

function seedPersistedClosedParty(
  db: Database,
  {
    partyId,
    joinCode,
    partyName,
    prefix,
    now,
    storedKey,
    storedResults,
    secondQuote,
  }: {
    partyId: string;
    joinCode: string;
    partyName: string;
    prefix: string;
    now: string;
    storedKey: string;
    storedResults: object;
    secondQuote: number;
  },
) {
  const participantA = `${prefix}-participant-a`;
  const participantB = `${prefix}-participant-b`;
  const companyA = `${prefix}-company-a`;
  const companyB = `${prefix}-company-b`;
  db.prepare(
    "INSERT INTO parties (id, join_code, name, state, roster_locked, rules_json, revision, created_at, closed_at) VALUES (?, ?, ?, 'closed', 1, '{}', 2, ?, ?)",
  ).run(partyId, joinCode, partyName, now, now);
  const participant = db.prepare(
    "INSERT INTO participants (party_id, id, name, name_key, joined_at) VALUES (?, ?, ?, ?, ?)",
  );
  participant.run(
    partyId,
    participantA,
    "Gammal Investerare",
    "gammal investerare",
    now,
  );
  participant.run(
    partyId,
    participantB,
    "Nya Investeraren",
    "nya investeraren",
    now,
  );
  const company = db.prepare(
    "INSERT INTO companies (party_id, id, owner_id, name, name_key, initial_quote, quote, quote_revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  company.run(
    partyId,
    companyA,
    participantA,
    "Gammalt Bolag AB",
    "gammalt bolag ab",
    10000,
    12000,
    1,
  );
  company.run(
    partyId,
    companyB,
    participantB,
    "Nytt Bolag AB",
    "nytt bolag ab",
    10000,
    secondQuote,
    1,
  );
  const price = db.prepare(
    "INSERT INTO price_points (party_id, company_id, revision, quote, created_at) VALUES (?, ?, 0, ?, ?)",
  );
  price.run(partyId, companyA, 10000, now);
  price.run(partyId, companyB, 10000, now);
  const storedJson = JSON.stringify(storedResults);
  db.prepare(
    "INSERT INTO final_market_results (party_id, idempotency_key, results_json) VALUES (?, ?, ?)",
  ).run(partyId, storedKey, storedJson);
  return { participantA, participantB, companyA, companyB, storedJson };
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
    expect(results.standings).toEqual([
      {
        companyId: firstId,
        companyName: first.player.company.name,
        investorName: first.player.name,
        netValue: "1000200",
      },
      {
        companyId: secondId,
        companyName: second.player.company.name,
        investorName: second.player.name,
        netValue: "1000200",
      },
      {
        companyId: third.player.company.id,
        companyName: third.player.company.name,
        investorName: third.player.name,
        netValue: "1000000",
      },
    ]);
    expect(
      results.companies.map(({ name, ceoName, quote }) => ({
        name,
        ceoName,
        quote,
      })),
    ).toEqual([
      {
        name: first.player.company.name,
        ceoName: first.player.name,
        quote: 10100,
      },
      {
        name: second.player.company.name,
        ceoName: second.player.name,
        quote: 10100,
      },
      {
        name: third.player.company.name,
        ceoName: third.player.name,
        quote: 10000,
      },
    ]);
    expect(results.awards).toEqual({
      investor: [firstId, secondId],
      investorNames: [first.player.name, second.player.name],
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
    for (const secret of [
      hostSecret,
      host.token,
      first.token,
      second.token,
      third.token,
    ]) {
      expect(JSON.stringify(final)).not.toContain(secret);
    }
    expect(JSON.stringify(final)).not.toContain(first.player.id);
    expect(JSON.stringify(final)).not.toContain(third.player.id);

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

it("enriches previously persisted closed results without rewriting stored JSON", async () => {
  const db = openDatabase(":memory:");
  const app = createApp(undefined, db, { hostSecret });
  const now = "2026-12-31T23:00:00.000Z";
  const partyId = "legacy-party";
  const legacyResults = persistedClosedResults("legacy", {
    secondQuote: 9000,
  });
  try {
    const { participantA, participantB, storedJson } = seedPersistedClosedParty(
      db,
      {
        partyId,
        joinCode: "LEGACY",
        partyName: "Gammelbörsen",
        prefix: "legacy",
        now,
        storedKey: "legacy-close",
        storedResults: legacyResults,
        secondQuote: 9000,
      },
    );

    const hostSession = await post(app, `${endpoint}/host-session`, undefined, {
      joinCode: "LEGACY",
      hostSecret,
    });
    expect(hostSession.statusCode).toBe(200);
    const hostToken = hostSession.json<{ token: string }>().token;

    const expectedResults: FinalResults = {
      ...legacyResults,
      companies: [
        {
          ...legacyResults.companies[0]!,
          ceoName: "Gammal Investerare",
        },
        {
          ...legacyResults.companies[1]!,
          ceoName: "Nya Investeraren",
        },
      ],
      standings: [
        {
          ...legacyResults.standings[0]!,
          investorName: "Gammal Investerare",
        },
        {
          ...legacyResults.standings[1]!,
          investorName: "Nya Investeraren",
        },
      ],
      awards: {
        ...legacyResults.awards,
        investorNames: ["Gammal Investerare"],
      },
    };

    const snapshotPath = `${endpoint}/${partyId}/snapshot/public`;
    const publicResponse = await app.inject(snapshotPath);
    expect(publicResponse.statusCode).toBe(200);
    const final = publicResponse.json<PublicSnapshot>();
    expect(final.finalResults).toEqual(expectedResults);
    expect(final.party.companies.map(({ ceoName }) => ceoName)).toEqual([
      "Gammal Investerare",
      "Nya Investeraren",
    ]);
    for (const secret of [hostSecret, hostToken]) {
      expect(JSON.stringify(final)).not.toContain(secret);
    }
    expect(JSON.stringify(final)).not.toContain(participantA);
    expect(JSON.stringify(final)).not.toContain(participantB);

    const exportPath = `${endpoint}/${partyId}/market/export`;
    const exported = await app.inject({
      url: exportPath,
      headers: headers(hostToken),
    });
    expect(exported.statusCode).toBe(200);
    expect(exported.json<MarketSummary>().results).toEqual(expectedResults);

    const closePath = `${endpoint}/${partyId}/market/close`;
    const retry = await post(app, closePath, hostToken, {
      expectedRevision: 1,
      idempotencyKey: "legacy-close",
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json<FinalResults>()).toEqual(expectedResults);
    expect(
      (
        await post(app, closePath, hostToken, {
          expectedRevision: 1,
          idempotencyKey: "fresh-legacy-close",
        })
      ).statusCode,
    ).toBe(409);

    expect(readPersistedResultsJson(db, partyId)).toBe(storedJson);
  } finally {
    await app.close();
  }
});

it("repairs misaligned stored investorNames without rewriting stored JSON", async () => {
  const db = openDatabase(":memory:");
  const app = createApp(undefined, db, { hostSecret });
  const now = "2026-12-31T23:00:00.000Z";
  const partyId = "corrupt-party";
  const storedResults = persistedClosedResults("corrupt", {
    secondQuote: 11000,
    secondNetValue: "1200000",
    investor: ["corrupt-company-a", "corrupt-company-b"],
    investorNames: ["Endast en"],
    missions: [],
    mostApprovedMissions: 0,
  });
  try {
    const { participantA, participantB, storedJson } = seedPersistedClosedParty(
      db,
      {
        partyId,
        joinCode: "CORRUP",
        partyName: "Korruptbörsen",
        prefix: "corrupt",
        now,
        storedKey: "corrupt-close",
        storedResults,
        secondQuote: 11000,
      },
    );

    const publicResponse = await app.inject(
      `${endpoint}/${partyId}/snapshot/public`,
    );
    expect(publicResponse.statusCode).toBe(200);
    const final = publicResponse.json<PublicSnapshot>();
    expect(final.finalResults).toMatchObject({
      awards: {
        investor: ["corrupt-company-a", "corrupt-company-b"],
        investorNames: ["Gammal Investerare", "Nya Investeraren"],
      },
    });
    expect(final.finalResults?.standings).toEqual([
      {
        companyId: "corrupt-company-a",
        companyName: "Gammalt Bolag AB",
        investorName: "Gammal Investerare",
        netValue: "1200000",
      },
      {
        companyId: "corrupt-company-b",
        companyName: "Nytt Bolag AB",
        investorName: "Nya Investeraren",
        netValue: "1200000",
      },
    ]);
    expect(final.finalResults?.companies.map(({ ceoName }) => ceoName)).toEqual(
      ["Gammal Investerare", "Nya Investeraren"],
    );
    expect(JSON.stringify(final)).not.toContain(hostSecret);
    expect(JSON.stringify(final)).not.toContain(participantA);
    expect(JSON.stringify(final)).not.toContain(participantB);

    expect(readPersistedResultsJson(db, partyId)).toBe(storedJson);
  } finally {
    await app.close();
  }
});

it.each([
  {
    label: "preserves padded stored CEO, investor and award names",
    storedInvestorNames: ["  Bo  "],
    expectedInvestorNames: ["  Bo  "],
  },
  {
    label:
      "derives padded legacy award names when stored investorNames are missing",
    storedInvestorNames: undefined,
    expectedInvestorNames: ["  Bo  "],
  },
])("$label", async ({ storedInvestorNames, expectedInvestorNames }) => {
  const db = openDatabase(":memory:");
  const app = createApp(undefined, db, { hostSecret });
  const now = "2026-12-31T23:00:00.000Z";
  const partyId = "padded-party";
  const base = persistedClosedResults("padded", {
    secondQuote: 9000,
    ...(storedInvestorNames === undefined
      ? {}
      : { investorNames: storedInvestorNames }),
  });
  const storedResults = {
    ...base,
    companies: [
      { ...base.companies[0]!, ceoName: " Anna " },
      base.companies[1]!,
    ],
    standings: [
      { ...base.standings[0]!, investorName: "  Bo  " },
      base.standings[1]!,
    ],
  };
  try {
    const { storedJson } = seedPersistedClosedParty(db, {
      partyId,
      joinCode: "PADDED",
      partyName: "Paddbörsen",
      prefix: "padded",
      now,
      storedKey: "padded-close",
      storedResults,
      secondQuote: 9000,
    });

    const publicResponse = await app.inject(
      `${endpoint}/${partyId}/snapshot/public`,
    );
    expect(publicResponse.statusCode).toBe(200);
    const final = publicResponse.json<PublicSnapshot>();
    expect(final.finalResults?.companies[0]?.ceoName).toBe(" Anna ");
    expect(final.finalResults?.standings[0]?.investorName).toBe("  Bo  ");
    expect(final.finalResults?.awards.investorNames).toEqual(
      expectedInvestorNames,
    );
    expect(readPersistedResultsJson(db, partyId)).toBe(storedJson);
  } finally {
    await app.close();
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
