import { DEFAULT_MARKET_RULES, type MarketRules } from "@nyarsborsen/shared";
import type {
  HostOptionalEvent,
  OptionalEventPreview,
  OptionalEventSettlement,
} from "@nyarsborsen/shared/optional-events";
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
const hostSecret = "fictional-optional-events-host-secret";
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

type Host = LobbyHost & { token: string };
type Player = LobbyPlayer & { token: string };

const enabledRules: MarketRules = {
  ...DEFAULT_MARKET_RULES,
  optionalEvents: {
    insider: true,
    press_conference: true,
    duel: true,
    alliance: true,
  },
};

describe("optional market events", () => {
  let db: ReturnType<typeof openDatabase>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    app = createApp(undefined, db, { hostSecret });
  });

  afterEach(async () => {
    await app.close();
  });

  async function createParty() {
    const response = await app.inject({
      method: "POST",
      url: endpoint,
      payload: { name: "Vinterbörsen", hostSecret },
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

  async function setup(rules?: MarketRules) {
    const host = await createParty();
    const first = await joinParty(host, "Snöflingan", "Flinga AB");
    const second = await joinParty(host, "Norrskenet", "Midnatt AB");
    const third = await joinParty(host, "Gnistan", "Iskristall AB");
    const partyPath = `${endpoint}/${host.party.id}`;
    const post = (
      path: string,
      token: string,
      payload?: Record<string, unknown>,
    ) =>
      app.inject({
        method: "POST",
        url: `${partyPath}${path}`,
        headers: auth(token),
        payload,
      });
    const hostPost = (path: string, payload: Record<string, unknown>) =>
      post(path, host.token, payload);
    const snapshot = (scope: "public" | "player" | "host", token?: string) =>
      app.inject({
        url: `${partyPath}/snapshot/${scope}`,
        headers: token ? auth(token) : undefined,
      });
    const publicSnapshot = async () => {
      const response = await snapshot("public");
      expect(response.statusCode).toBe(200);
      return response.json<PublicSnapshot>();
    };
    const playerSnapshot = async (player: Player) => {
      const response = await snapshot("player", player.token);
      expect(response.statusCode).toBe(200);
      return response.json<PlayerSnapshot>();
    };
    const hostSnapshot = async () => {
      const response = await snapshot("host", host.token);
      expect(response.statusCode).toBe(200);
      return response.json<HostSnapshot>();
    };
    if (rules) {
      expect((await hostPost("/market/rules", rules)).statusCode).toBe(200);
    }
    const opened = await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "optional-open",
    });
    expect(opened.statusCode).toBe(200);
    const launch = (payload: Record<string, unknown>) =>
      hostPost("/optional-events/launch", payload);
    return {
      host,
      first,
      second,
      third,
      partyPath,
      post,
      hostPost,
      launch,
      publicSnapshot,
      playerSnapshot,
      hostSnapshot,
    };
  }

  it("keeps optional events disabled by default and accepts legacy rule JSON", async () => {
    const host = await createParty();
    const player = await joinParty(host, "Snöflingan", "Flinga AB");
    const partyPath = `${endpoint}/${host.party.id}`;
    const hostPost = (path: string, payload: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: `${partyPath}${path}`,
        headers: auth(host.token),
        payload,
      });
    const {
      initialQuote,
      initialCash,
      floor,
      minImpactBps,
      maxImpactBps,
      lastPlacePenalty,
      impacts,
    } = DEFAULT_MARKET_RULES;
    const legacyRules = {
      initialQuote,
      initialCash,
      floor,
      minImpactBps,
      maxImpactBps,
      lastPlacePenalty,
      impacts,
    };
    const saved = await hostPost("/market/rules", legacyRules);
    expect(saved.statusCode).toBe(200);
    expect(saved.json<MarketRules>().optionalEvents).toEqual({
      insider: false,
      press_conference: false,
      duel: false,
      alliance: false,
      general_meeting: false,
    });
    expect(
      (
        await hostPost("/market/status", {
          state: "open",
          idempotencyKey: "legacy-open",
        })
      ).statusCode,
    ).toBe(200);

    const launch = await hostPost("/optional-events/launch", {
      type: "insider",
      participantId: player.player.id,
      category: "knowledge",
      idempotencyKey: "disabled-insider",
    });
    expect(launch.statusCode).toBe(409);
    expect(launch.json()).toMatchObject({ error: "optional_event_disabled" });
    const playerAttempt = await app.inject({
      method: "POST",
      url: `${partyPath}/optional-events/launch`,
      headers: auth(player.token),
      payload: {
        type: "press_conference",
        companyId: "x",
        idempotencyKey: "no",
      },
    });
    expect(playerAttempt.statusCode).toBe(403);

    const publicData = await app
      .inject(`${partyPath}/snapshot/public`)
      .then((response) => response.json<PublicSnapshot>());
    expect(publicData.party.marketRules.optionalEvents).toEqual({
      insider: false,
      press_conference: false,
      duel: false,
      alliance: false,
      general_meeting: false,
    });
    expect(publicData.optionalEvents).toEqual([]);
  });

  it("gives an insider tip privately and never publishes the category or target", async () => {
    const {
      first,
      second,
      launch,
      hostPost,
      publicSnapshot,
      playerSnapshot,
      hostSnapshot,
    } = await setup(enabledRules);
    const request = {
      type: "insider",
      participantId: first.player.id,
      category: "knowledge",
      idempotencyKey: "insider-one",
    };
    const response = await launch(request);
    expect(response.statusCode).toBe(200);
    const event = response.json<HostOptionalEvent>();
    expect(event).toMatchObject({
      type: "insider",
      state: "active",
      title: "Insiderinformation",
      participantId: first.player.id,
      participantName: "Snöflingan",
      category: "knowledge",
      companyId: first.player.company.id,
    });
    const retry = await launch(request);
    expect(retry.statusCode).toBe(200);
    expect(retry.json<HostOptionalEvent>().id).toBe(event.id);

    const publicData = await publicSnapshot();
    const publicEvent = publicData.optionalEvents.find(
      ({ id }) => id === event.id,
    );
    expect(publicEvent).toMatchObject({
      type: "insider",
      state: "active",
      companyIds: [],
      title: "Insiderinformation",
    });
    expect(JSON.stringify(publicEvent)).not.toContain("knowledge");
    expect(JSON.stringify(publicEvent)).not.toContain(first.player.id);
    expect(JSON.stringify(publicEvent)).not.toContain(first.player.company.id);
    expect(JSON.stringify(publicData.news)).not.toContain("knowledge");
    expect(JSON.stringify(publicData.news)).not.toContain(first.player.id);
    expect(
      publicData.news.find(({ kind }) => kind === "optional"),
    ).toMatchObject({
      kind: "optional",
      reason: "Insiderinformation har lämnats ut.",
      optionalEventId: event.id,
      changes: [],
    });

    const targeted = await playerSnapshot(first);
    expect(targeted.insiderTips).toEqual([
      expect.objectContaining({
        eventId: event.id,
        category: "knowledge",
        categoryLabel: "Kunskap och frågesport",
        state: "active",
      }),
    ]);
    expect((await playerSnapshot(second)).insiderTips).toEqual([]);
    expect(
      (await playerSnapshot(first)).party.companies.find(
        ({ id }) => id === first.player.company.id,
      )?.quote,
    ).toBe(10_000);
    expect(
      (await hostSnapshot()).optionalEvents.find(({ id }) => id === event.id),
    ).toMatchObject({ category: "knowledge", participantId: first.player.id });

    const beforeSettle = await publicSnapshot();
    const settle = await hostPost(`/optional-events/${event.id}/settle`, {
      expectedRevision: beforeSettle.party.revision,
      idempotencyKey: "insider-settle",
    });
    expect(settle.statusCode).toBe(200);
    const receipt = settle.json<OptionalEventSettlement>();
    expect(receipt).toMatchObject({
      kind: "optional",
      changes: [],
      event: { id: event.id, state: "settled" },
    });
    const retrySettle = await hostPost(`/optional-events/${event.id}/settle`, {
      expectedRevision: beforeSettle.party.revision,
      idempotencyKey: "insider-settle",
    });
    expect(retrySettle.statusCode).toBe(200);
    expect(retrySettle.json<OptionalEventSettlement>()).toEqual(receipt);
    const conflict = await hostPost(`/optional-events/${event.id}/settle`, {
      expectedRevision: beforeSettle.party.revision,
      idempotencyKey: "different-insider-key",
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({
      error: "optional_event_already_settled",
    });
    expect(
      (await hostSnapshot()).optionalEvents.find(({ id }) => id === event.id)
        ?.state,
    ).toBe("settled");
    expect(
      (await publicSnapshot()).party.companies.map(({ quote }) => quote),
    ).toEqual([10_000, 10_000, 10_000]);
  });

  it("runs a fixed 30-second press conference timer and supports cancel and skip without adjustments", async () => {
    const { first, launch, hostPost, publicSnapshot, hostSnapshot } =
      await setup(enabledRules);
    const response = await launch({
      type: "press_conference",
      companyId: first.player.company.id,
      idempotencyKey: "press-one",
    });
    expect(response.statusCode).toBe(200);
    const event = response.json<HostOptionalEvent>();
    expect(event.type).toBe("press_conference");
    expect(event.state).toBe("active");
    expect(event.endsAt).not.toBeNull();
    expect(Date.parse(event.endsAt ?? "") - Date.parse(event.startedAt)).toBe(
      30_000,
    );
    const publicData = await publicSnapshot();
    expect(
      publicData.optionalEvents.find(({ id }) => id === event.id),
    ).toMatchObject({
      type: "press_conference",
      companyIds: [first.player.company.id],
      endsAt: event.endsAt,
    });

    const rejectedDuration = await launch({
      type: "press_conference",
      companyId: first.player.company.id,
      durationSeconds: 20,
      idempotencyKey: "press-bad-duration",
    });
    expect(rejectedDuration.statusCode).toBe(400);

    const before = await publicSnapshot();
    const settle = await hostPost(`/optional-events/${event.id}/settle`, {
      expectedRevision: before.party.revision,
      idempotencyKey: "press-settle",
    });
    expect(settle.statusCode).toBe(200);
    expect(settle.json<OptionalEventSettlement>().changes).toEqual([]);
    expect(
      (await publicSnapshot()).news.filter(
        ({ optionalEventId }) => optionalEventId === event.id,
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "optional", changes: [] }),
      ]),
    );

    const toSkip = (
      await launch({
        type: "press_conference",
        companyId: first.player.company.id,
        idempotencyKey: "press-skip",
      })
    ).json<HostOptionalEvent>();
    const skipPayload = {
      expectedRevision: (await publicSnapshot()).party.revision,
      idempotencyKey: "press-skip-action",
    };
    const skip = await hostPost(
      `/optional-events/${toSkip.id}/skip`,
      skipPayload,
    );
    expect(skip.statusCode).toBe(200);
    expect(skip.json<HostOptionalEvent>().state).toBe("skipped");
    const retrySkip = await hostPost(
      `/optional-events/${toSkip.id}/skip`,
      skipPayload,
    );
    expect(retrySkip.statusCode).toBe(200);
    expect(retrySkip.json<HostOptionalEvent>().state).toBe("skipped");

    const toCancel = (
      await launch({
        type: "press_conference",
        companyId: first.player.company.id,
        idempotencyKey: "press-cancel",
      })
    ).json<HostOptionalEvent>();
    const cancel = await hostPost(`/optional-events/${toCancel.id}/cancel`, {
      expectedRevision: (await publicSnapshot()).party.revision,
      idempotencyKey: "press-cancel-action",
    });
    expect(cancel.statusCode).toBe(200);
    expect(cancel.json<HostOptionalEvent>().state).toBe("cancelled");
    expect(
      (await hostSnapshot()).optionalEvents.map(({ id, state }) => ({
        id,
        state,
      })),
    ).toEqual(
      expect.arrayContaining([
        { id: event.id, state: "settled" },
        { id: toSkip.id, state: "skipped" },
        { id: toCancel.id, state: "cancelled" },
      ]),
    );
    expect(
      (await publicSnapshot()).party.companies.map(({ quote }) => quote),
    ).toEqual([10_000, 10_000, 10_000]);
  });

  it("previews and settles a duel only while halted, exactly once and only for its companies", async () => {
    const {
      first,
      second,
      third,
      launch,
      hostPost,
      publicSnapshot,
      post,
      hostSnapshot,
    } = await setup(enabledRules);
    const duel = (
      await launch({
        type: "duel",
        companyIds: [first.player.company.id, second.player.company.id],
        idempotencyKey: "duel-one",
      })
    ).json<HostOptionalEvent>();
    expect(duel.companyIds).toEqual([
      first.player.company.id,
      second.player.company.id,
    ]);
    expect(duel.state).toBe("active");

    const outcomes = [
      { companyId: first.player.company.id, outcome: "duel" },
      {
        companyId: second.player.company.id,
        outcome: "custom",
        impactBps: -1_000,
      },
    ];
    const openPreview = await hostPost(`/optional-events/${duel.id}/preview`, {
      outcomes,
    });
    expect(openPreview.statusCode).toBe(409);
    expect(openPreview.json()).toMatchObject({ error: "market_not_halted" });

    const halt = await hostPost("/market/status", {
      state: "halted",
      reason: "Duellen börjar",
      idempotencyKey: "duel-halt",
    });
    expect(halt.statusCode).toBe(200);
    expect(
      (await publicSnapshot()).news.find(({ kind }) => kind === "status"),
    ).toMatchObject({ reason: "Duellen börjar" });

    const beforePreview = await publicSnapshot();
    const previewResponse = await hostPost(
      `/optional-events/${duel.id}/preview`,
      { outcomes },
    );
    expect(previewResponse.statusCode).toBe(200);
    const preview = previewResponse.json<OptionalEventPreview>();
    expect(preview.changes).toEqual([
      {
        companyId: first.player.company.id,
        beforeQuote: 10_000,
        quote: 10_500,
        impactBps: 500,
        outcome: "duel",
      },
      {
        companyId: second.player.company.id,
        beforeQuote: 10_000,
        quote: 9_000,
        impactBps: -1_000,
        outcome: "custom",
      },
    ]);
    expect(await publicSnapshot()).toEqual(beforePreview);

    const unrelated = await hostPost(`/optional-events/${duel.id}/preview`, {
      outcomes: [{ companyId: third.player.company.id, outcome: "duel" }],
    });
    expect(unrelated.statusCode).toBe(400);
    const duplicated = await hostPost(`/optional-events/${duel.id}/preview`, {
      outcomes: [
        { companyId: first.player.company.id, outcome: "duel" },
        {
          companyId: first.player.company.id,
          outcome: "custom",
          impactBps: 100,
        },
      ],
    });
    expect(duplicated.statusCode).toBe(400);

    const settlePayload = {
      outcomes,
      expectedRevision: preview.revision,
      idempotencyKey: "duel-settle",
    };
    const settled = await hostPost(
      `/optional-events/${duel.id}/settle`,
      settlePayload,
    );
    expect(settled.statusCode).toBe(200);
    const receipt = settled.json<OptionalEventSettlement>();
    expect(receipt).toMatchObject({
      kind: "optional",
      revision: preview.revision + 1,
      changes: preview.changes.map(({ companyId, beforeQuote, quote }) => ({
        companyId,
        beforeQuote,
        quote,
      })),
      event: { id: duel.id, state: "settled" },
    });
    const retry = await hostPost(
      `/optional-events/${duel.id}/settle`,
      settlePayload,
    );
    expect(retry.statusCode).toBe(200);
    expect(retry.json<OptionalEventSettlement>()).toEqual(receipt);
    const conflict = await hostPost(`/optional-events/${duel.id}/settle`, {
      ...settlePayload,
      idempotencyKey: "duel-other-key",
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({
      error: "optional_event_already_settled",
    });
    const changedRequest = await hostPost(
      `/optional-events/${duel.id}/settle`,
      {
        ...settlePayload,
        outcomes: [
          {
            companyId: first.player.company.id,
            outcome: "custom",
            impactBps: 500,
          },
        ],
      },
    );
    expect(changedRequest.statusCode).toBe(409);
    expect(changedRequest.json()).toMatchObject({ error: "request_conflict" });

    const after = await publicSnapshot();
    expect(
      after.party.companies.map(({ id, quote }) => ({ id, quote })),
    ).toEqual(
      expect.arrayContaining([
        { id: first.player.company.id, quote: 10_500 },
        { id: second.player.company.id, quote: 9_000 },
        { id: third.player.company.id, quote: 10_000 },
      ]),
    );
    expect(
      db
        .prepare(
          "SELECT kind, optional_event_id AS eventId FROM market_events WHERE party_id = ? AND optional_event_id = ?",
        )
        .all(first.party.id, duel.id),
    ).toEqual([{ kind: "optional", eventId: duel.id }]);
    expect(
      after.news.filter(({ optionalEventId }) => optionalEventId === duel.id),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "optional",
          reason: `Resultat för ${duel.title}.`,
          changes: receipt.changes,
        }),
      ]),
    );
    const settledPreview = await hostPost(
      `/optional-events/${duel.id}/preview`,
      { outcomes },
    );
    expect(settledPreview.statusCode).toBe(409);
    expect(settledPreview.json()).toMatchObject({
      error: "optional_event_not_active",
    });

    const reopened = await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "duel-open-again",
    });
    expect(reopened.statusCode).toBe(200);
    const tradeDuringReopen = await post("/trades", third.token, {
      companyId: first.player.company.id,
      side: "buy",
      quantity: 1,
      expectedQuote: 10_500,
      expectedQuoteRevision: receipt.revision,
      idempotencyKey: "duel-trade-after",
    });
    expect(tradeDuringReopen.statusCode).toBe(200);

    const alliance = (
      await launch({
        type: "alliance",
        companyIds: [second.player.company.id, third.player.company.id],
        idempotencyKey: "alliance-one",
      })
    ).json<HostOptionalEvent>();
    await hostPost("/market/status", {
      state: "halted",
      reason: "Alliansen börjar",
      idempotencyKey: "alliance-halt",
    });
    const alliancePreview = (
      await hostPost(`/optional-events/${alliance.id}/preview`, {
        changes: [
          { companyId: second.player.company.id, impactBps: 1_000 },
          { companyId: third.player.company.id, impactBps: -500 },
        ],
      })
    ).json<OptionalEventPreview>();
    const allianceSettled = await hostPost(
      `/optional-events/${alliance.id}/settle`,
      {
        changes: [
          { companyId: second.player.company.id, impactBps: 1_000 },
          { companyId: third.player.company.id, impactBps: -500 },
        ],
        expectedRevision: alliancePreview.revision,
        idempotencyKey: "alliance-settle",
      },
    );
    expect(allianceSettled.statusCode).toBe(200);
    const finalHost = await hostSnapshot();
    expect(
      finalHost.optionalEvents.find(({ id }) => id === alliance.id),
    ).toMatchObject({ state: "settled" });
  });

  it("supports host skip and cancellation for scored events without any quote adjustment", async () => {
    const { first, second, launch, hostPost, publicSnapshot } =
      await setup(enabledRules);
    const duel = (
      await launch({
        type: "duel",
        companyIds: [first.player.company.id, second.player.company.id],
        idempotencyKey: "skip-duel",
      })
    ).json<HostOptionalEvent>();
    const before = await publicSnapshot();
    const skipped = await hostPost(`/optional-events/${duel.id}/skip`, {
      expectedRevision: before.party.revision,
      idempotencyKey: "skip-duel-action",
    });
    expect(skipped.statusCode).toBe(200);
    expect(skipped.json<HostOptionalEvent>().state).toBe("skipped");
    const after = await publicSnapshot();
    expect(after.party.companies.map(({ quote }) => quote)).toEqual([
      10_000, 10_000, 10_000,
    ]);
    expect(
      after.news.filter(({ optionalEventId }) => optionalEventId === duel.id),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "optional",
          reason: "Duell: Flinga AB mot Midnatt AB hoppades över.",
        }),
      ]),
    );
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS total FROM market_events WHERE party_id = ? AND optional_event_id = ?",
        )
        .get(first.party.id, duel.id)?.total,
    ).toBe(0);
    const trySettle = await hostPost(`/optional-events/${duel.id}/settle`, {
      changes: [{ companyId: first.player.company.id, impactBps: 500 }],
      expectedRevision: after.party.revision,
      idempotencyKey: "skip-duel-late-settle",
    });
    expect(trySettle.statusCode).toBe(409);
  });

  it("keeps the newest 100 optional events in public and host snapshots", async () => {
    const { first, launch, publicSnapshot, hostSnapshot } =
      await setup(enabledRules);
    let oldest: HostOptionalEvent | undefined;
    let newest: HostOptionalEvent | undefined;
    for (let index = 0; index < 101; index++) {
      const response = await launch({
        type: "press_conference",
        companyId: first.player.company.id,
        idempotencyKey: `bulk-press-${index}`,
      });
      expect(response.statusCode).toBe(200);
      const event = response.json<HostOptionalEvent>();
      if (index === 0) oldest = event;
      newest = event;
    }
    if (!oldest || !newest) throw new Error("Missing launched events");
    const publicEvents = (await publicSnapshot()).optionalEvents;
    expect(publicEvents).toHaveLength(100);
    expect(publicEvents.at(-1)?.id).toBe(newest.id);
    expect(publicEvents.some(({ id }) => id === oldest?.id)).toBe(false);
    expect(publicEvents.map(({ revision }) => revision)).toEqual(
      [...publicEvents.map(({ revision }) => revision)].sort(
        (left, right) => left - right,
      ),
    );
    const hostEvents = (await hostSnapshot()).optionalEvents;
    expect(hostEvents).toHaveLength(100);
    expect(hostEvents.at(-1)?.id).toBe(newest.id);
    expect(hostEvents.some(({ id }) => id === oldest?.id)).toBe(false);
  });

  it("keeps cancelled and skipped insider tips labelled for the targeted player only", async () => {
    const {
      first,
      second,
      launch,
      hostPost,
      publicSnapshot,
      playerSnapshot,
      hostSnapshot,
    } = await setup(enabledRules);
    const skippedEvent = (
      await launch({
        type: "insider",
        participantId: first.player.id,
        category: "knowledge",
        idempotencyKey: "tip-to-skip",
      })
    ).json<HostOptionalEvent>();
    const skip = await hostPost(`/optional-events/${skippedEvent.id}/skip`, {
      expectedRevision: (await publicSnapshot()).party.revision,
      idempotencyKey: "tip-skip-action",
    });
    expect(skip.statusCode).toBe(200);
    const cancelledEvent = (
      await launch({
        type: "insider",
        participantId: first.player.id,
        category: "creative",
        idempotencyKey: "tip-to-cancel",
      })
    ).json<HostOptionalEvent>();
    const cancel = await hostPost(
      `/optional-events/${cancelledEvent.id}/cancel`,
      {
        expectedRevision: (await publicSnapshot()).party.revision,
        idempotencyKey: "tip-cancel-action",
      },
    );
    expect(cancel.statusCode).toBe(200);

    const tips = (await playerSnapshot(first)).insiderTips;
    expect(tips).toHaveLength(2);
    expect(tips).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventId: skippedEvent.id,
          category: "knowledge",
          categoryLabel: "Kunskap och frågesport",
          state: "skipped",
          settledAt: null,
        }),
        expect.objectContaining({
          eventId: cancelledEvent.id,
          category: "creative",
          categoryLabel: "Kreativitet",
          state: "cancelled",
          settledAt: null,
        }),
      ]),
    );
    expect((await playerSnapshot(second)).insiderTips).toEqual([]);

    const publicData = await publicSnapshot();
    expect(
      publicData.optionalEvents.find(({ id }) => id === skippedEvent.id),
    ).toMatchObject({ state: "skipped", type: "insider", companyIds: [] });
    expect(
      publicData.optionalEvents.find(({ id }) => id === cancelledEvent.id),
    ).toMatchObject({ state: "cancelled", type: "insider", companyIds: [] });
    const publicJson = JSON.stringify({
      optionalEvents: publicData.optionalEvents,
      news: publicData.news,
    });
    expect(publicJson).not.toContain("knowledge");
    expect(publicJson).not.toContain("creative");
    expect(publicJson).not.toContain(first.player.id);
    expect(publicJson).not.toContain("Kunskap");
    expect(publicJson).not.toContain("Kreativitet");

    const hostEvents = (await hostSnapshot()).optionalEvents;
    expect(hostEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: skippedEvent.id,
          category: "knowledge",
          participantId: first.player.id,
        }),
        expect.objectContaining({
          id: cancelledEvent.id,
          category: "creative",
          participantId: first.player.id,
        }),
      ]),
    );
  });
});
