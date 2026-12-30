import { DEFAULT_MARKET_RULES, type MarketRules } from "@nyarsborsen/shared";
import type {
  DividendPreview,
  HostDividend,
} from "@nyarsborsen/shared/dividends";
import type { HostSnapshot, PublicSnapshot } from "@nyarsborsen/shared/live";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";

const endpoint = "/api/parties";
const hostSecret = "fictional-dividend-host-credential";
const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const enabledRules: MarketRules = {
  ...DEFAULT_MARKET_RULES,
  dividendsEnabled: true,
};

describe("virtual dividends through HTTP", () => {
  let db: ReturnType<typeof openDatabase>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    app = createApp(undefined, db, { hostSecret });
  });

  afterEach(async () => {
    await app.close();
  });

  async function setup(rules: MarketRules = enabledRules) {
    const created = await app.inject({
      method: "POST",
      url: endpoint,
      payload: { name: "Utdelningsbörsen", hostSecret },
    });
    expect(created.statusCode).toBe(201);
    const host = created.json<LobbyHost & { token: string }>();
    const partyPath = `${endpoint}/${host.party.id}`;

    async function join(name: string, companyName: string) {
      const response = await app.inject({
        method: "POST",
        url: `${endpoint}/join`,
        payload: { joinCode: host.party.joinCode, name, companyName },
      });
      expect(response.statusCode).toBe(201);
      return response.json<LobbyPlayer & { token: string }>();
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

    async function playerSnapshot(player: LobbyPlayer & { token: string }) {
      const response = await app.inject({
        url: `${partyPath}/snapshot/player`,
        headers: auth(player.token),
      });
      expect(response.statusCode).toBe(200);
      return response.json<{
        portfolio: {
          cash: number;
          holdings: { companyId: string; quantity: number }[];
        };
        dividendCredits: {
          dividendId: string;
          companyId: string;
          quantity: number;
          amountPerShare: number;
          amount: number;
        }[];
      }>();
    }

    let tradeSequence = 0;
    async function trade(
      player: LobbyPlayer & { token: string },
      companyId: string,
      side: "buy" | "sell",
      quantity: number,
      quoteRevision = 0,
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
          expectedQuoteRevision: quoteRevision,
          idempotencyKey: `trade-${tradeSequence}`,
        },
      });
    }

    const configured = await hostPost("/market/rules", rules);
    expect(configured.statusCode).toBe(200);
    const locked = await hostPost("/roster", { locked: true });
    expect(locked.statusCode).toBe(200);
    const opened = await hostPost("/market/status", {
      state: "open",
      idempotencyKey: "dividend-open",
    });
    expect(opened.statusCode).toBe(200);
    const dividendCompanyId = first.player.company.id;
    return {
      host,
      first,
      second,
      third,
      fourth,
      partyPath,
      dividendCompanyId,
      hostPost,
      publicSnapshot,
      hostSnapshot,
      playerSnapshot,
      trade,
    };
  }

  it("keeps dividends disabled and MVP behavior unchanged by default", async () => {
    const {
      host,
      dividendCompanyId,
      partyPath,
      hostPost,
      publicSnapshot,
      hostSnapshot,
      playerSnapshot,
      third,
      trade,
    } = await setup(DEFAULT_MARKET_RULES);
    expect((await publicSnapshot()).party.marketRules.dividendsEnabled).toBe(
      false,
    );
    expect((await trade(third, dividendCompanyId, "buy", 2)).statusCode).toBe(
      200,
    );
    const preview = await hostPost("/market/dividends/preview", {
      companyId: dividendCompanyId,
      amountPerShare: 250,
    });
    expect(preview.statusCode).toBe(409);
    expect(preview.json()).toMatchObject({ error: "dividends_disabled" });
    const announce = await hostPost("/market/dividends/announce", {
      companyId: dividendCompanyId,
      amountPerShare: 250,
      idempotencyKey: "disabled-dividend",
    });
    expect(announce.statusCode).toBe(409);
    expect(announce.json()).toMatchObject({ error: "dividends_disabled" });
    const disabledSettle = await app.inject({
      method: "POST",
      url: `${partyPath}/market/dividends/missing/settle`,
      headers: auth(host.token),
      payload: { idempotencyKey: "disabled-settle" },
    });
    expect(disabledSettle.statusCode).toBe(409);
    expect(disabledSettle.json()).toMatchObject({
      error: "dividends_disabled",
    });
    expect((await publicSnapshot()).announcedDividends).toEqual([]);
    expect((await hostSnapshot()).dividends).toEqual([]);
    expect((await playerSnapshot(third)).dividendCredits).toEqual([]);
    expect((await playerSnapshot(third)).portfolio.cash).toBe(980_000);
  });

  it("snapshots the record date, ignores late trades and credits each holder once", async () => {
    const {
      second,
      third,
      fourth,
      dividendCompanyId,
      hostPost,
      publicSnapshot,
      hostSnapshot,
      playerSnapshot,
      trade,
    } = await setup();

    expect((await trade(second, dividendCompanyId, "buy", 7)).statusCode).toBe(
      200,
    );
    expect((await trade(third, dividendCompanyId, "buy", 3)).statusCode).toBe(
      200,
    );

    const previewResponse = await hostPost("/market/dividends/preview", {
      companyId: dividendCompanyId,
      amountPerShare: 250,
    });
    expect(previewResponse.statusCode).toBe(200);
    const preview = previewResponse.json<DividendPreview>();
    expect(preview).toMatchObject({
      companyId: dividendCompanyId,
      companyName: "Flinga AB",
      amountPerShare: 250,
      totalQuantity: "10",
      totalAmount: "2500",
    });
    expect(
      preview.holders.map(({ participantName, quantity, amount }) => ({
        participantName,
        quantity,
        amount,
      })),
    ).toEqual(
      expect.arrayContaining([
        { participantName: "Norrskenet", quantity: 7, amount: 1_750 },
        { participantName: "Gnistan", quantity: 3, amount: 750 },
      ]),
    );

    const announcePayload = {
      companyId: dividendCompanyId,
      amountPerShare: 250,
      expectedRevision: preview.revision,
      idempotencyKey: "announce-dividend",
    };
    const announcedResponse = await hostPost(
      "/market/dividends/announce",
      announcePayload,
    );
    expect(announcedResponse.statusCode).toBe(200);
    const announced = announcedResponse.json<HostDividend>();
    expect(announced).toMatchObject({
      companyId: dividendCompanyId,
      amountPerShare: 250,
      state: "announced",
      settledAt: null,
      totalQuantity: "10",
      totalAmount: "2500",
    });
    expect(
      announced.holders.map(({ quantity, amount }) => ({ quantity, amount })),
    ).toEqual(
      expect.arrayContaining([
        { quantity: 7, amount: 1_750 },
        { quantity: 3, amount: 750 },
      ]),
    );

    // Late trades after the announcement must not alter the record snapshot.
    expect((await trade(second, dividendCompanyId, "buy", 2)).statusCode).toBe(
      200,
    );
    expect((await trade(third, dividendCompanyId, "sell", 3)).statusCode).toBe(
      200,
    );
    expect((await trade(fourth, dividendCompanyId, "buy", 5)).statusCode).toBe(
      200,
    );

    const replayedAnnounce = await hostPost(
      "/market/dividends/announce",
      announcePayload,
    );
    expect(replayedAnnounce.statusCode).toBe(200);
    expect(replayedAnnounce.json()).toEqual(announced);
    const conflictingAnnounce = await hostPost("/market/dividends/announce", {
      ...announcePayload,
      amountPerShare: 300,
    });
    expect(conflictingAnnounce.statusCode).toBe(409);
    expect(conflictingAnnounce.json()).toMatchObject({
      error: "request_conflict",
    });

    const publicBeforeSettle = await publicSnapshot();
    expect(publicBeforeSettle.announcedDividends).toEqual([
      expect.objectContaining({
        id: announced.id,
        companyId: dividendCompanyId,
        amountPerShare: 250,
        state: "announced",
      }),
    ]);
    expect(publicBeforeSettle.announcedDividends[0]).not.toHaveProperty(
      "holders",
    );
    expect(
      publicBeforeSettle.news.some(({ kind }) => kind === "dividend"),
    ).toBe(false);
    expect((await playerSnapshot(second)).dividendCredits).toEqual([]);

    const settlePayload = { idempotencyKey: "settle-dividend" };
    const settledResponse = await hostPost(
      `/market/dividends/${announced.id}/settle`,
      settlePayload,
    );
    expect(settledResponse.statusCode).toBe(200);
    const settled = settledResponse.json<HostDividend>();
    expect(settled).toMatchObject({
      id: announced.id,
      state: "settled",
      totalQuantity: "10",
      totalAmount: "2500",
    });
    expect(settled.settledAt).toEqual(expect.any(String));
    expect(settled.settledRevision).toBeGreaterThan(announced.revision);

    const secondPortfolio = await playerSnapshot(second);
    expect(secondPortfolio.portfolio.cash).toBe(911_750);
    expect(secondPortfolio.dividendCredits).toEqual([
      expect.objectContaining({
        dividendId: announced.id,
        companyId: dividendCompanyId,
        companyName: "Flinga AB",
        quantity: 7,
        amountPerShare: 250,
        amount: 1_750,
      }),
    ]);
    const thirdPortfolio = await playerSnapshot(third);
    expect(thirdPortfolio.portfolio.cash).toBe(1_000_750);
    expect(thirdPortfolio.dividendCredits).toEqual([
      expect.objectContaining({
        quantity: 3,
        amount: 750,
      }),
    ]);
    const fourthPortfolio = await playerSnapshot(fourth);
    expect(fourthPortfolio.portfolio.cash).toBe(950_000);
    expect(fourthPortfolio.dividendCredits).toEqual([]);

    const ledger = db
      .prepare(
        `SELECT participant_id AS participantId, kind, delta, dividend_id AS dividendId
         FROM cash_entries WHERE party_id = ? AND kind = 'dividend'
         ORDER BY delta`,
      )
      .all((await publicSnapshot()).party.id) as {
      participantId: string;
      kind: string;
      delta: number;
      dividendId: string;
    }[];
    expect(ledger).toEqual([
      {
        participantId: third.player.id,
        kind: "dividend",
        delta: 750,
        dividendId: announced.id,
      },
      {
        participantId: second.player.id,
        kind: "dividend",
        delta: 1_750,
        dividendId: announced.id,
      },
    ]);

    const afterSettle = await publicSnapshot();
    expect(afterSettle.announcedDividends).toEqual([]);
    expect(afterSettle.news[0]).toMatchObject({
      id: announced.id,
      revision: settled.settledRevision,
      kind: "dividend",
      reason:
        "Virtuell utdelning från Flinga AB: 2,50 virtuella SEK per aktie.",
      changes: [],
    });
    expect(
      (await hostSnapshot()).dividends.find(({ id }) => id === announced.id),
    ).toMatchObject({ state: "settled", totalAmount: "2500" });

    // Repeated settlement is harmless and does not create duplicate credits.
    const replay = await hostPost(
      `/market/dividends/${announced.id}/settle`,
      settlePayload,
    );
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(settled);
    const differentKeyReplay = await hostPost(
      `/market/dividends/${announced.id}/settle`,
      { idempotencyKey: "another-settle-key" },
    );
    expect(differentKeyReplay.statusCode).toBe(200);
    expect(differentKeyReplay.json()).toEqual(settled);
    const revisionAfterReplay = (await publicSnapshot()).party.revision;
    const entriesAfterReplay = db
      .prepare(
        "SELECT COUNT(*) AS count FROM cash_entries WHERE party_id = ? AND kind = 'dividend'",
      )
      .get((await publicSnapshot()).party.id) as { count: number };
    expect(entriesAfterReplay.count).toBe(2);
    expect(revisionAfterReplay).toBe(settled.settledRevision);
    expect((await playerSnapshot(second)).portfolio.cash).toBe(911_750);
  });

  it("validates access, inputs and rolls back a failed settlement atomically", async () => {
    const {
      host,
      second,
      third,
      dividendCompanyId,
      partyPath,
      hostPost,
      hostSnapshot,
      trade,
    } = await setup();

    expect((await trade(second, dividendCompanyId, "buy", 2)).statusCode).toBe(
      200,
    );

    for (const amountPerShare of [0, -1, 1.5, "250"]) {
      const response = await hostPost("/market/dividends/preview", {
        companyId: dividendCompanyId,
        amountPerShare,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: "invalid_dividend" });
    }
    expect(
      (
        await hostPost("/market/dividends/preview", {
          companyId: "missing-company",
          amountPerShare: 250,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await hostPost("/market/dividends/announce", {
          companyId: dividendCompanyId,
          amountPerShare: Number.MAX_SAFE_INTEGER,
          idempotencyKey: "overflow-dividend",
        })
      ).statusCode,
    ).toBe(409);

    const preview = await app.inject({
      method: "POST",
      url: `${partyPath}/market/dividends/preview`,
      headers: auth(third.token),
      payload: { companyId: dividendCompanyId, amountPerShare: 250 },
    });
    expect(preview.statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${partyPath}/market/dividends/preview`,
          payload: { companyId: dividendCompanyId, amountPerShare: 250 },
        })
      ).statusCode,
    ).toBe(401);

    const announced = (
      await hostPost("/market/dividends/announce", {
        companyId: dividendCompanyId,
        amountPerShare: 250,
        idempotencyKey: "atomic-dividend",
      })
    ).json<HostDividend>();
    const before = await hostSnapshot();
    db.exec(`
      CREATE TRIGGER reject_test_dividend_entry BEFORE INSERT ON cash_entries
      WHEN NEW.kind = 'dividend'
      BEGIN
        SELECT RAISE(ABORT, 'test dividend ledger write failed');
      END;
    `);
    const failed = await hostPost(`/market/dividends/${announced.id}/settle`, {
      idempotencyKey: "atomic-settle",
    });
    expect(failed.statusCode).toBe(500);
    const afterFailure = await hostSnapshot();
    expect(afterFailure.party.revision).toBe(before.party.revision);
    expect(
      afterFailure.dividends.find(({ id }) => id === announced.id)?.state,
    ).toBe("announced");
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM cash_entries WHERE party_id = ? AND kind = 'dividend'",
        )
        .get(host.party.id)?.count,
    ).toBe(0);

    db.exec("DROP TRIGGER reject_test_dividend_entry");
    const settled = await hostPost(`/market/dividends/${announced.id}/settle`, {
      idempotencyKey: "atomic-settle",
    });
    expect(settled.statusCode).toBe(200);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM cash_entries WHERE party_id = ? AND kind = 'dividend'",
        )
        .get(host.party.id)?.count,
    ).toBe(1);
  });

  it("closes only after pending dividends settle and refuses dividends after close", async () => {
    const { host, second, dividendCompanyId, hostPost, publicSnapshot, trade } =
      await setup();
    expect((await trade(second, dividendCompanyId, "buy", 2)).statusCode).toBe(
      200,
    );
    const announced = (
      await hostPost("/market/dividends/announce", {
        companyId: dividendCompanyId,
        amountPerShare: 100,
        idempotencyKey: "close-dividend",
      })
    ).json<HostDividend>();

    const revision = (await publicSnapshot()).party.revision;
    const blockedClose = await hostPost("/market/close", {
      expectedRevision: revision,
      idempotencyKey: "close-blocked",
    });
    expect(blockedClose.statusCode).toBe(409);
    expect(blockedClose.json()).toMatchObject({ error: "pending_dividends" });

    expect(
      (
        await hostPost(`/market/dividends/${announced.id}/settle`, {
          idempotencyKey: "close-settle",
        })
      ).statusCode,
    ).toBe(200);
    const closed = await hostPost("/market/close", {
      expectedRevision: (await publicSnapshot()).party.revision,
      idempotencyKey: "close-allowed",
    });
    expect(closed.statusCode).toBe(200);
    expect((await publicSnapshot()).party.state).toBe("closed");

    const previewAfterClose = await hostPost("/market/dividends/preview", {
      companyId: dividendCompanyId,
      amountPerShare: 100,
    });
    expect(previewAfterClose.statusCode).toBe(409);
    expect(previewAfterClose.json()).toMatchObject({ error: "market_closed" });
    const announceAfterClose = await hostPost("/market/dividends/announce", {
      companyId: dividendCompanyId,
      amountPerShare: 100,
      idempotencyKey: "after-close-dividend",
    });
    expect(announceAfterClose.statusCode).toBe(409);
    expect(announceAfterClose.json()).toMatchObject({ error: "market_closed" });

    const replayAfterClose = await hostPost(
      `/market/dividends/${announced.id}/settle`,
      { idempotencyKey: "close-settle" },
    );
    expect(replayAfterClose.statusCode).toBe(200);
    expect(replayAfterClose.json()).toMatchObject({ state: "settled" });
    expect(host.party.id).toBeTruthy();
  });

  it("rejects preview and announce when no holder is eligible", async () => {
    const { dividendCompanyId, hostPost, hostSnapshot } = await setup();
    const preview = await hostPost("/market/dividends/preview", {
      companyId: dividendCompanyId,
      amountPerShare: 250,
    });
    expect(preview.statusCode).toBe(409);
    expect(preview.json()).toMatchObject({ error: "no_holders" });
    const announce = await hostPost("/market/dividends/announce", {
      companyId: dividendCompanyId,
      amountPerShare: 250,
      idempotencyKey: "no-holders-dividend",
    });
    expect(announce.statusCode).toBe(409);
    expect(announce.json()).toMatchObject({ error: "no_holders" });
    expect((await hostSnapshot()).dividends).toEqual([]);
  });

  it("requires a fresh preview revision before announcing while replaying committed retries", async () => {
    const { dividendCompanyId, hostPost, publicSnapshot, trade, second } =
      await setup();
    expect((await trade(second, dividendCompanyId, "buy", 1)).statusCode).toBe(
      200,
    );
    const previewResponse = await hostPost("/market/dividends/preview", {
      companyId: dividendCompanyId,
      amountPerShare: 250,
    });
    expect(previewResponse.statusCode).toBe(200);
    const preview = previewResponse.json<DividendPreview>();

    expect((await trade(second, dividendCompanyId, "buy", 1)).statusCode).toBe(
      200,
    );
    const payload = {
      companyId: dividendCompanyId,
      amountPerShare: 250,
      expectedRevision: preview.revision,
      idempotencyKey: "stale-preview-dividend",
    };
    const stale = await hostPost("/market/dividends/announce", payload);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({
      error: "revision_conflict",
      message: "Börsläget har ändrats. Förhandsgranska utdelningen igen.",
    });

    const refreshed = await hostPost("/market/dividends/preview", {
      companyId: dividendCompanyId,
      amountPerShare: 250,
    });
    expect(refreshed.statusCode).toBe(200);
    const freshPayload = {
      ...payload,
      expectedRevision: refreshed.json<DividendPreview>().revision,
    };
    const announcedResponse = await hostPost(
      "/market/dividends/announce",
      freshPayload,
    );
    expect(announcedResponse.statusCode).toBe(200);
    const announced = announcedResponse.json<HostDividend>();

    expect((await trade(second, dividendCompanyId, "buy", 1)).statusCode).toBe(
      200,
    );
    const replay = await hostPost("/market/dividends/announce", freshPayload);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(announced);
    expect(
      (await publicSnapshot()).announcedDividends.map(({ id }) => id),
    ).toEqual([announced.id]);
  });

  it("defaults stored legacy rules without dividendsEnabled to disabled", async () => {
    const created = await app.inject({
      method: "POST",
      url: endpoint,
      payload: { name: "Äldre regler", hostSecret },
    });
    expect(created.statusCode).toBe(201);
    const host = created.json<LobbyHost & { token: string }>();
    const joined = await app.inject({
      method: "POST",
      url: `${endpoint}/join`,
      payload: {
        joinCode: host.party.joinCode,
        name: "Snöflingan",
        companyName: "Flinga AB",
      },
    });
    expect(joined.statusCode).toBe(201);
    const legacyRules = {
      initialQuote: DEFAULT_MARKET_RULES.initialQuote,
      initialCash: DEFAULT_MARKET_RULES.initialCash,
      floor: DEFAULT_MARKET_RULES.floor,
      minImpactBps: DEFAULT_MARKET_RULES.minImpactBps,
      maxImpactBps: DEFAULT_MARKET_RULES.maxImpactBps,
      lastPlacePenalty: DEFAULT_MARKET_RULES.lastPlacePenalty,
      impacts: DEFAULT_MARKET_RULES.impacts,
    };
    db.prepare("UPDATE parties SET rules_json = ? WHERE id = ?").run(
      JSON.stringify(legacyRules),
      host.party.id,
    );
    const partyPath = `${endpoint}/${host.party.id}`;
    const publicResponse = await app.inject(`${partyPath}/public`);
    expect(publicResponse.statusCode).toBe(200);
    expect(
      publicResponse.json<{ marketRules: { dividendsEnabled: boolean } }>()
        .marketRules.dividendsEnabled,
    ).toBe(false);
    const opened = await app.inject({
      method: "POST",
      url: `${partyPath}/market/status`,
      headers: auth(host.token),
      payload: { state: "open", idempotencyKey: "legacy-open" },
    });
    expect(opened.statusCode).toBe(200);
    const preview = await app.inject({
      method: "POST",
      url: `${partyPath}/market/dividends/preview`,
      headers: auth(host.token),
      payload: {
        companyId: joined.json<LobbyPlayer>().player.company.id,
        amountPerShare: 100,
      },
    });
    expect(preview.statusCode).toBe(409);
    expect(preview.json()).toMatchObject({ error: "dividends_disabled" });
  });
});
