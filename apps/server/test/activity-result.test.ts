import type {
  HostSnapshot,
  PlayerSnapshot,
  PublicSnapshot,
} from "@nyarsborsen/shared/live";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";

const endpoint = "/api/parties";
const hostSecret = "fictional-activity-result-secret";
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

type Game = { id: string; name: string };

describe("committed active activity result projection", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    app = createApp(undefined, openDatabase(":memory:"), { hostSecret });
  });

  afterEach(async () => {
    await app.close();
  });

  it("projects only committed results with shared winners and actual price changes, then clears them", async () => {
    const created = await app.inject({
      method: "POST",
      url: endpoint,
      payload: { name: "Resultatbörsen", hostSecret },
    });
    expect(created.statusCode).toBe(201);
    const host = created.json<LobbyHost & { token: string }>();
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
    const players: (LobbyPlayer & { token: string })[] = [];
    for (const [name, companyName] of [
      ["Snöflingan", "Flinga AB"],
      ["Norrskenet", "Polaris AB"],
      ["Gnistan", "Gnista AB"],
    ] as const) {
      const joined = await app.inject({
        method: "POST",
        url: `${endpoint}/join`,
        payload: { joinCode: host.party.joinCode, name, companyName },
      });
      expect(joined.statusCode).toBe(201);
      players.push(joined.json<LobbyPlayer & { token: string }>());
    }
    expect(
      (
        await hostPost("/market/status", {
          state: "open",
          idempotencyKey: "open-result-party",
        })
      ).statusCode,
    ).toBe(200);

    const game = (
      await hostPost("/games", {
        name: "Delade segern",
        idempotencyKey: "create-result-game",
      })
    ).json<Game>();
    expect(
      (
        await hostPost(`/games/${game.id}/start`, {
          idempotencyKey: "start-result-game",
        })
      ).statusCode,
    ).toBe(200);
    expect((await publicSnapshot()).activeActivityResult).toBeNull();

    const outcomes = [
      { companyId: players[0]!.player.company.id, outcome: "first" as const },
      { companyId: players[1]!.player.company.id, outcome: "first" as const },
      { companyId: players[2]!.player.company.id, outcome: "second" as const },
    ];
    const preview = await hostPost(`/games/${game.id}/preview`, { outcomes });
    expect(preview.statusCode).toBe(200);
    expect((await publicSnapshot()).activeActivityResult).toBeNull();

    const settleBody = {
      outcomes,
      expectedRevision: preview.json<{ revision: number }>().revision,
      idempotencyKey: "settle-result-game",
    };
    const settled = await hostPost(`/games/${game.id}/settle`, settleBody);
    expect(settled.statusCode).toBe(200);
    const snapshot = await publicSnapshot();
    expect(snapshot.activeActivityResult).toMatchObject({
      activityId: game.id,
      name: "Delade segern",
      eventId: settled.json<{ id: string }>().id,
      revision: settled.json<{ revision: number }>().revision,
      reason: "Resultat för Delade segern",
      winnerCompanyIds: [
        players[0]!.player.company.id,
        players[1]!.player.company.id,
      ],
    });
    expect(snapshot.activeActivityResult?.placements).toEqual([
      {
        companyId: players[0]!.player.company.id,
        outcome: "first",
        impactBps: 2_000,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: players[1]!.player.company.id,
        outcome: "first",
        impactBps: 2_000,
        lastPlace: false,
        lastPlaceChoice: null,
      },
      {
        companyId: players[2]!.player.company.id,
        outcome: "second",
        impactBps: 1_000,
        lastPlace: false,
        lastPlaceChoice: null,
      },
    ]);
    expect(snapshot.activeActivityResult?.changes).toEqual([
      {
        companyId: players[0]!.player.company.id,
        beforeQuote: 10_000,
        quote: 12_000,
      },
      {
        companyId: players[1]!.player.company.id,
        beforeQuote: 10_000,
        quote: 12_000,
      },
      {
        companyId: players[2]!.player.company.id,
        beforeQuote: 10_000,
        quote: 11_000,
      },
    ]);

    const retry = await hostPost(`/games/${game.id}/settle`, settleBody);
    expect(retry.statusCode).toBe(200);
    expect(await publicSnapshot()).toMatchObject({
      activeActivityResult: snapshot.activeActivityResult,
    });
    const playerResponse = await app.inject({
      url: `${partyPath}/snapshot/player`,
      headers: auth(players[0]!.token),
    });
    expect(playerResponse.statusCode).toBe(200);
    expect(playerResponse.json<PlayerSnapshot>().activeActivityResult).toEqual(
      snapshot.activeActivityResult,
    );
    const hostResponse = await app.inject({
      url: `${partyPath}/snapshot/host`,
      headers: auth(host.token),
    });
    expect(hostResponse.statusCode).toBe(200);
    expect(hostResponse.json<HostSnapshot>().activeActivityResult).toEqual(
      snapshot.activeActivityResult,
    );

    expect(
      (
        await hostPost(`/games/${game.id}/close`, {
          idempotencyKey: "close-result-game",
        })
      ).statusCode,
    ).toBe(200);
    const afterClose = await publicSnapshot();
    expect(afterClose.activeActivity).toBeNull();
    expect(afterClose.activeActivityResult).toBeNull();

    const cancelledGame = (
      await hostPost("/games", {
        name: "Inställd kamp",
        idempotencyKey: "create-cancelled-game",
      })
    ).json<Game>();
    await hostPost(`/games/${cancelledGame.id}/start`, {
      idempotencyKey: "start-cancelled-game",
    });
    expect(
      (
        await hostPost(`/games/${cancelledGame.id}/cancel`, {
          idempotencyKey: "cancel-game",
        })
      ).statusCode,
    ).toBe(200);
    const afterCancel = await publicSnapshot();
    expect(afterCancel.activeActivity).toBeNull();
    expect(afterCancel.activeActivityResult).toBeNull();

    const finalGame = (
      await hostPost("/games", {
        name: "Sista kampen",
        idempotencyKey: "create-final-game",
      })
    ).json<Game>();
    await hostPost(`/games/${finalGame.id}/start`, {
      idempotencyKey: "start-final-game",
    });
    const finalOutcomes = [
      { companyId: players[0]!.player.company.id, outcome: "first" as const },
    ];
    const finalPreview = await hostPost(`/games/${finalGame.id}/preview`, {
      outcomes: finalOutcomes,
    });
    await hostPost(`/games/${finalGame.id}/settle`, {
      outcomes: finalOutcomes,
      expectedRevision: finalPreview.json<{ revision: number }>().revision,
      idempotencyKey: "settle-final-game",
    });
    const beforeClosing = await publicSnapshot();
    expect(beforeClosing.activeActivityResult?.activityId).toBe(finalGame.id);
    expect(
      (
        await hostPost("/market/close", {
          expectedRevision: beforeClosing.party.revision,
          idempotencyKey: "close-final-market",
        })
      ).statusCode,
    ).toBe(200);
    const closed = await publicSnapshot();
    expect(closed.party.state).toBe("closed");
    expect(closed.finalResults).not.toBeNull();
    expect(closed.activeActivity).toBeNull();
    expect(closed.activeActivityResult).toBeNull();
    expect(
      (
        await hostPost(`/games/${finalGame.id}/close`, {
          idempotencyKey: "close-final-activity",
        })
      ).statusCode,
    ).toBe(200);
    const afterFinalClose = await publicSnapshot();
    expect(afterFinalClose.party.state).toBe("closed");
    expect(afterFinalClose.activeActivityResult).toBeNull();
  });
});
