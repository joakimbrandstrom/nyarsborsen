import {
  DEFAULT_MARKET_RULES,
  DEFAULT_MISSION_PACK,
  type MarketRules,
} from "@nyarsborsen/shared";
import type {
  HostSnapshot,
  PlayerSnapshot,
  PublicSnapshot,
} from "@nyarsborsen/shared/live";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import type { PlayerMission } from "@nyarsborsen/shared/missions";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";

const endpoint = "/api/parties";
const hostSecret = "fictional-restart-host-credential";
const auth = (token?: string) =>
  token ? { authorization: `Bearer ${token}` } : undefined;

type Host = LobbyHost & { token: string };
type Player = LobbyPlayer & { token: string };
type App = ReturnType<typeof createApp>;
type Database = ReturnType<typeof openDatabase>;

const customRules: MarketRules = {
  ...DEFAULT_MARKET_RULES,
  initialQuote: 12_345,
  initialCash: 500_000,
  dividendsEnabled: true,
  optionalEvents: {
    insider: true,
    press_conference: true,
    duel: true,
    alliance: true,
    general_meeting: true,
  },
};

function post(app: App, url: string, token?: string, payload?: object) {
  return app.inject({
    method: "POST",
    url,
    headers: auth(token),
    payload,
  });
}

async function createParty(app: App, name: string) {
  const response = await post(app, endpoint, undefined, { name, hostSecret });
  expect(response.statusCode).toBe(201);
  return response.json<Host>();
}

async function joinParty(
  app: App,
  joinCode: string,
  name: string,
  companyName = `${name} AB`,
) {
  const response = await post(app, `${endpoint}/join`, undefined, {
    joinCode,
    name,
    companyName,
  });
  expect(response.statusCode).toBe(201);
  return response.json<Player>();
}

async function publicSnapshot(app: App, partyId: string) {
  const response = await app.inject(`${endpoint}/${partyId}/snapshot/public`);
  expect(response.statusCode).toBe(200);
  return response.json<PublicSnapshot>();
}

async function hostSnapshot(app: App, partyId: string, token: string) {
  const response = await app.inject({
    url: `${endpoint}/${partyId}/snapshot/host`,
    headers: auth(token),
  });
  expect(response.statusCode).toBe(200);
  return response.json<HostSnapshot>();
}

async function playerSnapshot(app: App, partyId: string, token: string) {
  const response = await app.inject({
    url: `${endpoint}/${partyId}/snapshot/player`,
    headers: auth(token),
  });
  expect(response.statusCode).toBe(200);
  return response.json<PlayerSnapshot>();
}

