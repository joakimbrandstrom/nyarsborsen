import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";
import {
  defaultRateLimits,
  readRateLimitConfig,
} from "../src/lobby/rate-limit.js";

describe("rate-limit configuration", () => {
  it("uses the documented defaults and accepts positive integer overrides", () => {
    expect(readRateLimitConfig({})).toEqual({
      join: 30,
      hostAuth: 10,
      recovery: 10,
      mutation: 120,
      lookup: 60,
    });
    expect(
      readRateLimitConfig({
        RATE_LIMIT_JOIN_PER_MINUTE: "45",
        RATE_LIMIT_HOST_AUTH_PER_MINUTE: "7",
        RATE_LIMIT_RECOVERY_PER_MINUTE: "6",
        RATE_LIMIT_MUTATION_PER_MINUTE: "250",
        RATE_LIMIT_LOOKUP_PER_MINUTE: "90",
      }),
    ).toEqual({
      join: 45,
      hostAuth: 7,
      recovery: 6,
      mutation: 250,
      lookup: 90,
    });
  });

  it.each([
    "",
    "0",
    "-1",
    "+1",
    "1.5",
    "1e2",
    "Infinity",
    "NaN",
    " 2 ",
    "9007199254740992",
  ])("rejects an invalid configured value %j", (value) => {
    for (const key of [
      "RATE_LIMIT_JOIN_PER_MINUTE",
      "RATE_LIMIT_HOST_AUTH_PER_MINUTE",
      "RATE_LIMIT_RECOVERY_PER_MINUTE",
      "RATE_LIMIT_MUTATION_PER_MINUTE",
      "RATE_LIMIT_LOOKUP_PER_MINUTE",
    ]) {
      expect(() => readRateLimitConfig({ [key]: value })).toThrow(key);
    }
  });

  it("applies all configured bucket limits in the app", async () => {
    const app = createApp(
      undefined,
      openDatabase(":memory:"),
      {},
      {
        ...defaultRateLimits,
        join: 1,
        hostAuth: 1,
        recovery: 1,
        mutation: 1,
        lookup: 1,
      },
    );
    try {
      // The public join-code lookup is throttled on its own bucket.
      const lookup = await app.inject({
        method: "GET",
        url: "/api/parties/by-code/ABC234",
      });
      expect(lookup.statusCode).toBe(404);
      const limitedLookup = await app.inject({
        method: "GET",
        url: "/api/parties/by-code/ABC234",
      });
      expect(limitedLookup.statusCode).toBe(429);
      expect(limitedLookup.headers["retry-after"]).toBeDefined();
      expect(limitedLookup.json()).toMatchObject({ error: "rate_limited" });

      const attempts = [
        {
          path: "/api/parties/join",
          payload: { joinCode: "ABC234", name: "Test", companyName: "Test AB" },
          firstStatus: 404,
        },
        {
          path: "/api/parties/recover",
          payload: { joinCode: "ABC234" },
          firstStatus: 404,
        },
        {
          path: "/api/parties",
          payload: {},
          firstStatus: 503,
        },
        {
          path: "/api/parties/unknown/market/status",
          payload: {},
          firstStatus: 401,
        },
      ] as const;

      for (const { path, payload, firstStatus } of attempts) {
        const first = await app.inject({ method: "POST", url: path, payload });
        expect(first.statusCode).toBe(firstStatus);
        const second = await app.inject({
          method: "POST",
          url: path,
          payload,
        });
        expect(second.statusCode).toBe(429);
      }

      const hostRecovery = await app.inject({
        method: "POST",
        url: "/api/parties/host-session",
        payload: {},
      });
      expect(hostRecovery.statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });
});
