import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_MARKET_RULES, type MarketRules } from "@nyarsborsen/shared";
import type {
  HostShareholderMeeting,
  PlayerShareholderMeeting,
  ShareholderMeetingVoteReceipt,
} from "@nyarsborsen/shared/shareholder-meetings";
import type {
  HostSnapshot,
  PlayerSnapshot,
  PublicSnapshot,
} from "@nyarsborsen/shared/live";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";
import { migrations } from "../src/db/schema.js";

const endpoint = "/api/parties";
const hostSecret = "fictional-shareholder-meeting-secret";
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

type Host = LobbyHost & { token: string };
type Player = LobbyPlayer & { token: string };

const enabledRules: MarketRules = {
  ...DEFAULT_MARKET_RULES,
  optionalEvents: {
    ...DEFAULT_MARKET_RULES.optionalEvents,
    general_meeting: true,
  },
};

describe("shareholder meetings and voting", () => {
  let db: ReturnType<typeof openDatabase>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    app = createApp(undefined, db, { hostSecret });
  });

  afterEach(async () => {
    await app.close();
  });

  async function setup(rules: MarketRules = enabledRules, open = true) {
    const created = await app.inject({
      method: "POST",
      url: endpoint,
      payload: { name: "Stämmobörsen", hostSecret },
    });
    expect(created.statusCode).toBe(201);
    const host = created.json<Host>();
    const partyPath = `${endpoint}/${host.party.id}`;

    async function join(name: string, companyName: string) {
      const response = await app.inject({
        method: "POST",
        url: `${endpoint}/join`,
        payload: { joinCode: host.party.joinCode, name, companyName },
      });
      expect(response.statusCode).toBe(201);
      return response.json<Player>();
    }

    const first = await join("Snöflingan", "Flinga AB");
    const second = await join("Norrskenet", "Midnatt AB");
    const third = await join("Gnistan", "Iskristall AB");
    const fourth = await join("Frostvinden", "Snövirvel AB");

    function hostPost(path: string, payload: Record<string, unknown>) {
      return app.inject({
        method: "POST",
        url: `${partyPath}${path}`,
        headers: auth(host.token),
        payload,
      });
    }

    function playerPost(
      player: Player,
      path: string,
      payload: Record<string, unknown>,
    ) {
      return app.inject({
        method: "POST",
        url: `${partyPath}${path}`,
        headers: auth(player.token),
        payload,
      });
    }

    async function publicSnapshot() {
      const response = await app.inject(`${partyPath}/snapshot/public`);
      expect(response.statusCode).toBe(200);
      return response.json<PublicSnapshot>();
    }

    async function hostSnapshot() {
      const response = await app.inject({
        url: `${partyPath}/snapshot/host`,
        headers: auth(host.token),
      });
      expect(response.statusCode).toBe(200);
      return response.json<HostSnapshot>();
    }

    async function playerSnapshot(player: Player) {
      const response = await app.inject({
        url: `${partyPath}/snapshot/player`,
        headers: auth(player.token),
      });
      expect(response.statusCode).toBe(200);
      return response.json<PlayerSnapshot>();
    }

    let tradeSequence = 0;
    async function trade(
      player: Player,
      companyId: string,
      side: "buy" | "sell",
      quantity: number,
    ) {
      tradeSequence += 1;
      return app.inject({
        method: "POST",
        url: `${partyPath}/trades`,
        headers: auth(player.token),
        payload: {
          companyId,
          side,
          quantity,
          expectedQuote: 10_000,
          expectedQuoteRevision: 0,
          idempotencyKey: `meeting-trade-${tradeSequence}`,
        },
      });
    }

    const configured = await hostPost("/market/rules", rules);
    expect(configured.statusCode).toBe(200);
    if (open) {
      const opened = await hostPost("/market/status", {
        state: "open",
        idempotencyKey: "meeting-open",
      });
      expect(opened.statusCode).toBe(200);
    }

    return {
      host,
      first,
      second,
      third,
      fourth,
      partyPath,
      hostPost,
      playerPost,
      publicSnapshot,
      hostSnapshot,
      playerSnapshot,
      trade,
    };
  }

  function marketState(partyId: string) {
    return {
      companies: db
        .prepare(
          `SELECT id, quote, quote_revision AS quoteRevision
           FROM companies WHERE party_id = ? ORDER BY id`,
        )
        .all(partyId),
      pricePoints: db
        .prepare(
          "SELECT company_id AS companyId, revision, quote FROM price_points WHERE party_id = ? ORDER BY company_id, revision",
        )
        .all(partyId),
      events: db
        .prepare(
          "SELECT id, kind, reason FROM market_events WHERE party_id = ? ORDER BY revision",
        )
        .all(partyId),
    };
  }

  it("keeps general meetings disabled by default and accepts legacy stored rules", async () => {
    const { host, first, second, hostPost, trade, publicSnapshot } =
      await setup(DEFAULT_MARKET_RULES);
    const target = first.player.company.id;
    expect((await trade(second, target, "buy", 1)).statusCode).toBe(200);
    const launch = await hostPost("/shareholder-meetings/launch", {
      companyId: target,
      challengeTemplateId: "allsang",
      idempotencyKey: "disabled-meeting",
    });
    expect(launch.statusCode).toBe(409);
    expect(launch.json()).toMatchObject({ error: "general_meeting_disabled" });
    expect((await publicSnapshot()).party.marketRules.optionalEvents).toEqual({
      insider: false,
      press_conference: false,
      duel: false,
      alliance: false,
      general_meeting: false,
    });
    expect((await publicSnapshot()).shareholderMeetings).toEqual([]);

    const legacyCreated = await app.inject({
      method: "POST",
      url: endpoint,
      payload: { name: "Äldre regler", hostSecret },
    });
    expect(legacyCreated.statusCode).toBe(201);
    const legacyHost = legacyCreated.json<Host>();
    const legacyJoined = await app.inject({
      method: "POST",
      url: `${endpoint}/join`,
      payload: {
        joinCode: legacyHost.party.joinCode,
        name: "Snöflingan",
        companyName: "Flinga AB",
      },
    });
    expect(legacyJoined.statusCode).toBe(201);
    const legacyRules = {
      initialQuote: DEFAULT_MARKET_RULES.initialQuote,
      initialCash: DEFAULT_MARKET_RULES.initialCash,
      floor: DEFAULT_MARKET_RULES.floor,
      minImpactBps: DEFAULT_MARKET_RULES.minImpactBps,
      maxImpactBps: DEFAULT_MARKET_RULES.maxImpactBps,
      lastPlacePenalty: DEFAULT_MARKET_RULES.lastPlacePenalty,
      dividendsEnabled: false,
      impacts: DEFAULT_MARKET_RULES.impacts,
      optionalEvents: {
        insider: true,
        press_conference: false,
        duel: false,
        alliance: false,
      },
    };
    db.prepare("UPDATE parties SET rules_json = ? WHERE id = ?").run(
      JSON.stringify(legacyRules),
      legacyHost.party.id,
    );
    const legacyPublic = await app.inject(
      `${endpoint}/${legacyHost.party.id}/public`,
    );
    expect(legacyPublic.statusCode).toBe(200);
    expect(
      legacyPublic.json<{ marketRules: MarketRules }>().marketRules
        .optionalEvents,
    ).toEqual({
      insider: true,
      press_conference: false,
      duel: false,
      alliance: false,
      general_meeting: false,
    });
    expect(host.party.id).toBeTruthy();
  });

  it("rejects launches before the market opens, with closed markets and without eligible holders", async () => {
    const closedMarket = await setup(enabledRules, false);
    const early = await closedMarket.hostPost("/shareholder-meetings/launch", {
      companyId: closedMarket.first.player.company.id,
      challengeTemplateId: "allsang",
      idempotencyKey: "early-meeting",
    });
    expect(early.statusCode).toBe(409);
    expect(early.json()).toMatchObject({ error: "market_inactive" });

    const { host, first, second, third, fourth, hostPost, trade } =
      await setup(enabledRules);
    const firstCompany = first.player.company.id;
    db.prepare(
      "INSERT INTO holdings (party_id, participant_id, company_id, quantity) VALUES (?, ?, ?, ?)",
    ).run(host.party.id, first.player.id, firstCompany, 5);
    const ownerOnly = await hostPost("/shareholder-meetings/launch", {
      companyId: firstCompany,
      challengeTemplateId: "fragasport",
      idempotencyKey: "owner-only-meeting",
    });
    expect(ownerOnly.statusCode).toBe(409);
    expect(ownerOnly.json()).toMatchObject({
      error: "no_eligible_holders",
      message: expect.stringContaining("Minst två"),
    });

    const noHolders = await hostPost("/shareholder-meetings/launch", {
      companyId: fourth.player.company.id,
      challengeTemplateId: "fragasport",
      idempotencyKey: "no-holders-meeting",
    });
    expect(noHolders.statusCode).toBe(409);
    expect(noHolders.json()).toMatchObject({ error: "no_eligible_holders" });

    const invalidTemplate = await hostPost("/shareholder-meetings/launch", {
      companyId: firstCompany,
      challengeTemplateId: "not-a-template",
      idempotencyKey: "invalid-template-meeting",
    });
    expect(invalidTemplate.statusCode).toBe(400);
    expect(invalidTemplate.json()).toMatchObject({
      error: "invalid_general_meeting",
    });

    await trade(second, firstCompany, "buy", 1);
    const singleHolder = await hostPost("/shareholder-meetings/launch", {
      companyId: firstCompany,
      challengeTemplateId: "fragasport",
      idempotencyKey: "single-holder-meeting",
    });
    expect(singleHolder.statusCode).toBe(409);
    expect(singleHolder.json()).toMatchObject({
      error: "no_eligible_holders",
      message: expect.stringContaining("Minst två"),
    });

    await trade(third, firstCompany, "buy", 1);
    const ownerExcluded = await hostPost("/shareholder-meetings/launch", {
      companyId: firstCompany,
      challengeTemplateId: "fragasport",
      idempotencyKey: "owner-excluded-meeting",
    });
    expect(ownerExcluded.statusCode).toBe(200);
    expect(
      ownerExcluded
        .json<HostShareholderMeeting>()
        .eligibleVoters.map(({ participantId }) => participantId),
    ).toEqual([second.player.id, third.player.id]);
  });

  it("snapshots eligible shareholders, keeps choices private, prevents duplicates and reveals only aggregate after close without quote changes", async () => {
    const {
      host,
      first,
      second,
      third,
      fourth,
      hostPost,
      playerPost,
      trade,
      publicSnapshot,
      hostSnapshot,
      playerSnapshot,
    } = await setup(enabledRules);
    const target = first.player.company.id;
    const partyId = host.party.id;
    expect((await trade(second, target, "buy", 2)).statusCode).toBe(200);
    expect((await trade(third, target, "buy", 1)).statusCode).toBe(200);
    db.prepare(
      "INSERT INTO holdings (party_id, participant_id, company_id, quantity) VALUES (?, ?, ?, ?)",
    ).run(partyId, first.player.id, target, 5);
    const before = marketState(partyId);

    const launchPayload = {
      companyId: target,
      challengeTemplateId: "allsang",
      idempotencyKey: "main-meeting",
    };
    const launchedResponse = await hostPost(
      "/shareholder-meetings/launch",
      launchPayload,
    );
    expect(launchedResponse.statusCode).toBe(200);
    const meeting = launchedResponse.json<HostShareholderMeeting>();
    expect(meeting).toMatchObject({
      companyId: target,
      companyName: "Flinga AB",
      challengeTemplateId: "allsang",
      state: "open",
      eligibleCount: 2,
      votesCast: 0,
      result: null,
      outcome: null,
    });
    expect(meeting.eligibleVoters).toEqual([
      {
        participantId: second.player.id,
        participantName: "Norrskenet",
        quantity: 2,
      },
      {
        participantId: third.player.id,
        participantName: "Gnistan",
        quantity: 1,
      },
    ]);
    expect(
      meeting.eligibleVoters.some(
        ({ participantId }) => participantId === first.player.id,
      ),
    ).toBe(false);
    expect(meeting.description.toLowerCase()).toMatch(/frivill/);

    const replayLaunch = await hostPost(
      "/shareholder-meetings/launch",
      launchPayload,
    );
    expect(replayLaunch.statusCode).toBe(200);
    expect(replayLaunch.json()).toEqual(meeting);
    const conflictLaunch = await hostPost("/shareholder-meetings/launch", {
      ...launchPayload,
      challengeTemplateId: "fragasport",
    });
    expect(conflictLaunch.statusCode).toBe(409);
    expect(conflictLaunch.json()).toMatchObject({ error: "request_conflict" });

    const publicOpen = await publicSnapshot();
    const publicMeeting = publicOpen.shareholderMeetings.find(
      ({ id }) => id === meeting.id,
    );
    expect(publicMeeting).toMatchObject({
      id: meeting.id,
      companyId: target,
      state: "open",
      eligibleCount: 2,
      result: null,
    });
    expect(publicMeeting).not.toHaveProperty("eligibleVoters");
    expect(publicMeeting).not.toHaveProperty("ownVote");
    expect(publicMeeting).not.toHaveProperty("votes");
    expect(JSON.stringify(publicMeeting)).not.toContain(second.player.id);
    expect(JSON.stringify(publicMeeting)).not.toContain("Norrskenet");

    const firstBefore = await playerSnapshot(first);
    const secondBefore = await playerSnapshot(second);
    const fourthBefore = await playerSnapshot(fourth);
    const meetingFor = (snapshot: PlayerSnapshot) =>
      snapshot.shareholderMeetings.find(({ id }) => id === meeting.id);
    expect(meetingFor(firstBefore)).toMatchObject({
      eligible: false,
      isOwner: true,
      ownVote: null,
    });
    expect(meetingFor(secondBefore)).toMatchObject({
      eligible: true,
      isOwner: false,
      ownVote: null,
    });
    expect(meetingFor(fourthBefore)).toMatchObject({
      eligible: false,
      isOwner: false,
      ownVote: null,
    });

    // Trades after launch do not change the snapshot.
    expect((await trade(fourth, target, "buy", 1)).statusCode).toBe(200);
    expect((await trade(third, target, "sell", 1)).statusCode).toBe(200);

    const secondVote = await playerPost(
      second,
      `/shareholder-meetings/${meeting.id}/vote`,
      { choice: "yes", idempotencyKey: "second-vote" },
    );
    expect(secondVote.statusCode).toBe(200);
    const secondReceipt = secondVote.json<ShareholderMeetingVoteReceipt>();
    expect(secondReceipt).toMatchObject({
      meetingId: meeting.id,
      choice: "yes",
    });
    const replayVote = await playerPost(
      second,
      `/shareholder-meetings/${meeting.id}/vote`,
      { choice: "yes", idempotencyKey: "second-vote" },
    );
    expect(replayVote.statusCode).toBe(200);
    expect(replayVote.json()).toEqual(secondReceipt);
    const conflictVote = await playerPost(
      second,
      `/shareholder-meetings/${meeting.id}/vote`,
      { choice: "no", idempotencyKey: "second-vote" },
    );
    expect(conflictVote.statusCode).toBe(409);
    expect(conflictVote.json()).toMatchObject({ error: "request_conflict" });
    const duplicateVote = await playerPost(
      second,
      `/shareholder-meetings/${meeting.id}/vote`,
      { choice: "no", idempotencyKey: "second-vote-again" },
    );
    expect(duplicateVote.statusCode).toBe(409);
    expect(duplicateVote.json()).toMatchObject({ error: "duplicate_vote" });

    const thirdVote = await playerPost(
      third,
      `/shareholder-meetings/${meeting.id}/vote`,
      { choice: "no", idempotencyKey: "third-vote" },
    );
    expect(thirdVote.statusCode).toBe(200);
    const ownerVote = await playerPost(
      first,
      `/shareholder-meetings/${meeting.id}/vote`,
      { choice: "yes", idempotencyKey: "owner-vote" },
    );
    expect(ownerVote.statusCode).toBe(403);
    expect(ownerVote.json()).toMatchObject({ error: "not_eligible" });
    const lateBuyerVote = await playerPost(
      fourth,
      `/shareholder-meetings/${meeting.id}/vote`,
      { choice: "yes", idempotencyKey: "fourth-vote" },
    );
    expect(lateBuyerVote.statusCode).toBe(403);
    expect(lateBuyerVote.json()).toMatchObject({ error: "not_eligible" });

    const publicDuring = await publicSnapshot();
    expect(
      publicDuring.shareholderMeetings.find(({ id }) => id === meeting.id),
    ).toMatchObject({ state: "open", result: null });
    const hostDuring = (await hostSnapshot()).shareholderMeetings.find(
      ({ id }) => id === meeting.id,
    );
    expect(hostDuring).toMatchObject({ votesCast: 2, result: null });
    expect(hostDuring).not.toHaveProperty("votes");
    const secondDuring = await playerSnapshot(second);
    const thirdDuring = await playerSnapshot(third);
    expect(
      secondDuring.shareholderMeetings.find(({ id }) => id === meeting.id)
        ?.ownVote?.choice,
    ).toBe("yes");
    expect(
      thirdDuring.shareholderMeetings.find(({ id }) => id === meeting.id)
        ?.ownVote?.choice,
    ).toBe("no");
    expect(
      JSON.stringify(
        secondDuring.shareholderMeetings.find(({ id }) => id === meeting.id),
      ),
    ).not.toContain(third.player.id);

    const staleRevision = publicOpen.party.revision;
    const staleClose = await hostPost(
      `/shareholder-meetings/${meeting.id}/close`,
      { expectedRevision: staleRevision, idempotencyKey: "stale-close" },
    );
    expect(staleClose.statusCode).toBe(409);
    expect(staleClose.json()).toMatchObject({ error: "revision_conflict" });

    const freshRevision = (await publicSnapshot()).party.revision;
    const closePayload = {
      expectedRevision: freshRevision,
      idempotencyKey: "close-main",
    };
    const closedResponse = await hostPost(
      `/shareholder-meetings/${meeting.id}/close`,
      closePayload,
    );
    expect(closedResponse.statusCode).toBe(200);
    const closed = closedResponse.json<HostShareholderMeeting>();
    expect(closed).toMatchObject({
      state: "closed",
      result: {
        yes: 1,
        no: 1,
        abstain: 0,
        totalVotes: 2,
        eligibleCount: 2,
        approved: false,
      },
    });
    const replayClose = await hostPost(
      `/shareholder-meetings/${meeting.id}/close`,
      closePayload,
    );
    expect(replayClose.statusCode).toBe(200);
    expect(replayClose.json()).toEqual(closed);
    const conflictClose = await hostPost(
      `/shareholder-meetings/${meeting.id}/close`,
      { ...closePayload, reason: "Annan anledning" },
    );
    expect(conflictClose.statusCode).toBe(409);
    expect(conflictClose.json()).toMatchObject({ error: "request_conflict" });
    const secondClose = await hostPost(
      `/shareholder-meetings/${meeting.id}/close`,
      { idempotencyKey: "close-main-2" },
    );
    expect(secondClose.statusCode).toBe(409);
    expect(secondClose.json()).toMatchObject({
      error: "meeting_already_closed",
    });

    const publicClosed = await publicSnapshot();
    const publicClosedMeeting = publicClosed.shareholderMeetings.find(
      ({ id }) => id === meeting.id,
    );
    expect(publicClosedMeeting?.result).toEqual(closed.result);
    expect(JSON.stringify(publicClosedMeeting)).not.toContain(second.player.id);
    expect(JSON.stringify(publicClosedMeeting)).not.toContain("Norrskenet");

    const outcomeNote = "Unikt utfall 42";
    const outcomePayload = {
      note: outcomeNote,
      idempotencyKey: "outcome-main",
    };
    const outcomeResponse = await hostPost(
      `/shareholder-meetings/${meeting.id}/outcome`,
      outcomePayload,
    );
    expect(outcomeResponse.statusCode).toBe(200);
    const withOutcome = outcomeResponse.json<HostShareholderMeeting>();
    expect(withOutcome.outcome).toMatchObject({ note: outcomeNote });
    expect(withOutcome.result).toEqual(closed.result);
    const replayOutcome = await hostPost(
      `/shareholder-meetings/${meeting.id}/outcome`,
      outcomePayload,
    );
    expect(replayOutcome.statusCode).toBe(200);
    expect(replayOutcome.json()).toEqual(withOutcome);
    const conflictOutcome = await hostPost(
      `/shareholder-meetings/${meeting.id}/outcome`,
      { ...outcomePayload, note: "Annat utfall" },
    );
    expect(conflictOutcome.statusCode).toBe(409);
    expect(conflictOutcome.json()).toMatchObject({ error: "request_conflict" });
    const duplicateOutcome = await hostPost(
      `/shareholder-meetings/${meeting.id}/outcome`,
      { note: "Tredje utfall", idempotencyKey: "outcome-main-2" },
    );
    expect(duplicateOutcome.statusCode).toBe(409);
    expect(duplicateOutcome.json()).toMatchObject({
      error: "outcome_already_recorded",
    });
    expect(
      JSON.stringify((await publicSnapshot()).shareholderMeetings),
    ).not.toContain(outcomeNote);

    expect(marketState(partyId)).toEqual(before);
  });

  it("allows the target owner to decline without penalty and the host to cancel without revealing results", async () => {
    const {
      host,
      first,
      second,
      third,
      hostPost,
      playerPost,
      trade,
      publicSnapshot,
      playerSnapshot,
    } = await setup(enabledRules);
    const partyId = host.party.id;
    const firstCompany = first.player.company.id;
    const secondCompany = second.player.company.id;
    expect((await trade(second, firstCompany, "buy", 1)).statusCode).toBe(200);
    expect((await trade(third, firstCompany, "buy", 1)).statusCode).toBe(200);
    expect((await trade(first, secondCompany, "buy", 1)).statusCode).toBe(200);
    expect((await trade(third, secondCompany, "buy", 1)).statusCode).toBe(200);
    const before = marketState(partyId);

    const launched = (
      await hostPost("/shareholder-meetings/launch", {
        companyId: firstCompany,
        challengeTemplateId: "nyarslofte",
        idempotencyKey: "decline-meeting",
      })
    ).json<HostShareholderMeeting>();
    const earlyOutcome = await hostPost(
      `/shareholder-meetings/${launched.id}/outcome`,
      { note: "För tidigt", idempotencyKey: "early-outcome" },
    );
    expect(earlyOutcome.statusCode).toBe(409);
    expect(earlyOutcome.json()).toMatchObject({ error: "meeting_not_closed" });

    const nonOwnerDecline = await playerPost(
      second,
      `/shareholder-meetings/${launched.id}/decline`,
      { idempotencyKey: "non-owner-decline" },
    );
    expect(nonOwnerDecline.statusCode).toBe(403);
    expect(nonOwnerDecline.json()).toMatchObject({ error: "not_owner" });

    const declinePayload = {
      idempotencyKey: "owner-decline",
      reason: "Spelarens fritext ska aldrig visas",
    };
    const declinedResponse = await playerPost(
      first,
      `/shareholder-meetings/${launched.id}/decline`,
      declinePayload,
    );
    expect(declinedResponse.statusCode).toBe(200);
    const declined = declinedResponse.json<PlayerShareholderMeeting>();
    expect(declined).toMatchObject({
      state: "declined",
      result: null,
      isOwner: true,
      eligible: false,
      finalizeReason: "Flinga AB avböjde utmaningen utan påföljd.",
    });
    expect(JSON.stringify(declined)).not.toContain("fritext");
    const replayDecline = await playerPost(
      first,
      `/shareholder-meetings/${launched.id}/decline`,
      { ...declinePayload, reason: "Annan fritext" },
    );
    expect(replayDecline.statusCode).toBe(200);
    expect(replayDecline.json()).toEqual(declined);
    const nonOwnerReplay = await playerPost(
      second,
      `/shareholder-meetings/${launched.id}/decline`,
      declinePayload,
    );
    expect(nonOwnerReplay.statusCode).toBe(403);
    expect(nonOwnerReplay.json()).toMatchObject({ error: "not_owner" });
    const closeDeclined = await hostPost(
      `/shareholder-meetings/${launched.id}/close`,
      { idempotencyKey: "close-declined" },
    );
    expect(closeDeclined.statusCode).toBe(409);
    expect(closeDeclined.json()).toMatchObject({ error: "meeting_not_open" });

    const cancelledMeeting = (
      await hostPost("/shareholder-meetings/launch", {
        companyId: secondCompany,
        challengeTemplateId: "sallskapsspel",
        idempotencyKey: "cancel-meeting",
      })
    ).json<HostShareholderMeeting>();
    const voteBeforeCancel = await playerPost(
      first,
      `/shareholder-meetings/${cancelledMeeting.id}/vote`,
      { choice: "yes", idempotencyKey: "cancel-vote" },
    );
    expect(voteBeforeCancel.statusCode).toBe(200);
    const cancelPayload = { idempotencyKey: "host-cancel" };
    const cancelledResponse = await hostPost(
      `/shareholder-meetings/${cancelledMeeting.id}/cancel`,
      cancelPayload,
    );
    expect(cancelledResponse.statusCode).toBe(200);
    expect(cancelledResponse.json<HostShareholderMeeting>()).toMatchObject({
      state: "cancelled",
      result: null,
    });
    const replayCancel = await hostPost(
      `/shareholder-meetings/${cancelledMeeting.id}/cancel`,
      cancelPayload,
    );
    expect(replayCancel.statusCode).toBe(200);
    expect(replayCancel.json()).toEqual(cancelledResponse.json());
    const secondCancel = await hostPost(
      `/shareholder-meetings/${cancelledMeeting.id}/cancel`,
      { idempotencyKey: "host-cancel-2" },
    );
    expect(secondCancel.statusCode).toBe(409);
    expect(secondCancel.json()).toMatchObject({ error: "meeting_not_open" });

    const publicMeetings = (await publicSnapshot()).shareholderMeetings;
    expect(publicMeetings.find(({ id }) => id === launched.id)).toMatchObject({
      state: "declined",
      result: null,
    });
    expect(
      publicMeetings.find(({ id }) => id === cancelledMeeting.id),
    ).toMatchObject({ state: "cancelled", result: null });
    const ownerSnapshot = await playerSnapshot(first);
    expect(
      ownerSnapshot.shareholderMeetings.find(({ id }) => id === launched.id),
    ).toMatchObject({ state: "declined", isOwner: true });

    expect(marketState(partyId)).toEqual(before);
  });

  it("enforces host and player roles for meeting commands", async () => {
    const {
      host,
      first,
      second,
      third,
      hostPost,
      playerPost,
      trade,
      partyPath,
    } = await setup(enabledRules);
    const target = first.player.company.id;
    expect((await trade(second, target, "buy", 1)).statusCode).toBe(200);
    expect((await trade(third, target, "buy", 1)).statusCode).toBe(200);
    const launched = (
      await hostPost("/shareholder-meetings/launch", {
        companyId: target,
        challengeTemplateId: "allsang",
        idempotencyKey: "role-meeting",
      })
    ).json<HostShareholderMeeting>();

    for (const path of [
      "/shareholder-meetings/launch",
      `/shareholder-meetings/${launched.id}/close`,
      `/shareholder-meetings/${launched.id}/cancel`,
      `/shareholder-meetings/${launched.id}/outcome`,
    ]) {
      const response = await playerPost(second, path, {
        companyId: target,
        challengeTemplateId: "allsang",
        note: "Utfall",
        idempotencyKey: "role-no",
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ error: "wrong_role" });
    }
    const hostVote = await hostPost(
      `/shareholder-meetings/${launched.id}/vote`,
      { choice: "yes", idempotencyKey: "host-vote" },
    );
    expect(hostVote.statusCode).toBe(403);
    expect(hostVote.json()).toMatchObject({ error: "wrong_role" });
    const hostDecline = await hostPost(
      `/shareholder-meetings/${launched.id}/decline`,
      { idempotencyKey: "host-decline" },
    );
    expect(hostDecline.statusCode).toBe(403);
    expect(hostDecline.json()).toMatchObject({ error: "wrong_role" });

    const unauthList = await app.inject(`${partyPath}/shareholder-meetings`);
    expect(unauthList.statusCode).toBe(401);
    const unauthVote = await app.inject({
      method: "POST",
      url: `${partyPath}/shareholder-meetings/${launched.id}/vote`,
      payload: { choice: "yes", idempotencyKey: "unauth" },
    });
    expect(unauthVote.statusCode).toBe(401);
    expect(host.token).toBeTruthy();
  });

  it("orders open meetings ahead of newer closed meetings in every snapshot", async () => {
    const {
      first,
      second,
      third,
      hostPost,
      trade,
      publicSnapshot,
      hostSnapshot,
      playerSnapshot,
    } = await setup(enabledRules);
    const firstCompany = first.player.company.id;
    const secondCompany = second.player.company.id;
    expect((await trade(second, firstCompany, "buy", 1)).statusCode).toBe(200);
    expect((await trade(third, firstCompany, "buy", 1)).statusCode).toBe(200);
    expect((await trade(first, secondCompany, "buy", 1)).statusCode).toBe(200);
    expect((await trade(third, secondCompany, "buy", 1)).statusCode).toBe(200);

    const closedMeeting = (
      await hostPost("/shareholder-meetings/launch", {
        companyId: firstCompany,
        challengeTemplateId: "allsang",
        idempotencyKey: "order-closed-meeting",
      })
    ).json<HostShareholderMeeting>();
    const closed = await hostPost(
      `/shareholder-meetings/${closedMeeting.id}/close`,
      { idempotencyKey: "order-close" },
    );
    expect(closed.statusCode).toBe(200);
    const openMeeting = (
      await hostPost("/shareholder-meetings/launch", {
        companyId: secondCompany,
        challengeTemplateId: "fragasport",
        idempotencyKey: "order-open-meeting",
      })
    ).json<HostShareholderMeeting>();

    const expected = [openMeeting.id, closedMeeting.id];
    expect(
      (await publicSnapshot()).shareholderMeetings.map(({ id }) => id),
    ).toEqual(expected);
    expect(
      (await hostSnapshot()).shareholderMeetings.map(({ id }) => id),
    ).toEqual(expected);
    expect(
      (await playerSnapshot(first)).shareholderMeetings.map(({ id }) => id),
    ).toEqual(expected);
  });

  it("migrates a v9 database and enforces shareholder snapshot and vote constraints", () => {
    const directory = mkdtempSync(join(tmpdir(), "nyarsborsen-meetings-"));
    const path = join(directory, "party.sqlite");
    const time = "2026-12-31T18:00:00.000Z";
    try {
      {
        using legacy = new DatabaseSync(path, {
          enableForeignKeyConstraints: true,
        });
        for (const migration of migrations) {
          if (migration.version > 9) break;
          legacy.exec(migration.sql);
        }
        legacy.exec("PRAGMA user_version = 9");
        legacy
          .prepare(
            "INSERT INTO parties (id, join_code, name, state, roster_locked, rules_json, revision, created_at) VALUES (?, ?, ?, 'open', 1, '{}', 1, ?)",
          )
          .run("legacy-party", "LEGACY", "Frostbörsen", time);
        legacy
          .prepare(
            "INSERT INTO participants (party_id, id, name, name_key, joined_at) VALUES (?, ?, ?, ?, ?)",
          )
          .run("legacy-party", "p1", "Snöflingan", "snöflingan", time);
        legacy
          .prepare(
            "INSERT INTO companies (party_id, id, owner_id, name, name_key, initial_quote, quote, quote_revision) VALUES (?, ?, ?, ?, ?, 10000, 10000, 0)",
          )
          .run("legacy-party", "c1", "p1", "Flinga AB", "flinga ab");
        legacy
          .prepare(
            "INSERT INTO price_points (party_id, company_id, revision, quote, created_at) VALUES (?, ?, 0, 10000, ?)",
          )
          .run("legacy-party", "c1", time);
        legacy.close();
      }

      using migrated = openDatabase(path);
      expect(migrated.prepare("PRAGMA user_version").get()?.user_version).toBe(
        migrations.length,
      );
      expect(migrated.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(
        migrated.prepare("PRAGMA integrity_check").get()?.integrity_check,
      ).toBe("ok");
      expect(
        migrated
          .prepare("SELECT name FROM companies WHERE party_id = ?")
          .get("legacy-party"),
      ).toEqual({ name: "Flinga AB" });

      const insertMeeting = migrated.prepare(
        `INSERT INTO shareholder_meetings (
           party_id, id, company_id, challenge_template_id, title, description,
           state, revision, launch_key, launch_request_json, launch_reason, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)`,
      );
      insertMeeting.run(
        "legacy-party",
        "meeting-1",
        "c1",
        "allsang",
        "Frivillig allsång",
        "Frivillig och alkoholfri.",
        2,
        "meeting-key",
        '{"companyId":"c1","challengeTemplateId":"allsang"}',
        "Aktieägarstämma öppnad.",
        time,
      );
      expect(() =>
        insertMeeting.run(
          "legacy-party",
          "meeting-bad",
          "c1",
          "unsafe",
          "Titel",
          "Beskrivning",
          3,
          "meeting-key-2",
          "{}",
          "Test.",
          time,
        ),
      ).toThrow(/CHECK/);
      expect(() =>
        insertMeeting.run(
          "legacy-party",
          "meeting-2",
          "c1",
          "allsang",
          "Titel",
          "Beskrivning",
          2,
          "meeting-key-2",
          "{}",
          "Test.",
          time,
        ),
      ).toThrow(/UNIQUE/);

      const insertHolder = migrated.prepare(
        `INSERT INTO shareholder_meeting_holders (
           party_id, meeting_id, participant_id, quantity
         ) VALUES (?, ?, ?, ?)`,
      );
      insertHolder.run("legacy-party", "meeting-1", "p1", 3);
      expect(() =>
        insertHolder.run("legacy-party", "meeting-1", "p1", 0),
      ).toThrow(/CHECK|UNIQUE/);
      expect(() =>
        insertHolder.run("legacy-party", "missing-meeting", "p1", 1),
      ).toThrow(/FOREIGN KEY/);
      expect(() =>
        migrated
          .prepare(
            "UPDATE shareholder_meeting_holders SET quantity = 4 WHERE party_id = 'legacy-party' AND meeting_id = 'meeting-1'",
          )
          .run(),
      ).toThrow(/immutable/);
      migrated
        .prepare(
          "INSERT INTO participants (party_id, id, name, name_key, joined_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run("legacy-party", "p2", "Norrskenet", "norrskenet", time);
      insertHolder.run("legacy-party", "meeting-1", "p2", 1);

      migrated
        .prepare(
          `INSERT INTO shareholder_meeting_votes (
             party_id, meeting_id, participant_id, choice, vote_key,
             request_json, revision, created_at
           ) VALUES (?, ?, ?, 'yes', ?, ?, ?, ?)`,
        )
        .run(
          "legacy-party",
          "meeting-1",
          "p1",
          "vote-key",
          '{"choice":"yes"}',
          3,
          time,
        );
      expect(() =>
        migrated
          .prepare(
            `INSERT INTO shareholder_meeting_votes (
               party_id, meeting_id, participant_id, choice, vote_key,
               request_json, revision, created_at
             ) VALUES (?, ?, ?, 'no', ?, ?, ?, ?)`,
          )
          .run(
            "legacy-party",
            "meeting-1",
            "p1",
            "vote-key-2",
            '{"choice":"no"}',
            4,
            time,
          ),
      ).toThrow(/UNIQUE/);
      expect(() =>
        migrated
          .prepare(
            "UPDATE shareholder_meeting_votes SET choice = 'no' WHERE party_id = 'legacy-party' AND meeting_id = 'meeting-1'",
          )
          .run(),
      ).toThrow(/immutable/);
      migrated
        .prepare(
          `UPDATE shareholder_meetings SET
             state = 'closed', finalized_at = ?, finalized_revision = ?,
             finalize_action = 'closed', finalize_reason = 'Avslutad.',
             finalize_key = 'close-key', finalize_request_json = '{}',
             result_json = ?
           WHERE party_id = 'legacy-party' AND id = 'meeting-1'`,
        )
        .run(
          time,
          4,
          JSON.stringify({
            yes: 1,
            no: 0,
            abstain: 0,
            totalVotes: 1,
            eligibleCount: 2,
            approved: true,
          }),
        );
      expect(() =>
        migrated
          .prepare(
            `INSERT INTO shareholder_meeting_votes (
               party_id, meeting_id, participant_id, choice, vote_key,
               request_json, revision, created_at
             ) VALUES (?, ?, ?, 'no', ?, ?, ?, ?)`,
          )
          .run(
            "legacy-party",
            "meeting-1",
            "p2",
            "closed-vote-key",
            '{"choice":"no"}',
            5,
            time,
          ),
      ).toThrow(/not open/);
      expect(() =>
        migrated
          .prepare(
            "DELETE FROM shareholder_meetings WHERE party_id = 'legacy-party' AND id = 'meeting-1'",
          )
          .run(),
      ).toThrow(/preserved/);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