async function setupClosedGame(
  app: App,
  {
    name = "Första nyårsbörsen",
    rules = customRules,
  }: { name?: string; rules?: MarketRules } = {},
) {
  const host = await createParty(app, name);
  const path = `${endpoint}/${host.party.id}`;
  expect(
    (await post(app, `${path}/market/rules`, host.token, rules)).statusCode,
  ).toBe(200);
  const creator = await joinParty(
    app,
    host.party.joinCode,
    "Snöflingan",
    "Flinga AB",
  );
  const second = await joinParty(
    app,
    host.party.joinCode,
    "Norrskenet",
    "Midnatt AB",
  );
  await joinParty(app, host.party.joinCode, "Gnistan", "Is kristall AB");
  expect(
    (
      await post(app, `${path}/market/status`, host.token, {
        state: "open",
        idempotencyKey: "open-first",
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await post(app, `${path}/trades`, creator.token, {
        companyId: second.player.company.id,
        side: "buy",
        quantity: 2,
        expectedQuote: rules.initialQuote,
        expectedQuoteRevision: 0,
        idempotencyKey: "trade-first",
      })
    ).statusCode,
  ).toBe(200);

  const assigned = await post(app, `${path}/missions/assign`, creator.token);
  expect(assigned.statusCode).toBe(200);
  const mission = assigned.json<PlayerMission>();
  expect(
    (await post(app, `${path}/missions/${mission.id}/claim`, creator.token))
      .statusCode,
  ).toBe(200);
  expect(
    (
      await post(
        app,
        `${path}/host/missions/${mission.id}/review`,
        host.token,
        { decision: "approved" },
      )
    ).statusCode,
  ).toBe(200);

  const dividendPreview = await post(
    app,
    `${path}/market/dividends/preview`,
    host.token,
    {
      companyId: second.player.company.id,
      amountPerShare: 250,
    },
  );
  expect(dividendPreview.statusCode).toBe(200);
  const announced = await post(
    app,
    `${path}/market/dividends/announce`,
    host.token,
    {
      companyId: second.player.company.id,
      amountPerShare: 250,
      expectedRevision: dividendPreview.json<{ revision: number }>().revision,
      idempotencyKey: "announce-first",
    },
  );
  expect(announced.statusCode).toBe(200);
  const dividendId = announced.json<{ id: string }>().id;
  expect(
    (
      await post(
        app,
        `${path}/market/dividends/${dividendId}/settle`,
        host.token,
        { idempotencyKey: "settle-first" },
      )
    ).statusCode,
  ).toBe(200);

  const launch = await post(app, `${path}/optional-events/launch`, host.token, {
    type: "insider",
    participantId: creator.player.id,
    category: "knowledge",
    idempotencyKey: "insider-first",
  });
  expect(launch.statusCode).toBe(200);

  const beforeClose = await publicSnapshot(app, host.party.id);
  const closed = await post(app, `${path}/market/close`, host.token, {
    expectedRevision: beforeClose.party.revision,
    idempotencyKey: "close-first",
  });
  expect(closed.statusCode).toBe(200);
  return { host, creator, second, path, rules };
}

function countForParty(db: Database, table: string, partyId: string) {
  return (
    db
      .prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE party_id = ?`)
      .get(partyId) as { count: number }
  ).count;
}

const cleanTables = [
  "participants",
  "companies",
  "price_points",
  "cash_entries",
  "holdings",
  "trades",
  "games",
  "game_results",
  "missions",
  "market_events",
  "final_market_results",
  "dividends",
  "dividend_holdings",
  "optional_events",
  "shareholder_meetings",
  "shareholder_meeting_holders",
  "shareholder_meeting_votes",
] as const;

describe("starting a new game after market closure", () => {
  let db: Database;
  let app: App;

  beforeEach(() => {
    db = openDatabase(":memory:");
    app = createApp(undefined, db, { hostSecret });
  });

  afterEach(async () => {
    await app.close();
  });

  it("creates a clean independent party, preserves the closed game, and isolates sessions and joins", async () => {
    const { host, creator, path, rules } = await setupClosedGame(app);
    const oldId = host.party.id;
    const oldPublicBefore = await publicSnapshot(app, oldId);
    const oldHostBefore = await hostSnapshot(app, oldId, host.token);
    const oldPlayerBefore = await playerSnapshot(app, oldId, creator.token);
    const oldExportBefore = await app.inject({
      url: `${path}/market/export`,
      headers: auth(host.token),
    });
    expect(oldExportBefore.statusCode).toBe(200);

    const restarted = await post(app, `${path}/restart`, host.token, {
      expectedRevision: oldPublicBefore.party.revision,
      idempotencyKey: "restart-first",
      shareNextGame: true,
    });
    expect(restarted.statusCode).toBe(200);
    const next = restarted.json<Host & { previousPartyId: string }>();
    const nextPath = `${endpoint}/${next.party.id}`;

    expect(next.previousPartyId).toBe(oldId);
    expect(next.party.id).not.toBe(oldId);
    expect(next.party.joinCode).not.toBe(host.party.joinCode);
    expect(next.party).toMatchObject({
      name: "Första nyårsbörsen",
      state: "lobby",
      rosterLocked: false,
      revision: 0,
    });
    expect(next.party.marketRules).toEqual(rules);
    expect(next.settings).toEqual({
      missionPacks: [{ packId: "klassisk", version: 1 }],
    });
    expect(next.participants).toEqual([]);
    expect(next.nextGame).toBeNull();

    for (const table of cleanTables) {
      expect(countForParty(db, table, next.party.id), table).toBe(0);
    }
    const nextPublic = await publicSnapshot(app, next.party.id);
    expect(nextPublic).toMatchObject({
      party: { id: next.party.id, state: "lobby", companies: [] },
      news: [],
      history: [],
      tradeTotals: [],
      standings: [],
      announcedGames: [],
      announcedDividends: [],
      optionalEvents: [],
      shareholderMeetings: [],
      revealedMissions: [],
      finalResults: null,
      nextGame: null,
    });
    expect(nextPublic.party.marketRules).toEqual(rules);

    const oldPublicAfter = await publicSnapshot(app, oldId);
    const oldHostAfter = await hostSnapshot(app, oldId, host.token);
    const oldPlayerAfter = await playerSnapshot(app, oldId, creator.token);
    const oldExportAfter = await app.inject({
      url: `${path}/market/export`,
      headers: auth(host.token),
    });
    expect(oldExportAfter.body).toBe(oldExportBefore.body);
    expect(oldPublicAfter.party).toEqual(oldPublicBefore.party);
    expect(oldPublicAfter.finalResults).toEqual(oldPublicBefore.finalResults);
    expect(oldPublicAfter.news).toEqual(oldPublicBefore.news);
    expect(oldPublicAfter.standings).toEqual(oldPublicBefore.standings);
    expect(oldPublicAfter.history).toEqual(oldPublicBefore.history);
    expect(oldHostAfter.finalResults).toEqual(oldHostBefore.finalResults);
    expect(oldHostAfter.dividends).toEqual(oldHostBefore.dividends);
    expect(oldHostAfter.missions).toEqual(oldHostBefore.missions);
    expect(oldHostAfter.optionalEvents).toEqual(oldHostBefore.optionalEvents);
    expect(oldPlayerAfter.portfolio).toEqual(oldPlayerBefore.portfolio);
    expect(oldPlayerAfter.dividendCredits).toEqual(
      oldPlayerBefore.dividendCredits,
    );
    expect(oldPublicAfter.party.state).toBe("closed");
    expect(oldHostAfter.nextGame).toEqual({
      partyId: next.party.id,
      name: next.party.name,
      joinCode: next.party.joinCode,
      joinUrl: next.party.joinUrl,
      state: "lobby",
      visible: true,
    });
    expect(oldPublicAfter.nextGame).toEqual({
      partyId: next.party.id,
      name: next.party.name,
      joinCode: next.party.joinCode,
      joinUrl: next.party.joinUrl,
      state: "lobby",
    });
    expect(oldPublicAfter.nextGame).not.toHaveProperty("visible");
    expect(oldPlayerAfter.nextGame).toEqual(oldPublicAfter.nextGame);
    expect(JSON.stringify(oldPublicAfter)).not.toContain(next.token);
    expect(JSON.stringify(oldPublicAfter)).not.toContain(host.token);
    expect(JSON.stringify(oldPublicAfter)).not.toContain(hostSecret);

    // Guests may reuse display and company names in the fresh party.
    const joined = await joinParty(
      app,
      next.party.joinCode,
      "Snöflingan",
      "Flinga AB",
    );
    expect(joined.party.id).toBe(next.party.id);
    expect(joined.player.company.quote).toBe(rules.initialQuote);
    const newPlayer = await playerSnapshot(app, next.party.id, joined.token);
    expect(newPlayer.portfolio).toEqual({
      cash: rules.initialCash,
      holdings: [],
      netValue: String(rules.initialCash),
    });
    expect(newPlayer.party.companies).toHaveLength(1);
    expect(newPlayer.nextGame).toBeNull();

    expect(
      (
        await post(app, `${nextPath}/market/status`, next.token, {
          state: "open",
          idempotencyKey: "open-next",
        })
      ).statusCode,
    ).toBe(200);
    expect((await publicSnapshot(app, next.party.id)).party.state).toBe("open");
    expect((await publicSnapshot(app, oldId)).party.state).toBe("closed");

    // Old credentials cannot access or mutate the new game, and vice versa.
    expect(
      (
        await post(app, `${nextPath}/market/status`, host.token, {
          state: "halted",
          idempotencyKey: "old-host-attempt",
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (await post(app, `${nextPath}/missions/assign`, creator.token))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          url: `${path}/snapshot/player`,
          headers: auth(joined.token),
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await post(app, `${endpoint}/recover`, creator.token, {
          joinCode: next.party.joinCode,
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await post(app, `${path}/next-game-link`, next.token, {
          visible: false,
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          url: `${nextPath}/snapshot/host`,
          headers: auth(next.token),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          url: `${path}/snapshot/player`,
          headers: auth(creator.token),
        })
      ).statusCode,
    ).toBe(200);

    const resolved = await app.inject(
      `${endpoint}/by-code/${next.party.joinCode}`,
    );
    expect(resolved.json()).toEqual({ id: next.party.id });
    const oldCodeLookup = await app.inject(
      `${endpoint}/by-code/${host.party.joinCode}`,
    );
    expect(oldCodeLookup.json()).toEqual({ id: oldId });
    const oldCodeJoin = await post(app, `${endpoint}/join`, undefined, {
      joinCode: host.party.joinCode,
      name: "Sen gäst",
      companyName: "Sen AB",
    });
    expect(oldCodeJoin.statusCode).toBe(409);
    expect(oldCodeJoin.json()).toMatchObject({ error: "registration_closed" });
  });

  it("is idempotent across concurrent retries, conflicts, and server restart", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nyarsborsen-restart-"));
    const file = join(directory, "restart.sqlite");
    let persistentDb = openDatabase(file);
    let persistent = createApp(undefined, persistentDb, { hostSecret });
    try {
      const { host, path } = await setupClosedGame(persistent);
      const oldPublic = await publicSnapshot(persistent, host.party.id);
      const body = {
        expectedRevision: oldPublic.party.revision,
        idempotencyKey: "restart-idempotent",
        shareNextGame: false,
      };
      const [first, second] = await Promise.all([
        post(persistent, `${path}/restart`, host.token, body),
        post(persistent, `${path}/restart`, host.token, body),
      ]);
      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      const nextFirst = first.json<Host>();
      const nextSecond = second.json<Host>();
      expect(nextSecond.party.id).toBe(nextFirst.party.id);
      expect(nextFirst.token).not.toBe(nextSecond.token);
      expect(
        (
          await persistent.inject({
            url: `${endpoint}/${nextFirst.party.id}/snapshot/host`,
            headers: auth(nextSecond.token),
          })
        ).statusCode,
      ).toBe(200);

      const partyCount = persistentDb
        .prepare("SELECT COUNT(*) AS count FROM parties")
        .get() as { count: number };
      expect(partyCount.count).toBe(2);
      const restartCount = persistentDb
        .prepare("SELECT COUNT(*) AS count FROM party_restarts")
        .get() as { count: number };
      expect(restartCount.count).toBe(1);

      const conflict = await post(persistent, `${path}/restart`, host.token, {
        ...body,
        name: "Annan nyårsbörs",
      });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json()).toMatchObject({ error: "request_conflict" });

      const duplicate = await post(persistent, `${path}/restart`, host.token, {
        ...body,
        idempotencyKey: "restart-different-key",
      });
      expect(duplicate.statusCode).toBe(409);
      expect(duplicate.json()).toMatchObject({
        error: "restart_already_started",
      });
      expect(
        (
          persistentDb
            .prepare("SELECT COUNT(*) AS count FROM parties")
            .get() as { count: number }
        ).count,
      ).toBe(2);

      // Hidden by default: old views do not show the next game link.
      expect(
        (await publicSnapshot(persistent, host.party.id)).nextGame,
      ).toBeNull();
      expect(
        (await hostSnapshot(persistent, host.party.id, host.token)).nextGame,
      ).toMatchObject({ visible: false, partyId: nextFirst.party.id });

      // Retry the same request after a full server restart.
      await persistent.close();
      persistentDb = openDatabase(file);
      persistent = createApp(undefined, persistentDb, { hostSecret });
      const retried = await post(
        persistent,
        `${path}/restart`,
        host.token,
        body,
      );
      expect(retried.statusCode).toBe(200);
      const nextRetried = retried.json<Host>();
      expect(nextRetried.party.id).toBe(nextFirst.party.id);
      expect(nextRetried.token).not.toBe(nextFirst.token);
      expect(
        (
          await persistent.inject({
            url: `${endpoint}/${nextRetried.party.id}/snapshot/host`,
            headers: auth(nextRetried.token),
          })
        ).statusCode,
      ).toBe(200);
    } finally {
      await persistent.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects unauthorized, premature, stale, and invalid restart attempts", async () => {
    const host = await createParty(app, "För tidig börsen");
    const path = `${endpoint}/${host.party.id}`;
    const player = await joinParty(
      app,
      host.party.joinCode,
      "Vakten",
      "Vakt AB",
    );
    const otherHost = await createParty(app, "Annan börs");
    const current = await publicSnapshot(app, host.party.id);
    const validBody = {
      expectedRevision: current.party.revision,
      idempotencyKey: "premature",
    };

    expect(
      (await post(app, `${path}/restart`, undefined, validBody)).statusCode,
    ).toBe(401);
    expect(
      (await post(app, `${path}/restart`, player.token, validBody)).statusCode,
    ).toBe(403);
    expect(
      (await post(app, `${path}/restart`, otherHost.token, validBody))
        .statusCode,
    ).toBe(401);
    expect(
      (await post(app, `${path}/restart`, host.token, validBody)).statusCode,
    ).toBe(409);
    expect(
      (await post(app, `${path}/restart`, host.token, validBody)).json(),
    ).toMatchObject({
      error: "restart_unavailable",
    });

    expect(
      (
        await post(app, `${path}/market/status`, host.token, {
          state: "open",
          idempotencyKey: "open-premature",
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await post(app, `${path}/restart`, host.token, validBody)).statusCode,
    ).toBe(409);
    expect(
      (
        await post(app, `${path}/market/status`, host.token, {
          state: "halted",
          idempotencyKey: "halt-premature",
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await post(app, `${path}/restart`, host.token, validBody)).statusCode,
    ).toBe(409);

    const closedSnapshot = await publicSnapshot(app, host.party.id);
    const closed = await post(app, `${path}/market/close`, host.token, {
      expectedRevision: closedSnapshot.party.revision,
      idempotencyKey: "close-premature",
    });
    expect(closed.statusCode).toBe(200);
    const closedRevision = closed.json<{ revision: number }>().revision;

    expect(
      (await post(app, `${path}/next-game-link`, host.token, { visible: true }))
        .statusCode,
    ).toBe(409);
    expect(
      (
        await post(app, `${path}/next-game-link`, player.token, {
          visible: true,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await post(app, `${path}/restart`, host.token, {
          expectedRevision: closedRevision - 1,
          idempotencyKey: "stale",
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await post(app, `${path}/restart`, host.token, {
          expectedRevision: closedRevision,
          idempotencyKey: "bad-rules",
          marketRules: { ...DEFAULT_MARKET_RULES, initialQuote: 0 },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await post(app, `${path}/restart`, host.token, {
          expectedRevision: closedRevision,
          idempotencyKey: "bad-settings",
          settings: { missionPacks: [{ packId: "missing", version: 1 }] },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await post(app, `${path}/restart`, host.token, {
          expectedRevision: closedRevision,
          idempotencyKey: "bad-name",
          name: "   ",
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await post(app, `${path}/restart`, host.token, {
          expectedRevision: closedRevision,
          idempotencyKey: "bad-share",
          shareNextGame: "yes",
        })
      ).statusCode,
    ).toBe(400);

    const archived = await post(app, `${path}/archive`, host.token, {
      expectedRevision: closedRevision,
      idempotencyKey: "archive-before-restart",
    });
    expect(archived.statusCode).toBe(200);
    const archivedRevision = archived.json<{ revision: number }>().revision;
    const restarted = await post(app, `${path}/restart`, host.token, {
      expectedRevision: archivedRevision,
      idempotencyKey: "after-archive",
    });
    expect(restarted.statusCode).toBe(200);
    expect((await publicSnapshot(app, host.party.id)).party.state).toBe(
      "archived",
    );
    expect((await publicSnapshot(app, host.party.id)).finalResults).toEqual(
      closed.json(),
    );
  });

  it("reuses or replaces validated rules, template content, and link visibility before opening", async () => {
    const templateRules: MarketRules = {
      ...DEFAULT_MARKET_RULES,
      initialQuote: 20_000,
      initialCash: 250_000,
      dividendsEnabled: true,
    };
    const createdTemplate = await post(
      app,
      "/api/content/templates",
      (await loadHostToken(app)).token,
      {
        templateId: "nyarsmall",
        name: "Nyårsmall",
        description: "Testmall för nytt spel",
        marketRules: templateRules,
        settings: {
          missionPacks: [
            {
              packId: DEFAULT_MISSION_PACK.packId,
              version: DEFAULT_MISSION_PACK.version,
            },
          ],
        },
        missionPacks: [DEFAULT_MISSION_PACK],
      },
    );
    expect(createdTemplate.statusCode).toBe(200);

    const first = await setupClosedGame(app, { name: "Mallkällan" });
    const firstRevision = (await publicSnapshot(app, first.host.party.id)).party
      .revision;
    const fromTemplate = await post(
      app,
      `${first.path}/restart`,
      first.host.token,
      {
        expectedRevision: firstRevision,
        idempotencyKey: "restart-from-template",
        templateId: "nyarsmall",
        templateVersion: 1,
        shareNextGame: true,
      },
    );
    expect(fromTemplate.statusCode).toBe(200);
    const templated = fromTemplate.json<Host>();
    expect(templated.party.marketRules).toEqual(templateRules);
    expect(templated.template).toEqual({
      templateId: "nyarsmall",
      version: 1,
    });

    const nextLink = await post(
      app,
      `${first.path}/next-game-link`,
      first.host.token,
      { visible: false },
    );
    expect(nextLink.statusCode).toBe(200);
    expect(nextLink.json<LobbyHost>().nextGame).toMatchObject({
      partyId: templated.party.id,
      visible: false,
    });
    expect(
      (await publicSnapshot(app, first.host.party.id)).nextGame,
    ).toBeNull();
    // The new lobby still lets the host adjust rules and settings before opening.
    const adjustedRules: MarketRules = {
      ...templateRules,
      initialQuote: 15_000,
      initialCash: 300_000,
    };
    expect(
      (
        await post(
          app,
          `${endpoint}/${templated.party.id}/market/rules`,
          templated.token,
          adjustedRules,
        )
      ).statusCode,
    ).toBe(200);
    const joined = await joinParty(
      app,
      templated.party.joinCode,
      "Nya gästen",
      "Nya bolaget AB",
    );
    expect(joined.player.company.quote).toBe(15_000);
    expect(
      (await publicSnapshot(app, templated.party.id)).party.marketRules,
    ).toEqual(adjustedRules);

    const second = await setupClosedGame(app, { name: "Regelkällan" });
    const secondRevision = (await publicSnapshot(app, second.host.party.id))
      .party.revision;
    const overrideRules: MarketRules = {
      ...DEFAULT_MARKET_RULES,
      initialQuote: 9_000,
      initialCash: 400_000,
    };
    const overridden = await post(
      app,
      `${second.path}/restart`,
      second.host.token,
      {
        expectedRevision: secondRevision,
        idempotencyKey: "restart-override",
        name: "Nästa regelbörs",
        marketRules: overrideRules,
      },
    );
    expect(overridden.statusCode).toBe(200);
    const nextOverride = overridden.json<Host>();
    expect(nextOverride.party.name).toBe("Nästa regelbörs");
    expect(nextOverride.party.marketRules).toEqual(overrideRules);
    expect(nextOverride.template).toBeNull();
    expect(
      (
        await post(
          app,
          `${endpoint}/${nextOverride.party.id}/market/rules`,
          nextOverride.token,
          { ...overrideRules, initialQuote: 0 },
        )
      ).statusCode,
    ).toBe(400);
  });
});

async function loadHostToken(app: App) {
  const created = await post(app, endpoint, undefined, {
    name: "Mallvärdens börs",
    hostSecret,
  });
  expect(created.statusCode).toBe(201);
  return created.json<Host>();
}
