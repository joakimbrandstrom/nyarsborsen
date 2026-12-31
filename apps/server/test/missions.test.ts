import { DEFAULT_MARKET_RULES } from "@nyarsborsen/shared";
import type {
  HostSnapshot,
  PlayerSnapshot,
  PublicSnapshot,
} from "@nyarsborsen/shared/live";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import type { PlayerMission } from "@nyarsborsen/shared/missions";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";
import { configureMarketRules } from "../src/market/rules.js";

const endpoint = "/api/parties";
const hostSecret = "fictional-test-host-credential";
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

type Host = LobbyHost & { token: string };
type Player = LobbyPlayer & { token: string };

describe("private missions", () => {
  let db: ReturnType<typeof openDatabase>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    app = createApp(undefined, db, { hostSecret });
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

  async function joinParty(host: Host, name: string) {
    const response = await app.inject({
      method: "POST",
      url: `${endpoint}/join`,
      payload: {
        joinCode: host.party.joinCode,
        name,
        companyName: `${name} AB`,
      },
    });
    expect(response.statusCode).toBe(201);
    return response.json<Player>();
  }

  async function setup() {
    const host = await createParty("Vinterbörsen");
    const partyId = host.party.id;
    const player = await joinParty(host, "Snöflingan");
    const bystander = await joinParty(host, "Norrskenet");
    const partyPath = `${endpoint}/${partyId}`;
    const playerPath = "/missions";
    const hostPath = "/host/missions";
    const post = (
      path: string,
      token: string,
      payload?: Record<string, unknown>,
    ) =>
      app.inject({
        method: "POST",
        url: partyPath + path,
        headers: auth(token),
        payload,
      });
    const read = (scope: "public" | "player" | "host", token?: string) =>
      app.inject({
        url: `${partyPath}/snapshot/${scope}`,
        headers: token ? auth(token) : undefined,
      });
    const assign = async () => {
      const response = await post(`${playerPath}/assign`, player.token);
      expect(response.statusCode).toBe(200);
      return response.json<PlayerMission>();
    };
    const action = (missionId: string, verb: "claim" | "decline" | "swap") =>
      post(`${playerPath}/${missionId}/${verb}`, player.token);
    const review = (missionId: string, decision: string) =>
      post(`${hostPath}/${missionId}/review`, host.token, { decision });
    const openMarket = async () => {
      const response = await post("/market/status", host.token, {
        state: "open",
        idempotencyKey: "open-mission-market",
      });
      expect(response.statusCode).toBe(200);
    };
    const currentQuote = () =>
      db
        .prepare("SELECT quote FROM companies WHERE party_id = ? AND id = ?")
        .get(partyId, player.player.company.id)?.quote;
    return {
      host,
      player,
      bystander,
      partyId,
      partyPath,
      playerPath,
      hostPath,
      post,
      read,
      assign,
      action,
      review,
      openMarket,
      currentQuote,
    };
  }

  it("applies configured approval exactly once and publishes generic news until explicit reveal", async () => {
    const {
      host,
      player,
      bystander,
      partyId,
      hostPath,
      post,
      read,
      assign,
      action,
      review,
      openMarket,
      currentQuote,
    } = await setup();
    configureMarketRules(db, partyId, {
      ...DEFAULT_MARKET_RULES,
      impacts: { ...DEFAULT_MARKET_RULES.impacts, mission_approved: 2000 },
    });
    await openMarket();

    const mission = await assign();
    expect((await assign()).id).toBe(mission.id);
    expect((await review(mission.id, "approved")).statusCode).toBe(409);
    expect(
      (await post(`${hostPath}/${mission.id}/reveal`, host.token)).statusCode,
    ).toBe(409);

    const claimed = await action(mission.id, "claim");
    expect(claimed.statusCode).toBe(200);
    expect(claimed.json()).toMatchObject({
      state: "claimed",
      claimedAt: expect.any(String),
    });
    expect((await action(mission.id, "claim")).json()).toEqual(claimed.json());
    expect(currentQuote()).toBe(10000);
    expect(
      (await read("public"))
        .json<PublicSnapshot>()
        .news.every(({ kind }) => kind !== "mission"),
    ).toBe(true);
    expect(
      (await read("host", host.token)).json<HostSnapshot>().missions[0],
    ).toMatchObject({
      id: mission.id,
      state: "claimed",
      companyId: player.player.company.id,
      content: mission.content,
    });

    const confirmations = await Promise.all([
      review(mission.id, "approved"),
      review(mission.id, "approved"),
    ]);
    expect(confirmations.every(({ statusCode }) => statusCode === 200)).toBe(
      true,
    );
    expect(confirmations[0]?.json()).toEqual(confirmations[1]?.json());
    expect(confirmations[0]?.json()).toMatchObject({
      state: "approved",
      reviewedAt: expect.any(String),
    });
    expect((await review(mission.id, "exposed")).statusCode).toBe(409);
    expect(currentQuote()).toBe(12000);
    const privateSnapshot = (
      await read("player", player.token)
    ).json<PlayerSnapshot>();
    expect(privateSnapshot.approvedMissionCount).toBe(1);
    expect(privateSnapshot.missions).toHaveLength(1);
    const publicResponse = await read("public");
    const publicSnapshot = publicResponse.json<PublicSnapshot>();
    expect(publicSnapshot.revealedMissions).toEqual([]);
    expect(
      publicSnapshot.news.filter(({ kind }) => kind === "mission"),
    ).toEqual([
      expect.objectContaining({
        reason: "Ett hemligt uppdrag påverkade kursen.",
        changes: [
          {
            companyId: player.player.company.id,
            beforeQuote: 10000,
            quote: 12000,
          },
        ],
      }),
    ]);
    for (const response of [
      publicResponse,
      await read("player", bystander.token),
    ]) {
      expect(response.body).not.toContain(mission.content);
      expect(response.body).not.toContain(mission.id);
    }

    const revealed = await post(`${hostPath}/${mission.id}/reveal`, host.token);
    expect(revealed.statusCode).toBe(200);
    expect(revealed.json<PlayerMission>().revealed).toBe(true);
    const afterReveal = (await read("public")).json<PublicSnapshot>();
    expect(afterReveal.revealedMissions).toEqual([
      { companyId: player.player.company.id, content: mission.content },
    ]);
    expect(afterReveal.news).toEqual(publicSnapshot.news);
    expect(JSON.stringify(afterReveal)).not.toContain(mission.id);
    expect(
      (await post(`${hostPath}/${mission.id}/reveal`, host.token)).json(),
    ).toEqual(revealed.json());
    expect((await read("public")).json<PublicSnapshot>().party.revision).toBe(
      afterReveal.party.revision,
    );
  });

  it("settles exposure once, counts approvals only and lets players swap, decline, or be rejected without a price effect", async () => {
    const {
      player,
      partyId,
      read,
      assign,
      action,
      review,
      openMarket,
      currentQuote,
    } = await setup();
    await openMarket();

    const first = await assign();
    expect((await action(first.id, "claim")).statusCode).toBe(200);
    const swap = await action(first.id, "swap");
    expect(swap.statusCode).toBe(200);
    expect(swap.json<PlayerMission>().state).toBe("swapped");
    expect((await action(first.id, "swap")).json()).toEqual(swap.json());
    const replacement = await assign();
    expect(replacement.content).not.toBe(first.content);
    expect(replacement.id).not.toBe(first.id);
    expect(
      (await action(replacement.id, "decline")).json<PlayerMission>().state,
    ).toBe("declined");
    expect((await review(replacement.id, "exposed")).statusCode).toBe(409);

    const rejected = await assign();
    expect((await action(rejected.id, "claim")).statusCode).toBe(200);
    expect(
      (await review(rejected.id, "rejected")).json<PlayerMission>().state,
    ).toBe("rejected");
    expect(currentQuote()).toBe(10000);
    expect(
      (await read("public"))
        .json<PublicSnapshot>()
        .news.every(({ kind }) => kind !== "mission"),
    ).toBe(true);

    const exposed = await assign();
    const exposure = await review(exposed.id, "exposed");
    expect(exposure.statusCode).toBe(200);
    expect(exposure.json<PlayerMission>().state).toBe("exposed");
    expect((await review(exposed.id, "exposed")).json()).toEqual(
      exposure.json(),
    );
    expect(currentQuote()).toBe(9500);
    expect(
      (await read("player", player.token)).json<PlayerSnapshot>()
        .approvedMissionCount,
    ).toBe(0);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM market_events WHERE party_id = ? AND kind = 'mission'",
        )
        .get(partyId)?.count,
    ).toBe(1);
  });

  it("caps private missions at five by default and enforces a host-configured limit", async () => {
    const { player, bystander, partyId, post, openMarket } = await setup();
    await openMarket();
    for (let index = 0; index < 5; index += 1) {
      const assigned = await post("/missions/assign", player.token);
      expect(assigned.statusCode).toBe(200);
      const mission = assigned.json<PlayerMission>();
      expect(
        (await post(`/missions/${mission.id}/decline`, player.token))
          .statusCode,
      ).toBe(200);
    }
    const capped = await post("/missions/assign", player.token);
    expect(capped.statusCode).toBe(409);
    expect(capped.json()).toEqual({
      error: "mission_limit_reached",
      message: "Du har redan fått max antal hemliga uppdrag.",
    });
    expect((await post("/missions/assign", bystander.token)).statusCode).toBe(
      200,
    );
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM missions WHERE party_id = ? AND participant_id = ?",
        )
        .get(partyId, player.player.id)?.count,
    ).toBe(5);

    const otherHost = await createParty("Gränsbörsen");
    const otherPlayer = await joinParty(otherHost, "Fyrverkeriet");
    const otherPath = `${endpoint}/${otherHost.party.id}`;
    const otherPost = (
      path: string,
      token: string,
      payload?: Record<string, unknown>,
    ) =>
      app.inject({
        method: "POST",
        url: otherPath + path,
        headers: auth(token),
        payload,
      });
    const rulesUpdate = await otherPost("/market/rules", otherHost.token, {
      ...DEFAULT_MARKET_RULES,
      maxMissionsPerPlayer: 2,
    });
    expect(rulesUpdate.statusCode).toBe(200);
    expect(
      rulesUpdate.json<{ maxMissionsPerPlayer: number }>().maxMissionsPerPlayer,
    ).toBe(2);
    expect(
      (
        await otherPost("/market/status", otherHost.token, {
          state: "open",
          idempotencyKey: "open-limited-mission-market",
        })
      ).statusCode,
    ).toBe(200);
    const first = await otherPost("/missions/assign", otherPlayer.token);
    expect(first.statusCode).toBe(200);
    const firstMission = first.json<PlayerMission>();
    const swapped = await otherPost(
      `/missions/${firstMission.id}/swap`,
      otherPlayer.token,
    );
    expect(swapped.statusCode).toBe(200);
    const replacement = await otherPost("/missions/assign", otherPlayer.token);
    expect(replacement.statusCode).toBe(200);
    const replacementMission = replacement.json<PlayerMission>();
    const cappedSwap = await otherPost(
      `/missions/${replacementMission.id}/swap`,
      otherPlayer.token,
    );
    expect(cappedSwap.statusCode).toBe(409);
    expect(cappedSwap.json()).toMatchObject({
      error: "mission_limit_reached",
    });
    expect(
      (
        await otherPost(
          `/missions/${replacementMission.id}/decline`,
          otherPlayer.token,
        )
      ).statusCode,
    ).toBe(200);
    expect(
      (await otherPost("/missions/assign", otherPlayer.token)).statusCode,
    ).toBe(409);
    const snapshot = await app.inject({
      url: `${otherPath}/snapshot/player`,
      headers: auth(otherPlayer.token),
    });
    expect(
      snapshot.json<PlayerSnapshot>().party.marketRules.maxMissionsPerPlayer,
    ).toBe(2);
    expect(snapshot.json<PlayerSnapshot>().missions).toHaveLength(2);
    expect(
      (
        await app.inject({
          url: `${otherPath}/snapshot/public`,
        })
      ).json<PublicSnapshot>().party.marketRules.maxMissionsPerPlayer,
    ).toBe(2);
  });

  it("rejects foreign players, other parties and unauthorized host controls", async () => {
    const {
      host,
      player,
      bystander,
      partyPath,
      playerPath,
      hostPath,
      post,
      assign,
    } = await setup();
    const otherHost = await createParty("Nattbörsen");
    const outsider = await joinParty(otherHost, "Stormen");
    const mission = await assign();
    const playerAction = `${playerPath}/${mission.id}/claim`;
    const review = `${hostPath}/${mission.id}/review`;

    expect((await post(playerAction, bystander.token)).statusCode).toBe(404);
    expect((await post(playerAction, outsider.token)).statusCode).toBe(401);
    expect((await post(playerAction, host.token)).statusCode).toBe(403);
    expect(
      (await post(review, player.token, { decision: "approved" })).statusCode,
    ).toBe(403);
    expect(
      (await post(review, otherHost.token, { decision: "approved" }))
        .statusCode,
    ).toBe(401);
    expect(
      (await post(review, host.token, { decision: "declined" })).statusCode,
    ).toBe(400);
    const publicRequest = await app.inject(`${partyPath}${hostPath}`);
    expect(publicRequest.statusCode).toBe(401);
    expect(publicRequest.body).not.toContain(mission.content);
    for (const token of [bystander.token, outsider.token]) {
      const response = await app.inject({
        url: `${partyPath}${playerPath}`,
        headers: auth(token),
      });
      expect(response.body).not.toContain(mission.content);
      expect(response.body).not.toContain(mission.id);
    }
  });

  it("rolls back the quote and event if storing the decision fails, and blocks an unsettled mission after close", async () => {
    const { partyId, currentQuote, assign, action, review, openMarket } =
      await setup();
    const mission = await assign();
    await openMarket();
    expect((await action(mission.id, "claim")).statusCode).toBe(200);
    db.exec(`
      CREATE TRIGGER fail_mission_review BEFORE UPDATE OF reviewed_at ON missions
      BEGIN SELECT RAISE(ABORT, 'forced mission review failure'); END
    `);
    expect((await review(mission.id, "approved")).statusCode).toBe(500);
    expect(currentQuote()).toBe(10000);
    expect(
      db
        .prepare("SELECT state FROM missions WHERE party_id = ? AND id = ?")
        .get(partyId, mission.id)?.state,
    ).toBe("claimed");
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM market_events WHERE party_id = ? AND kind = 'mission'",
        )
        .get(partyId)?.count,
    ).toBe(0);
    db.exec("DROP TRIGGER fail_mission_review");
    expect((await review(mission.id, "approved")).statusCode).toBe(200);

    const unsettled = await assign();
    db.prepare(
      "UPDATE parties SET state = 'closed', closed_at = ? WHERE id = ?",
    ).run(new Date().toISOString(), partyId);
    expect((await review(unsettled.id, "exposed")).statusCode).toBe(409);
    expect(currentQuote()).toBe(10100);
  });
});
