import { DEFAULT_MARKET_RULES } from "@nyarsborsen/shared";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import type { PublicSnapshot } from "@nyarsborsen/shared/live";
import { expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";

it("permits only the party host to configure locked starting rules", async () => {
  const hostSecret = "fictional-rules-test-secret";
  const app = createApp(undefined, openDatabase(":memory:"), { hostSecret });
  try {
    const host = (
      await app.inject({
        method: "POST",
        url: "/api/parties",
        payload: { name: "Frostbörsen", hostSecret },
      })
    ).json<LobbyHost & { token: string }>();
    const player = (
      await app.inject({
        method: "POST",
        url: "/api/parties/join",
        payload: {
          joinCode: host.party.joinCode,
          name: "Gnistan",
          companyName: "Islykta AB",
        },
      })
    ).json<LobbyPlayer & { token: string }>();

    const base = `/api/parties/${host.party.id}`;
    const headers = { authorization: `Bearer ${host.token}` };
    const rules = { ...DEFAULT_MARKET_RULES, initialQuote: 12500 };
    const saveRules = (token: string, payload: typeof rules) =>
      app.inject({
        method: "POST",
        url: `${base}/market/rules`,
        headers: { authorization: `Bearer ${token}` },
        payload,
      });

    expect((await saveRules(player.token, rules)).statusCode).toBe(403);
    expect(
      (await saveRules(host.token, { ...rules, floor: 20000 })).json(),
    ).toMatchObject({ error: "invalid_rules" });
    expect((await saveRules(host.token, rules)).json()).toEqual(rules);

    const opened = await app.inject({
      method: "POST",
      url: `${base}/market/status`,
      headers,
      payload: { state: "open", idempotencyKey: "open-rules-test" },
    });
    expect(opened.statusCode).toBe(200);
    expect(
      (await saveRules(host.token, DEFAULT_MARKET_RULES)).json(),
    ).toMatchObject({ error: "rules_locked" });
    const snapshot = (
      await app.inject(`${base}/snapshot/public`)
    ).json<PublicSnapshot>();
    expect(snapshot.party.marketRules).toEqual(rules);
    expect(snapshot.party.companies[0]?.quote).toBe(12500);
  } finally {
    await app.close();
  }
});
