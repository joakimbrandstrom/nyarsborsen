import { DEFAULT_MARKET_RULES } from "@nyarsborsen/shared";
import type {
  LobbyHost,
  LobbyPlayer,
  PublicParty,
} from "@nyarsborsen/shared/lobby";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";
import { configureMarketRules } from "../src/market/rules.js";

const endpoint = "/api/parties";
const hostSecret = "fictional-host-test-credential";
const publicBaseUrl = "http://192.0.2.10:3000";
const supportConfig = { hostSecret, publicBaseUrl };
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe("party lobby HTTP contracts", () => {
  let app: ReturnType<typeof createApp>;
  let directory: string;
  let databasePath: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "nyarsborsen-lobby-"));
    databasePath = join(directory, "lobby.sqlite");
    app = createApp(undefined, openDatabase(databasePath), supportConfig);
  });

  afterEach(async () => {
    try {
      await app.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  async function createParty(name: string, overrideBaseUrl?: string) {
    const response = await app.inject({
      method: "POST",
      url: endpoint,
      payload: { name, hostSecret, publicBaseUrl: overrideBaseUrl },
    });
    expect(response.statusCode).toBe(201);
    return response.json<LobbyHost & { token: string }>();
  }

  function joinRequest(joinCode: string, name: string, companyName: string) {
    return app.inject({
      method: "POST",
      url: `${endpoint}/join`,
      payload: { joinCode, name, companyName },
    });
  }

  async function joinParty(
    joinCode: string,
    name: string,
    companyName: string,
  ) {
    const response = await joinRequest(joinCode, name, companyName);
    expect(response.statusCode).toBe(201);
    return response.json<LobbyPlayer & { token: string }>();
  }

  it("uses the configured LAN URL for QR joins and gives manual joins a separate identity", async () => {
    const origin = "http://192.0.2.20:3200";
    const host = await createParty("Vinterbörsen", origin);
    const sessionPath = `${endpoint}/${host.party.id}`;
    const joinUrl = new URL(host.party.joinUrl);

    expect(joinUrl.origin).toBe(origin);
    expect(joinUrl.pathname).toBe("/play");
    expect(joinUrl.search).toBe(`?code=${host.party.joinCode}`);
    const qr = await app.inject(`${sessionPath}/join-qr`);
    expect(qr.statusCode).toBe(200);
    expect(qr.headers["content-type"]).toBe("image/png");
    expect([...qr.rawPayload.subarray(0, 8)]).toEqual([
      137, 80, 78, 71, 13, 10, 26, 10,
    ]);

    const first = await joinParty(
      joinUrl.searchParams.get("code") ?? "",
      "Snöstjärnan",
      "Iskristall AB",
    );
    const second = await joinParty(
      ` ${host.party.joinCode.toLowerCase()} `,
      "Gnistret",
      "Grankotte AB",
    );

    expect(first.party.id).toBe(host.party.id);
    expect(second.party.id).toBe(host.party.id);
    expect(first.player.id).not.toBe(second.player.id);
    expect(first.token).toMatch(/^[a-zA-Z0-9_-]{43}$/);
    expect(second.token).not.toBe(first.token);
    expect(second.player.company.quote).toBe(10_000);

    const playerView = await app.inject({
      url: `${sessionPath}/player`,
      headers: auth(first.token),
    });
    expect(playerView.statusCode).toBe(200);
    expect(playerView.json<LobbyPlayer>().player).toEqual(first.player);
    expect(playerView.body).not.toContain(second.player.id);
    expect(playerView.body).not.toContain(second.token);
    expect(
      playerView
        .json<LobbyPlayer>()
        .party.companies.map(({ ceoName }) => ceoName),
    ).toEqual(expect.arrayContaining([first.player.name, second.player.name]));

    const publicView = await app.inject(`${sessionPath}/public`);
    expect(publicView.statusCode).toBe(200);
    expect(publicView.headers["cache-control"]).toBe("no-store");
    const party = publicView.json<PublicParty>();
    expect(party.companies).toEqual(
      expect.arrayContaining([first.player.company, second.player.company]),
    );
    expect(party.companies.map(({ ceoName }) => ceoName)).toEqual(
      expect.arrayContaining([first.player.name, second.player.name]),
    );
    expect(party).not.toHaveProperty("participants");
    for (const privateValue of [
      first.player.id,
      first.token,
      second.player.id,
      second.token,
      host.token,
      hostSecret,
    ]) {
      expect(publicView.body).not.toContain(privateValue);
    }
  });

  it("keeps host and player sessions scoped to the role and party", async () => {
    const firstHost = await createParty("Frostbörsen");
    const secondHost = await createParty("Gnistbörsen");
    const firstPlayer = await joinParty(
      firstHost.party.joinCode,
      "Froststjärnan",
      "Frost AB",
    );
    const first = `${endpoint}/${firstHost.party.id}`;
    const second = `${endpoint}/${secondHost.party.id}`;

    const hostView = await app.inject({
      url: `${first}/host`,
      headers: auth(firstHost.token),
    });
    expect(hostView.statusCode).toBe(200);
    expect(hostView.json<LobbyHost>().participants).toEqual([
      {
        id: firstPlayer.player.id,
        name: firstPlayer.player.name,
        companyName: firstPlayer.player.company.name,
      },
    ]);
    expect(hostView.body).not.toContain(firstPlayer.token);
    expect(hostView.body).not.toContain(hostSecret);

    const attempts = [
      { url: `${first}/host`, token: firstPlayer.token, status: 403 },
      { url: `${first}/player`, token: firstHost.token, status: 403 },
      { url: `${first}/player`, token: firstHost.party.joinCode, status: 401 },
      { url: `${second}/player`, token: firstPlayer.token, status: 401 },
      { url: `${second}/host`, token: firstHost.token, status: 401 },
    ];
    for (const { url, token, status } of attempts) {
      const response = await app.inject({ url, headers: auth(token) });
      expect(response.statusCode).toBe(status);
      expect(response.json()).not.toHaveProperty("party");
      expect(response.json()).not.toHaveProperty("token");
    }

    const playerLock = await app.inject({
      method: "POST",
      url: `${first}/roster`,
      headers: auth(firstPlayer.token),
      payload: { locked: true },
    });
    expect(playerLock.statusCode).toBe(403);
    const foreignRecovery = await app.inject({
      method: "POST",
      url: `${endpoint}/recover`,
      headers: auth(firstPlayer.token),
      payload: { joinCode: secondHost.party.joinCode },
    });
    expect(foreignRecovery.statusCode).toBe(401);

    const passwordAttempt = await app.inject({
      method: "POST",
      url: `${endpoint}/host-session`,
      payload: {
        joinCode: firstHost.party.joinCode,
        hostSecret: firstPlayer.token,
      },
    });
    expect(passwordAttempt.statusCode).toBe(401);
    expect(passwordAttempt.json()).not.toHaveProperty("token");

    const createAttempt = await app.inject({
      method: "POST",
      url: endpoint,
      payload: { name: "Skuggabörsen", hostSecret: firstHost.party.joinCode },
    });
    expect(createAttempt.statusCode).toBe(401);
    expect(createAttempt.json()).not.toHaveProperty("token");
  });

  it("rejects normalized duplicate names within a party and allows them in another party", async () => {
    const first = await createParty("Isbörsen");
    const second = await createParty("Norrbörsen");
    await joinParty(first.party.joinCode, "Snöflingan", "Flinga AB");

    const duplicatePlayer = await joinRequest(
      first.party.joinCode,
      "  SNO\u0308FLINGAN ",
      "Gnist AB",
    );
    expect(duplicatePlayer.statusCode).toBe(409);
    expect(duplicatePlayer.json()).toMatchObject({
      error: "participant_name_taken",
    });

    const duplicateCompany = await joinRequest(
      first.party.joinCode,
      "Norrskenet",
      "flinga  ab",
    );
    expect(duplicateCompany.statusCode).toBe(409);
    expect(duplicateCompany.json()).toMatchObject({
      error: "company_name_taken",
    });
    await joinParty(second.party.joinCode, "Snöflingan", "Flinga AB");
    await joinParty(first.party.joinCode, "Norrskenet", "Gnist AB");
  });

  it("blocks late joins during roster lock, allows recovery, and reopens registration", async () => {
    const host = await createParty("Polarbörsen");
    const player = await joinParty(host.party.joinCode, "Ismånen", "Ismåne AB");
    const roster = (locked: boolean) =>
      app.inject({
        method: "POST",
        url: `${endpoint}/${host.party.id}/roster`,
        headers: auth(host.token),
        payload: { locked },
      });

    const locked = await roster(true);
    expect(locked.statusCode).toBe(200);
    expect(locked.json<LobbyHost>().party.rosterLocked).toBe(true);
    const retry = await roster(true);
    expect(retry.statusCode).toBe(200);
    expect(retry.json<LobbyHost>().party.revision).toBe(
      locked.json<LobbyHost>().party.revision,
    );

    const lateJoin = await joinRequest(host.party.joinCode, "Nyis", "Nyis AB");
    expect(lateJoin.statusCode).toBe(409);
    expect(lateJoin.json()).toMatchObject({ error: "registration_closed" });
    const recovery = await app.inject({
      method: "POST",
      url: `${endpoint}/recover`,
      headers: auth(player.token),
      payload: { joinCode: host.party.joinCode },
    });
    expect(recovery.statusCode).toBe(200);
    expect(recovery.json<LobbyPlayer>().player).toEqual(player.player);

    const reopened = await roster(false);
    expect(reopened.statusCode).toBe(200);
    expect(reopened.json<LobbyHost>().party.rosterLocked).toBe(false);
    await joinParty(host.party.joinCode, "Nyis", "Nyis AB");

    app.db
      ?.prepare("UPDATE parties SET state = 'open' WHERE id = ?")
      .run(host.party.id);
    const openMarketJoin = await joinRequest(
      host.party.joinCode,
      "Nysnö",
      "Nysnö AB",
    );
    expect(openMarketJoin.statusCode).toBe(409);
    expect(openMarketJoin.json()).toMatchObject({
      error: "registration_closed",
    });
    expect((await roster(false)).statusCode).toBe(409);
  });

  it("initializes late lobby signups using the party's saved market rules", async () => {
    const host = await createParty("Vintermarknaden");
    const db = app.db;
    if (!db) throw new Error("Missing test database");
    const rules = {
      ...DEFAULT_MARKET_RULES,
      initialQuote: 12_345,
      initialCash: 750_000,
    };
    configureMarketRules(db, host.party.id, rules);

    const player = await joinParty(
      host.party.joinCode,
      "Snöslända",
      "Snöslända AB",
    );
    expect(player.party.marketRules).toEqual(rules);
    expect(player.player.company).toMatchObject({
      initialQuote: rules.initialQuote,
      quote: rules.initialQuote,
      quoteRevision: 0,
    });
    const cash = db
      .prepare(
        "SELECT delta FROM cash_entries WHERE party_id = ? AND participant_id = ? AND kind = 'starting_cash'",
      )
      .get(host.party.id, player.player.id);
    expect(cash?.delta).toBe(rules.initialCash);
    const quote = db
      .prepare(
        "SELECT quote FROM price_points WHERE party_id = ? AND company_id = ? AND revision = 0",
      )
      .get(host.party.id, player.player.company.id);
    expect(quote?.quote).toBe(rules.initialQuote);
  });

  it("recovers both roles and roster state from a reopened database", async () => {
    const host = await createParty("Årsbörsen");
    expect(new URL(host.party.joinUrl).origin).toBe(publicBaseUrl);
    const player = await joinParty(
      host.party.joinCode,
      "Årsskiftet",
      "Skifte AB",
    );
    const locked = await app.inject({
      method: "POST",
      url: `${endpoint}/${host.party.id}/roster`,
      headers: auth(host.token),
      payload: { locked: true },
    });
    expect(locked.statusCode).toBe(200);

    await app.close();
    const db = openDatabase(databasePath);
    app = createApp(undefined, db, supportConfig);
    const sessionRows = db.prepare("SELECT token_hash FROM sessions").all();
    expect(sessionRows).toHaveLength(2);
    for (const { token_hash: tokenHash } of sessionRows) {
      expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(tokenHash).not.toBe(host.token);
      expect(tokenHash).not.toBe(player.token);
    }

    const hostView = await app.inject({
      url: `${endpoint}/${host.party.id}/host`,
      headers: auth(host.token),
    });
    expect(hostView.statusCode).toBe(200);
    expect(hostView.json<LobbyHost>().party).toEqual(
      locked.json<LobbyHost>().party,
    );
    const recovery = await app.inject({
      method: "POST",
      url: `${endpoint}/recover`,
      headers: auth(player.token),
      payload: { joinCode: host.party.joinCode },
    });
    expect(recovery.statusCode).toBe(200);
    expect(recovery.json<LobbyPlayer>().player).toEqual(player.player);

    const hostRecovery = await app.inject({
      method: "POST",
      url: `${endpoint}/host-session`,
      payload: { joinCode: host.party.joinCode, hostSecret },
    });
    expect(hostRecovery.statusCode).toBe(200);
    const recovered = hostRecovery.json<LobbyHost & { token: string }>();
    expect(recovered.token).toMatch(/^[a-zA-Z0-9_-]{43}$/);
    expect(recovered.token).not.toBe(host.token);
    expect(recovered.party.id).toBe(host.party.id);
  });

  it("throttles repeated unauthenticated join attempts", async () => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await joinRequest("ABC234", "Frost", "Frost AB");
      expect(response.statusCode).toBe(404);
    }

    const limited = await app.inject({
      method: "POST",
      url: `${endpoint}/%6Aoin`,
      payload: {
        joinCode: "ABC234",
        name: "Frost",
        companyName: "Frost AB",
      },
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toBeDefined();
    expect(limited.json()).toMatchObject({ error: "rate_limited" });
  });

  it("applies the strict recovery limit to unauthenticated requests", async () => {
    const host = await createParty("Återbörsen");
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await app.inject({
        method: "POST",
        url: `${endpoint}/recover`,
        payload: { joinCode: host.party.joinCode },
      });
      expect(response.statusCode).toBe(401);
    }

    const limited = await app.inject({
      method: "POST",
      url: `${endpoint}/recover`,
      payload: { joinCode: host.party.joinCode },
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: "rate_limited" });
  });

  it("throttles repeated mutation commands even when they are unauthorized", async () => {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const response = await app.inject({
        method: "POST",
        url: `${endpoint}/unknown-party/market/status`,
        payload: {},
      });
      expect(response.statusCode).toBe(401);
    }

    const limited = await app.inject({
      method: "POST",
      url: `${endpoint}/unknown-party/market/status`,
      payload: {},
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: "rate_limited" });
  });

  it("restores a consistent party from a SQLite online backup", async () => {
    const host = await createParty("Backupbörsen");
    const player = await joinParty(
      host.party.joinCode,
      "Snöfall",
      "Snöfall AB",
    );
    const seller = await joinParty(
      host.party.joinCode,
      "Norrsken",
      "Norrsken AB",
    );
    const base = `${endpoint}/${host.party.id}`;
    const opened = await app.inject({
      method: "POST",
      url: `${base}/market/status`,
      headers: auth(host.token),
      payload: { state: "open", idempotencyKey: "backup-open" },
    });
    expect(opened.statusCode).toBe(200);
    const trade = await app.inject({
      method: "POST",
      url: `${base}/trades`,
      headers: auth(player.token),
      payload: {
        companyId: seller.player.company.id,
        side: "buy",
        quantity: 1,
        expectedQuote: seller.player.company.quote,
        expectedQuoteRevision: seller.player.company.quoteRevision,
        idempotencyKey: "backup-trade",
      },
    });
    expect(trade.statusCode).toBe(200);
    const before = await app.inject({
      url: `${base}/snapshot/public`,
    });
    const beforePortfolio = await app.inject({
      url: `${base}/portfolio`,
      headers: auth(player.token),
    });
    const beforeHost = await app.inject({
      url: `${base}/host`,
      headers: auth(host.token),
    });
    const backupPath = join(directory, "backup.sqlite");
    const escapedPath = backupPath.replaceAll("'", "''");
    app.db?.exec(`VACUUM INTO '${escapedPath}'`);

    await app.close();
    app = createApp(undefined, openDatabase(backupPath), supportConfig);
    const restoredSnapshot = await app.inject({
      url: `${base}/snapshot/public`,
    });
    const restoredPortfolio = await app.inject({
      url: `${base}/portfolio`,
      headers: auth(player.token),
    });
    const restoredHost = await app.inject({
      url: `${base}/host`,
      headers: auth(host.token),
    });

    expect(restoredSnapshot.statusCode).toBe(200);
    expect(restoredSnapshot.json()).toEqual(before.json());
    expect(restoredPortfolio.statusCode).toBe(200);
    expect(restoredPortfolio.json()).toEqual(beforePortfolio.json());
    expect(restoredHost.statusCode).toBe(200);
    expect(restoredHost.json<LobbyHost>().party).toEqual(
      beforeHost.json<LobbyHost>().party,
    );
  });

  it("resolves a join code publicly to only the party id", async () => {
    const host = await createParty("Vinterbörsen");
    await joinParty(host.party.joinCode, "Snöstjärnan", "Iskristall AB");

    const resolved = await app.inject(
      `${endpoint}/by-code/${host.party.joinCode.toLowerCase()}`,
    );
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json()).toEqual({ id: host.party.id });
    expect(resolved.body).not.toContain("Vinterbörsen");

    // Lookups stay compatible with normal joins for the same code.
    const joined = await joinParty(
      host.party.joinCode,
      "Gnistret",
      "Grankotte AB",
    );
    expect(joined.party.id).toBe(host.party.id);

    const unknown = await app.inject(`${endpoint}/by-code/AAAAAA`);
    expect(unknown.statusCode).toBe(404);

    const invalid = await app.inject(`${endpoint}/by-code/xx`);
    expect(invalid.statusCode).toBe(400);
  });
});
