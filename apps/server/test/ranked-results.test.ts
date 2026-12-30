import { DEFAULT_MARKET_RULES, type MarketRules } from "@nyarsborsen/shared";
import type {
  HostSnapshot,
  PlayerSnapshot,
  PublicSnapshot,
} from "@nyarsborsen/shared/live";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";
import { migrations } from "../src/db/schema.js";

const endpoint = "/api/parties";
const hostSecret = "fictional-ranked-results-secret";
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

type Change = {
  companyId: string;
  beforeQuote: number;
  quote: number;
  outcome: string;
  baseImpactBps: number;
  impactBps: number;
  lastPlace: boolean;
  lastPlaceChoice: "rank" | "penalty" | null;
};
type Preview = { revision: number; changes: Change[] };
type Settlement = {
  id: string;
  revision: number;
  changes: { companyId: string; beforeQuote: number; quote: number }[];
};
type Game = { id: string; name: string; state: string };

describe("ranked activity results 1st through 10th", () => {
  let db: ReturnType<typeof openDatabase>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    app = createApp(undefined, db, { hostSecret });
  });

  afterEach(async () => {
    await app.close();
  });

  async function setup(
    playerCount: number,
    options: { rules?: MarketRules; legacyRulesJson?: string } = {},
  ) {
    const created = await app.inject({
      method: "POST",
      url: endpoint,
      payload: { name: "Placeringsbörsen", hostSecret },
    });
    expect(created.statusCode).toBe(201);
    const host = created.json<LobbyHost & { token: string }>();
    const partyPath = `${endpoint}/${host.party.id}`;
    const players: (LobbyPlayer & { token: string })[] = [];
    for (let index = 0; index < playerCount; index += 1) {
      const response = await app.inject({
        method: "POST",
        url: `${endpoint}/join`,
        payload: {
          joinCode: host.party.joinCode,
          name: `Spelare ${index + 1}`,
          companyName: `Bolag ${index + 1} AB`,
        },
      });
      expect(response.statusCode).toBe(201);
      players.push(response.json<LobbyPlayer & { token: string }>());
    }
    const hostPost = (path: string, payload: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: `${partyPath}${path}`,
        headers: auth(host.token),
        payload,
      });
    if (options.rules) {
      expect((await hostPost("/market/rules", options.rules)).statusCode).toBe(
        200,
      );
    }
    if (options.legacyRulesJson !== undefined) {
      db.prepare("UPDATE parties SET rules_json = ? WHERE id = ?").run(
        options.legacyRulesJson,
        host.party.id,
      );
    }
    expect(
      (
        await hostPost("/market/status", {
          state: "open",
          idempotencyKey: "open-ranked",
        })
      ).statusCode,
    ).toBe(200);

    let gameCounter = 0;
    async function announceGame(name = `Aktivitet ${gameCounter + 1}`) {
      gameCounter += 1;
      const response = await hostPost("/games", {
        name,
        idempotencyKey: `game-${gameCounter}`,
      });
      expect(response.statusCode).toBe(200);
      return response.json<Game>();
    }
    async function startGame(gameId: string, key = "start-ranked") {
      const response = await hostPost(`/games/${gameId}/start`, {
        idempotencyKey: key,
      });
      expect(response.statusCode).toBe(200);
    }
    async function publicSnapshot() {
      const response = await app.inject(`${partyPath}/snapshot/public`);
      expect(response.statusCode).toBe(200);
      return response.json<PublicSnapshot>();
    }
    async function playerSnapshot(player: LobbyPlayer & { token: string }) {
      const response = await app.inject({
        url: `${partyPath}/snapshot/player`,
        headers: auth(player.token),
      });
      expect(response.statusCode).toBe(200);
      return response.json<PlayerSnapshot>();
    }
    async function hostSnapshot() {
      const response = await app.inject({
        url: `${partyPath}/snapshot/host`,
        headers: auth(host.token),
      });
      expect(response.statusCode).toBe(200);
      return response.json<HostSnapshot>();
    }
    return {
      host,
      players,
      partyPath,
      hostPost,
      announceGame,
      startGame,
      publicSnapshot,
      playerSnapshot,
      hostSnapshot,
    };
  }

  it("records third and tenth place, preserves ties and retries settlements idempotently", async () => {
    const {
      host,
      players,
      hostPost,
      announceGame,
      startGame,
      publicSnapshot,
      playerSnapshot,
      hostSnapshot,
    } = await setup(10);
    const game = await announceGame("Tiokampen");
    const outcomes = [
      { companyId: players[0]!.player.company.id, outcome: "first" },
      { companyId: players[1]!.player.company.id, outcome: "second" },
      { companyId: players[2]!.player.company.id, outcome: "third" },
      { companyId: players[9]!.player.company.id, outcome: "tenth" },
    ];
    expect(
      (await hostPost(`/games/${game.id}/preview`, { outcomes })).statusCode,
    ).toBe(409);
    await startGame(game.id);

    const previewResponse = await hostPost(`/games/${game.id}/preview`, {
      outcomes,
      difficulty: "normal",
    });
    expect(previewResponse.statusCode).toBe(200);
    const preview = previewResponse.json<Preview>();
    expect(preview.changes).toEqual([
      {
        companyId: players[0]!.player.company.id,
        beforeQuote: 10_000,
        quote: 11_000,
        outcome: "first",
        baseImpactBps: 2_000,
        impactBps: 1_000,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: players[1]!.player.company.id,
        beforeQuote: 10_000,
        quote: 10_500,
        outcome: "second",
        baseImpactBps: 1_000,
        impactBps: 500,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: players[2]!.player.company.id,
        beforeQuote: 10_000,
        quote: 10_400,
        outcome: "third",
        baseImpactBps: 800,
        impactBps: 400,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: players[9]!.player.company.id,
        beforeQuote: 10_000,
        quote: 10_000,
        outcome: "tenth",
        baseImpactBps: 0,
        impactBps: 0,
        lastPlace: false,
        lastPlaceChoice: null,
      },
    ]);

    const settle = {
      outcomes,
      difficulty: "normal",
      expectedRevision: preview.revision,
      idempotencyKey: "settle-ranked",
    };
    const settled = await hostPost(`/games/${game.id}/settle`, settle);
    expect(settled.statusCode).toBe(200);
    const event = settled.json<Settlement>();
    expect(event.changes).toEqual(
      preview.changes.map(({ companyId, beforeQuote, quote }) => ({
        companyId,
        beforeQuote,
        quote,
      })),
    );
    const retry = await hostPost(`/games/${game.id}/settle`, settle);
    expect(retry.statusCode).toBe(200);
    expect(retry.json<Settlement>()).toEqual(event);
    expect(
      db
        .prepare(
          "SELECT count(*) AS total FROM market_events WHERE party_id = ? AND game_id = ?",
        )
        .get(host.party.id, game.id)?.total,
    ).toBe(1);
    expect(
      db
        .prepare(
          `SELECT company_id AS companyId, outcome, impact_bps AS impactBps,
             last_place AS lastPlace, last_place_choice AS lastPlaceChoice
           FROM game_results WHERE party_id = ? AND game_id = ?
           ORDER BY outcome`,
        )
        .all(host.party.id, game.id),
    ).toEqual([
      {
        companyId: players[0]!.player.company.id,
        outcome: "first",
        impactBps: 1_000,
        lastPlace: 0,
        lastPlaceChoice: null,
      },
      {
        companyId: players[1]!.player.company.id,
        outcome: "second",
        impactBps: 500,
        lastPlace: 0,
        lastPlaceChoice: null,
      },
      {
        companyId: players[9]!.player.company.id,
        outcome: "tenth",
        impactBps: 0,
        lastPlace: 0,
        lastPlaceChoice: null,
      },
      {
        companyId: players[2]!.player.company.id,
        outcome: "third",
        impactBps: 400,
        lastPlace: 0,
        lastPlaceChoice: null,
      },
    ]);

    const snapshot = await publicSnapshot();
    const news = snapshot.news.find(({ id }) => id === event.id);
    expect(news?.winnerCompanyIds).toEqual([players[0]!.player.company.id]);
    expect(news?.placements).toEqual([
      {
        companyId: players[0]!.player.company.id,
        outcome: "first",
        impactBps: 1_000,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: players[1]!.player.company.id,
        outcome: "second",
        impactBps: 500,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: players[2]!.player.company.id,
        outcome: "third",
        impactBps: 400,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: players[9]!.player.company.id,
        outcome: "tenth",
        impactBps: 0,
        lastPlace: false,
        lastPlaceChoice: null,
      },
    ]);
    expect(
      (await playerSnapshot(players[0]!)).news.find(({ id }) => id === event.id)
        ?.placements,
    ).toEqual(news?.placements);
    expect(
      (await hostSnapshot()).games.find(({ id }) => id === game.id)?.placements,
    ).toEqual(news?.placements);
  });

  it("allows only applicable ranks for smaller rosters and keeps tenth distinct from last place", async () => {
    const small = await setup(3);
    const smallGame = await small.announceGame("Lilla spelet");
    await small.startGame(smallGame.id, "small-start");
    const third = await small.hostPost(`/games/${smallGame.id}/preview`, {
      outcomes: [
        { companyId: small.players[2]!.player.company.id, outcome: "third" },
      ],
      difficulty: "normal",
    });
    expect(third.statusCode).toBe(200);
    expect(third.json<Preview>().changes[0]).toMatchObject({
      outcome: "third",
      baseImpactBps: 800,
      impactBps: 400,
      quote: 10_400,
    });
    for (const outcome of ["fourth", "tenth"]) {
      const rejected = await small.hostPost(`/games/${smallGame.id}/preview`, {
        outcomes: [{ companyId: small.players[0]!.player.company.id, outcome }],
      });
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json()).toMatchObject({ error: "invalid_outcomes" });
    }

    const large = await setup(12, {
      rules: {
        ...DEFAULT_MARKET_RULES,
        lastPlacePenalty: true,
        impacts: { ...DEFAULT_MARKET_RULES.impacts, tenth: 250 },
      },
    });
    const largeGame = await large.announceGame("Stora spelet");
    await large.startGame(largeGame.id, "large-start");
    const tenthAndLast = await large.hostPost(
      `/games/${largeGame.id}/preview`,
      {
        outcomes: [
          { companyId: large.players[9]!.player.company.id, outcome: "tenth" },
          { companyId: large.players[11]!.player.company.id, outcome: "last" },
        ],
        difficulty: "normal",
      },
    );
    expect(tenthAndLast.statusCode).toBe(200);
    expect(tenthAndLast.json<Preview>().changes).toEqual([
      {
        companyId: large.players[9]!.player.company.id,
        beforeQuote: 10_000,
        quote: 10_125,
        outcome: "tenth",
        baseImpactBps: 250,
        impactBps: 125,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: large.players[11]!.player.company.id,
        beforeQuote: 10_000,
        quote: 9_500,
        outcome: "last",
        baseImpactBps: -1_000,
        impactBps: -500,
        lastPlace: false,
        lastPlaceChoice: null,
      },
    ]);
  });

  it("rejects duplicate assignments and handles last-place overlap with an explicit impact choice", async () => {
    const { players, hostPost, announceGame, startGame, publicSnapshot } =
      await setup(5, {
        rules: { ...DEFAULT_MARKET_RULES, lastPlacePenalty: true },
      });
    const game = await announceGame("Blandade resultat");
    await startGame(game.id, "mixed-start");

    const duplicateCompany = await hostPost(`/games/${game.id}/preview`, {
      outcomes: [
        { companyId: players[0]!.player.company.id, outcome: "third" },
        { companyId: players[0]!.player.company.id, outcome: "fourth" },
      ],
    });
    expect(duplicateCompany.statusCode).toBe(400);
    expect(duplicateCompany.json()).toMatchObject({
      error: "invalid_outcomes",
    });

    const missingChoice = await hostPost(`/games/${game.id}/preview`, {
      outcomes: [
        {
          companyId: players[0]!.player.company.id,
          outcome: "third",
          lastPlace: true,
        },
      ],
    });
    expect(missingChoice.statusCode).toBe(400);
    expect(missingChoice.json()).toMatchObject({
      error: "last_place_choice_required",
    });
    const missingChoiceSettle = await hostPost(`/games/${game.id}/settle`, {
      outcomes: [
        {
          companyId: players[0]!.player.company.id,
          outcome: "third",
          lastPlace: true,
        },
      ],
      expectedRevision: (await publicSnapshot()).party.revision,
      idempotencyKey: "missing-choice-settle",
    });
    expect(missingChoiceSettle.statusCode).toBe(400);

    const rankChoice = await hostPost(`/games/${game.id}/preview`, {
      outcomes: [
        {
          companyId: players[0]!.player.company.id,
          outcome: "third",
          lastPlace: true,
          lastPlaceChoice: "rank",
        },
      ],
      difficulty: "normal",
    });
    expect(rankChoice.statusCode).toBe(200);
    expect(rankChoice.json<Preview>().changes[0]).toMatchObject({
      outcome: "third",
      baseImpactBps: 800,
      impactBps: 400,
      quote: 10_400,
      lastPlace: true,
      lastPlaceChoice: "rank",
    });

    const penaltyPreview = await hostPost(`/games/${game.id}/preview`, {
      outcomes: [
        {
          companyId: players[0]!.player.company.id,
          outcome: "third",
          lastPlace: true,
          lastPlaceChoice: "penalty",
        },
      ],
      difficulty: "normal",
    });
    expect(penaltyPreview.statusCode).toBe(200);
    expect(penaltyPreview.json<Preview>().changes[0]).toMatchObject({
      outcome: "third",
      baseImpactBps: -1_000,
      impactBps: -500,
      quote: 9_500,
      lastPlace: true,
      lastPlaceChoice: "penalty",
    });

    const outcomes = [
      {
        companyId: players[0]!.player.company.id,
        outcome: "third",
        lastPlace: true,
        lastPlaceChoice: "penalty",
      },
      { companyId: players[1]!.player.company.id, outcome: "last" },
      { companyId: players[2]!.player.company.id, outcome: "third" },
      { companyId: players[3]!.player.company.id, outcome: "third" },
      { companyId: players[4]!.player.company.id, outcome: "duel" },
    ];
    const previewResponse = await hostPost(`/games/${game.id}/preview`, {
      outcomes,
      difficulty: "normal",
    });
    expect(previewResponse.statusCode).toBe(200);
    const preview = previewResponse.json<Preview>();
    expect(
      preview.changes.map(
        ({
          companyId,
          outcome,
          baseImpactBps,
          impactBps,
          lastPlace,
          lastPlaceChoice,
        }) => ({
          companyId,
          outcome,
          baseImpactBps,
          impactBps,
          lastPlace,
          lastPlaceChoice,
        }),
      ),
    ).toEqual([
      {
        companyId: players[0]!.player.company.id,
        outcome: "third",
        baseImpactBps: -1_000,
        impactBps: -500,
        lastPlace: true,
        lastPlaceChoice: "penalty",
      },
      {
        companyId: players[1]!.player.company.id,
        outcome: "last",
        baseImpactBps: -1_000,
        impactBps: -500,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: players[2]!.player.company.id,
        outcome: "third",
        baseImpactBps: 800,
        impactBps: 400,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: players[3]!.player.company.id,
        outcome: "third",
        baseImpactBps: 800,
        impactBps: 400,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: players[4]!.player.company.id,
        outcome: "duel",
        baseImpactBps: 500,
        impactBps: 250,
        lastPlace: false,
        lastPlaceChoice: null,
      },
    ]);

    const settle = {
      outcomes,
      difficulty: "normal",
      expectedRevision: preview.revision,
      idempotencyKey: "mixed-settle",
    };
    const settled = await hostPost(`/games/${game.id}/settle`, settle);
    expect(settled.statusCode).toBe(200);
    const event = settled.json<Settlement>();
    const retry = await hostPost(`/games/${game.id}/settle`, settle);
    expect(retry.statusCode).toBe(200);
    expect(retry.json<Settlement>()).toEqual(event);

    const conflict = await hostPost(`/games/${game.id}/settle`, {
      ...settle,
      outcomes: outcomes.map((outcome) =>
        outcome.companyId === players[0]!.player.company.id
          ? { ...outcome, lastPlaceChoice: "rank" }
          : outcome,
      ),
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ error: "request_conflict" });

    const placements = (await publicSnapshot()).news.find(
      ({ id }) => id === event.id,
    )?.placements;
    expect(placements).toEqual([
      {
        companyId: players[0]!.player.company.id,
        outcome: "third",
        impactBps: -500,
        lastPlace: true,
        lastPlaceChoice: "penalty",
      },
      {
        companyId: players[1]!.player.company.id,
        outcome: "last",
        impactBps: -500,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: players[2]!.player.company.id,
        outcome: "third",
        impactBps: 400,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: players[3]!.player.company.id,
        outcome: "third",
        impactBps: 400,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: players[4]!.player.company.id,
        outcome: "duel",
        impactBps: 250,
        lastPlace: false,
        lastPlaceChoice: null,
      },
    ]);
  });

  it("scales every configured rank with exact rounding while custom impacts stay unscaled", async () => {
    const { players, hostPost, announceGame, startGame } = await setup(10, {
      rules: {
        ...DEFAULT_MARKET_RULES,
        impacts: {
          ...DEFAULT_MARKET_RULES.impacts,
          third: 1_234,
          tenth: -777,
        },
      },
    });
    const game = await announceGame("Skalning");
    await startGame(game.id, "scale-start");
    const outcomes = [
      { companyId: players[2]!.player.company.id, outcome: "third" },
      { companyId: players[9]!.player.company.id, outcome: "tenth" },
      {
        companyId: players[0]!.player.company.id,
        outcome: "custom",
        impactBps: -333,
      },
    ];

    const expectations = {
      hard: [1_234, -777, -333],
      normal: [617, -389, -333],
      easy: [309, -194, -333],
    } as const;
    for (const [difficulty, impacts] of Object.entries(expectations)) {
      const response = await hostPost(`/games/${game.id}/preview`, {
        outcomes,
        difficulty,
      });
      expect(response.statusCode).toBe(200);
      const changes = response.json<Preview>().changes;
      expect(changes.map(({ impactBps }) => impactBps)).toEqual(impacts);
      expect(changes.map(({ baseImpactBps }) => baseImpactBps)).toEqual([
        1_234, -777, -333,
      ]);
    }
    const omission = await hostPost(`/games/${game.id}/preview`, { outcomes });
    expect(omission.statusCode).toBe(200);
    expect(
      omission.json<Preview>().changes.map(({ impactBps }) => impactBps),
    ).toEqual([1_234, -777, -333]);

    const preview = (
      await hostPost(`/games/${game.id}/preview`, {
        outcomes,
        difficulty: "normal",
      })
    ).json<Preview>();
    const settled = await hostPost(`/games/${game.id}/settle`, {
      outcomes,
      difficulty: "normal",
      expectedRevision: preview.revision,
      idempotencyKey: "scale-settle",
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

  it("keeps legacy parties on neutral rank defaults without changing locked rules", async () => {
    const fresh = await setup(1);
    expect(
      (await fresh.publicSnapshot()).party.marketRules.impacts,
    ).toMatchObject({ third: 800, tenth: 0, last: -1_000 });

    const legacyImpacts = {
      first: 2_500,
      second: 1_000,
      last: -2_000,
      personal_record: 1_000,
      duel: 500,
      mission_approved: 1_500,
      mission_exposed: -500,
    };
    const legacyRules = {
      ...DEFAULT_MARKET_RULES,
      lastPlacePenalty: true,
      impacts: legacyImpacts,
    };
    const { host, players, hostPost, announceGame, startGame, publicSnapshot } =
      await setup(3, { legacyRulesJson: JSON.stringify(legacyRules) });
    const rulesBefore = (await publicSnapshot()).party.marketRules;
    expect(rulesBefore.impacts).toEqual({
      ...legacyImpacts,
      third: 0,
      fourth: 0,
      fifth: 0,
      sixth: 0,
      seventh: 0,
      eighth: 0,
      ninth: 0,
      tenth: 0,
    });
    expect(
      (
        await hostPost("/market/rules", {
          ...rulesBefore,
          impacts: { ...rulesBefore.impacts, third: 500 },
        })
      ).statusCode,
    ).toBe(409);
    expect((await publicSnapshot()).party.marketRules.impacts).toEqual(
      rulesBefore.impacts,
    );

    const game = await announceGame("Äldre regler");
    await startGame(game.id, "legacy-start");
    const outcomes = [
      { companyId: players[0]!.player.company.id, outcome: "third" },
      {
        companyId: players[1]!.player.company.id,
        outcome: "custom",
        impactBps: 750,
      },
      { companyId: players[2]!.player.company.id, outcome: "last" },
    ];
    const previewResponse = await hostPost(`/games/${game.id}/preview`, {
      outcomes,
    });
    expect(previewResponse.statusCode).toBe(200);
    const preview = previewResponse.json<Preview>();
    expect(
      preview.changes.map(({ outcome, impactBps, quote }) => ({
        outcome,
        impactBps,
        quote,
      })),
    ).toEqual([
      { outcome: "third", impactBps: 0, quote: 10_000 },
      { outcome: "custom", impactBps: 750, quote: 10_750 },
      { outcome: "last", impactBps: -2_000, quote: 8_000 },
    ]);
    const settle = {
      outcomes,
      expectedRevision: preview.revision,
      idempotencyKey: "legacy-settle",
    };
    const settled = await hostPost(`/games/${game.id}/settle`, settle);
    expect(settled.statusCode).toBe(200);
    const event = settled.json<Settlement>();
    expect(
      db
        .prepare(
          "SELECT count(*) AS total FROM market_events WHERE party_id = ? AND game_id = ?",
        )
        .get(host.party.id, game.id)?.total,
    ).toBe(1);
    const retry = await hostPost(`/games/${game.id}/settle`, settle);
    expect(retry.statusCode).toBe(200);
    expect(retry.json<Settlement>()).toEqual(event);
    expect(
      db
        .prepare(
          "SELECT count(*) AS total FROM market_events WHERE party_id = ? AND game_id = ?",
        )
        .get(host.party.id, game.id)?.total,
    ).toBe(1);
    expect(
      db
        .prepare(
          "SELECT count(*) AS total FROM game_results WHERE party_id = ? AND game_id = ?",
        )
        .get(host.party.id, game.id)?.total,
    ).toBe(3);
  });
});

describe("ranked result schema migration", () => {
  it("preserves v12 game results and accepts new ranked rows only with valid placement metadata", () => {
    const directory = mkdtempSync(join(tmpdir(), "nyarsborsen-v13-migration-"));
    const file = join(directory, "party.sqlite");
    const time = "2026-12-31T18:00:00.000Z";
    try {
      {
        using legacy = new DatabaseSync(file);
        legacy.exec(
          "PRAGMA foreign_keys = ON; PRAGMA recursive_triggers = ON;",
        );
        for (const migration of migrations.filter(
          ({ version }) => version <= 12,
        )) {
          legacy.exec(migration.sql);
          legacy.exec(`PRAGMA user_version = ${migration.version}`);
        }
        legacy.exec(`
          INSERT INTO parties (id, join_code, name, created_at, state)
          VALUES ('legacy-party', 'LEGACY', 'Frostbörsen', '${time}', 'open');
          INSERT INTO participants (party_id, id, name, name_key, joined_at)
          VALUES ('legacy-party', 'player', 'Snöflingan', 'snöflingan', '${time}');
          INSERT INTO companies (
            party_id, id, owner_id, name, name_key, initial_quote, quote
          ) VALUES (
            'legacy-party', 'company', 'player', 'Flinga AB', 'flinga ab', 10000, 10000
          );
          INSERT INTO games (party_id, id, name, state, created_at, settled_at)
          VALUES (
            'legacy-party', 'legacy-game', 'Äldre aktivitet', 'settled', '${time}', '${time}'
          ), (
            'legacy-party', 'legacy-game-2', 'Ny aktivitet', 'settled', '${time}', '${time}'
          );
          INSERT INTO game_results (party_id, game_id, company_id, outcome)
          VALUES ('legacy-party', 'legacy-game', 'company', 'first');
        `);
      }

      using migrated = openDatabase(file);
      expect(migrated.prepare("PRAGMA user_version").get()?.user_version).toBe(
        migrations.length,
      );
      expect(
        migrated
          .prepare(
            `SELECT outcome, impact_bps AS impactBps, last_place AS lastPlace,
               last_place_choice AS lastPlaceChoice
             FROM game_results WHERE party_id = 'legacy-party'`,
          )
          .get(),
      ).toEqual({
        outcome: "first",
        impactBps: null,
        lastPlace: 0,
        lastPlaceChoice: null,
      });
      expect(() =>
        migrated
          .prepare(
            `INSERT INTO game_results (
               party_id, game_id, company_id, outcome, impact_bps,
               last_place, last_place_choice
             ) VALUES ('legacy-party', 'legacy-game-2', 'company', 'third', 800, 1, NULL)`,
          )
          .run(),
      ).toThrow(/CHECK/);
      expect(() =>
        migrated
          .prepare(
            `INSERT INTO game_results (party_id, game_id, company_id, outcome)
             VALUES ('legacy-party', 'legacy-game-2', 'company', 'eleventh')`,
          )
          .run(),
      ).toThrow(/CHECK/);
      migrated
        .prepare(
          `INSERT INTO game_results (
             party_id, game_id, company_id, outcome, impact_bps,
             last_place, last_place_choice
           ) VALUES ('legacy-party', 'legacy-game-2', 'company', 'third', 800, 0, NULL)`,
        )
        .run();
      expect(
        migrated
          .prepare(
            "SELECT outcome, impact_bps AS impactBps FROM game_results WHERE party_id = 'legacy-party' AND game_id = 'legacy-game-2'",
          )
          .get(),
      ).toEqual({ outcome: "third", impactBps: 800 });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
