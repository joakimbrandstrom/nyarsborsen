import type {
  HostSnapshot,
  PlayerSnapshot,
  PublicSnapshot,
} from "@nyarsborsen/shared/live";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import { toBuffer } from "qrcode";
import { beforeEach, afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";
import { validateSpotifyJamUrl } from "../src/music/store.js";

const endpoint = "/api/parties";
const hostSecret = "fictional-music-test-credential";
const auth = (token?: string) =>
  token ? { authorization: `Bearer ${token}` } : undefined;
const jamUrl =
  "https://open.spotify.com/socialsession/0123456789abcdef?si=fixture";
const replacementJamUrl =
  "https://open.spotify.com/socialsession/fedcba9876543210";

type Host = LobbyHost & { token: string };
type Player = LobbyPlayer & { token: string };

describe("party Spotify Jam panel", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    app = createApp(undefined, openDatabase(":memory:"), { hostSecret });
  });

  afterEach(async () => {
    await app.close();
  });

  const post = (path: string, payload: object, token?: string) =>
    app.inject({
      method: "POST",
      url: `${endpoint}${path}`,
      headers: auth(token),
      payload,
    });
  const get = (path: string, token?: string) =>
    app.inject({ url: `${endpoint}${path}`, headers: auth(token) });

  async function createParty(name = "Vinterbörsen") {
    const response = await post("", { name, hostSecret });
    expect(response.statusCode).toBe(201);
    return response.json<Host>();
  }

  async function joinParty(host: Host, name = "Snöflingan") {
    const response = await post("/join", {
      joinCode: host.party.joinCode,
      name,
      companyName: `${name} AB`,
    });
    expect(response.statusCode).toBe(201);
    return response.json<Player>();
  }

  function configure(host: Host, payload: unknown) {
    return post(`/${host.party.id}/music`, payload as object, host.token);
  }

  async function publicSnapshot(host: Host) {
    const response = await get(`/${host.party.id}/snapshot/public`);
    expect(response.statusCode).toBe(200);
    return response.json<PublicSnapshot>();
  }

  async function hostSnapshot(host: Host) {
    const response = await get(`/${host.party.id}/snapshot/host`, host.token);
    expect(response.statusCode).toBe(200);
    return response.json<HostSnapshot>();
  }

  async function playerSnapshot(host: Host, player: Player) {
    const response = await get(
      `/${host.party.id}/snapshot/player`,
      player.token,
    );
    expect(response.statusCode).toBe(200);
    return response.json<PlayerSnapshot>();
  }

  it("adds, replaces, hides, shows and removes a Jam invitation for the host", async () => {
    const host = await createParty();
    const player = await joinParty(host);
    const base = `${endpoint}/${host.party.id}`;

    expect(host.music).toEqual({ enabled: false, invitationUrl: null });
    expect(host.party.music).toBeNull();
    expect((await publicSnapshot(host)).party.music).toBeNull();
    expect((await playerSnapshot(host, player)).party.music).toBeNull();
    expect((await app.inject(`${base}/music-qr`)).statusCode).toBe(404);

    const added = await configure(host, {
      invitationUrl: jamUrl,
      enabled: true,
    });
    expect(added.statusCode).toBe(200);
    expect(added.json<LobbyHost>().music).toEqual({
      enabled: true,
      invitationUrl: jamUrl,
    });
    expect(added.json<LobbyHost>().party.music).toEqual({
      invitationUrl: jamUrl,
    });
    expect((await publicSnapshot(host)).party.music).toEqual({
      invitationUrl: jamUrl,
    });
    expect((await playerSnapshot(host, player)).party.music).toEqual({
      invitationUrl: jamUrl,
    });

    const qr = await app.inject(`${base}/music-qr`);
    expect(qr.statusCode).toBe(200);
    expect(qr.headers["content-type"]).toBe("image/png");
    expect(qr.headers["cache-control"]).toBe("no-store");
    expect([...qr.rawPayload.subarray(0, 8)]).toEqual([
      137, 80, 78, 71, 13, 10, 26, 10,
    ]);
    const expectedQr = await toBuffer(jamUrl, {
      width: 384,
      margin: 4,
      errorCorrectionLevel: "M",
    });
    expect(Buffer.compare(qr.rawPayload, expectedQr)).toBe(0);
    const versioned = await app.inject(
      `${base}/music-qr?u=${encodeURIComponent(jamUrl)}`,
    );
    expect(versioned.statusCode).toBe(200);
    expect(versioned.headers["cache-control"]).toBe("no-store");
    expect(Buffer.compare(qr.rawPayload, versioned.rawPayload)).toBe(0);
    const joinQr = await app.inject(`${base}/join-qr`);
    expect(joinQr.statusCode).toBe(200);
    expect(Buffer.compare(qr.rawPayload, joinQr.rawPayload)).not.toBe(0);
    expect(
      (await app.inject(`${endpoint}/unknown-party/music-qr`)).statusCode,
    ).toBe(404);

    const replaced = await configure(host, {
      invitationUrl: replacementJamUrl,
    });
    expect(replaced.statusCode).toBe(200);
    expect(replaced.json<LobbyHost>().music).toEqual({
      enabled: true,
      invitationUrl: replacementJamUrl,
    });

    const hidden = await configure(host, { enabled: false });
    expect(hidden.statusCode).toBe(200);
    expect(hidden.json<LobbyHost>().music).toEqual({
      enabled: false,
      invitationUrl: replacementJamUrl,
    });
    expect((await publicSnapshot(host)).party.music).toBeNull();
    expect((await playerSnapshot(host, player)).party.music).toBeNull();
    expect((await hostSnapshot(host)).music).toEqual({
      enabled: false,
      invitationUrl: replacementJamUrl,
    });
    expect((await app.inject(`${base}/music-qr`)).statusCode).toBe(404);

    const shown = await configure(host, { enabled: true });
    expect(shown.statusCode).toBe(200);
    expect((await publicSnapshot(host)).party.music).toEqual({
      invitationUrl: replacementJamUrl,
    });

    const removed = await configure(host, {
      invitationUrl: null,
      enabled: false,
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json<LobbyHost>().music).toEqual({
      enabled: false,
      invitationUrl: null,
    });
    expect((await publicSnapshot(host)).party.music).toBeNull();
    expect(
      app.db
        ?.prepare("SELECT 1 FROM party_music WHERE party_id = ?")
        .get(host.party.id),
    ).toBeUndefined();
    expect((await app.inject(`${base}/music-qr`)).statusCode).toBe(404);
  });

  it("rejects non-Spotify, insecure, credentialed and padded links without echoing them", async () => {
    const host = await createParty();
    const invalid = [
      `http://open.spotify.com/socialsession/abc`,
      `https://user:pass@open.spotify.com/socialsession/abc`,
      `https://open.spotify.com:443/socialsession/abc`,
      `https://open.spotify.com:8443/socialsession/abc`,
      `https://evil.example/socialsession/abc`,
      `https://open.spotify.com.evil.example/socialsession/abc`,
      `https://sub.open.spotify.com/socialsession/abc`,
      `https://spotify.com/socialsession/abc`,
      `https://open.spotify.com/`,
      `https://open.spotify.com/socialsession/abc\nInjected: yes`,
      `https://open.spotify.com/socialsession/a b`,
      `https://open.spotify.com\\@evil.example/socialsession/abc`,
      `javascript:alert(1)`,
      `//open.spotify.com/socialsession/abc`,
      `https://open.spotify.com/${"a".repeat(2048)}`,
    ];

    for (const invitationUrl of invalid) {
      const response = await configure(host, { invitationUrl, enabled: true });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: "invalid_music_url" });
      expect(response.body).not.toContain(invitationUrl);
    }
    for (const invitationUrl of [42, {}, [], true]) {
      const response = await configure(host, { invitationUrl });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: "invalid_music_url" });
    }
    expect((await configure(host, { enabled: "yes" })).statusCode).toBe(400);
    expect((await configure(host, {})).statusCode).toBe(400);
    expect((await configure(host, { enabled: true })).statusCode).toBe(400);
    expect((await hostSnapshot(host)).music).toEqual({
      enabled: false,
      invitationUrl: null,
    });
  });

  it("validates the Spotify allowlist without fetching the invitation", () => {
    expect(validateSpotifyJamUrl(jamUrl)).toBe(jamUrl);
    expect(validateSpotifyJamUrl(`  ${jamUrl}  `)).toBe(jamUrl);
    expect(
      validateSpotifyJamUrl("HTTPS://OPEN.SPOTIFY.COM/socialsession/x"),
    ).toBe("HTTPS://OPEN.SPOTIFY.COM/socialsession/x");
    expect(() =>
      validateSpotifyJamUrl("https://open.spotify.com.evil.example/x"),
    ).toThrow(/open\.spotify\.com/);
    expect(() =>
      validateSpotifyJamUrl("https://open.spotify.com:443/x"),
    ).toThrow(/open\.spotify\.com/);
  });

  it("restricts configuration to the party host and isolates parties", async () => {
    const first = await createParty("Första börsen");
    const second = await createParty("Andra börsen");
    const player = await joinParty(first);
    const firstBase = `${endpoint}/${first.party.id}`;
    const secondBase = `${endpoint}/${second.party.id}`;

    const attempts = [
      { url: `${firstBase}/music`, headers: auth(player.token), status: 403 },
      { url: `${firstBase}/music`, headers: auth(), status: 401 },
      { url: `${firstBase}/music`, headers: auth(second.token), status: 401 },
      {
        url: `${secondBase}/music`,
        headers: auth(first.token),
        status: 401,
      },
    ];
    for (const { url, headers, status } of attempts) {
      const response = await app.inject({
        method: "POST",
        url,
        headers,
        payload: { invitationUrl: jamUrl, enabled: true },
      });
      expect(response.statusCode).toBe(status);
      expect(response.json()).not.toHaveProperty("music");
    }

    expect(
      (await configure(first, { invitationUrl: jamUrl, enabled: true }))
        .statusCode,
    ).toBe(200);
    expect((await publicSnapshot(first)).party.music).toEqual({
      invitationUrl: jamUrl,
    });
    expect((await publicSnapshot(second)).party.music).toBeNull();
    expect((await hostSnapshot(second)).music).toEqual({
      enabled: false,
      invitationUrl: null,
    });

    const secondSet = await configure(second, {
      invitationUrl: replacementJamUrl,
      enabled: true,
    });
    expect(secondSet.statusCode).toBe(200);
    expect((await publicSnapshot(first)).party.music?.invitationUrl).toBe(
      jamUrl,
    );
    expect((await publicSnapshot(second)).party.music?.invitationUrl).toBe(
      replacementJamUrl,
    );
  });

  it("stays independent of market lifecycle and never changes prices or standings", async () => {
    const host = await createParty();
    const first = await joinParty(host, "Snöflingan");
    const second = await joinParty(host, "Norrskenet");
    const base = `${endpoint}/${host.party.id}`;
    const post = (path: string, payload: object) =>
      app.inject({
        method: "POST",
        url: `${base}${path}`,
        headers: auth(host.token),
        payload,
      });

    expect(
      (await configure(host, { invitationUrl: jamUrl, enabled: true }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await post("/market/status", {
          state: "open",
          idempotencyKey: "music-open",
        })
      ).statusCode,
    ).toBe(200);
    const trade = await app.inject({
      method: "POST",
      url: `${base}/trades`,
      headers: auth(first.token),
      payload: {
        companyId: second.player.company.id,
        side: "buy",
        quantity: 2,
        expectedQuote: 10_000,
        expectedQuoteRevision: 0,
        idempotencyKey: "music-trade",
      },
    });
    expect(trade.statusCode).toBe(200);

    const before = await publicSnapshot(host);
    const hidden = await configure(host, { enabled: false });
    expect(hidden.statusCode).toBe(200);
    const after = await publicSnapshot(host);
    expect(after.party.companies).toEqual(before.party.companies);
    expect(after.standings).toEqual(before.standings);
    expect(after.history).toEqual(before.history);
    expect(after.marketStatus).toEqual(before.marketStatus);
    expect(after.party.revision).toBe(before.party.revision + 1);

    const close = await post("/market/close", {
      expectedRevision: after.party.revision,
      idempotencyKey: "music-close",
    });
    expect(close.statusCode).toBe(200);
    const shownAfterClose = await configure(host, { enabled: true });
    expect(shownAfterClose.statusCode).toBe(200);
    expect((await publicSnapshot(host)).party.music).toEqual({
      invitationUrl: jamUrl,
    });
  });
});
