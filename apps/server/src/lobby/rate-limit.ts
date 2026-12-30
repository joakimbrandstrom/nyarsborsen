import type { FastifyInstance } from "fastify";

const windowMs = 60_000;
export const defaultRateLimits = {
  join: 30,
  hostAuth: 10,
  recovery: 10,
  mutation: 120,
  lookup: 60,
} as const;

export type RateLimitConfig = {
  [Bucket in keyof typeof defaultRateLimits]: number;
};

const environmentKeys = {
  join: "RATE_LIMIT_JOIN_PER_MINUTE",
  hostAuth: "RATE_LIMIT_HOST_AUTH_PER_MINUTE",
  recovery: "RATE_LIMIT_RECOVERY_PER_MINUTE",
  mutation: "RATE_LIMIT_MUTATION_PER_MINUTE",
  lookup: "RATE_LIMIT_LOOKUP_PER_MINUTE",
} as const satisfies Record<keyof RateLimitConfig, string>;

type Bucket = keyof RateLimitConfig;
type Counter = { count: number; resetAt: number };

function readLimit(
  environment: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
): number {
  const raw = environment[key];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${key} must be a positive safe integer.`);
  }
  return value;
}

export function readRateLimitConfig(
  environment: NodeJS.ProcessEnv = process.env,
): RateLimitConfig {
  return {
    join: readLimit(environment, environmentKeys.join, defaultRateLimits.join),
    hostAuth: readLimit(
      environment,
      environmentKeys.hostAuth,
      defaultRateLimits.hostAuth,
    ),
    recovery: readLimit(
      environment,
      environmentKeys.recovery,
      defaultRateLimits.recovery,
    ),
    mutation: readLimit(
      environment,
      environmentKeys.mutation,
      defaultRateLimits.mutation,
    ),
    lookup: readLimit(
      environment,
      environmentKeys.lookup,
      defaultRateLimits.lookup,
    ),
  };
}

export function registerRateLimit(
  app: FastifyInstance,
  limits: RateLimitConfig = defaultRateLimits,
): void {
  const counters = new Map<string, Counter>();

  app.addHook("onRequest", async (request, reply) => {
    const route = request.routeOptions.url;
    // The public join-code lookup is a GET but must stay throttled so the
    // code space cannot be probed.
    const isLookup =
      request.method === "GET" && route === "/api/parties/by-code/:joinCode";
    if (request.method !== "POST" && !isLookup) return;

    let bucket: Bucket;
    if (isLookup) bucket = "lookup";
    else if (route === "/api/parties/join") bucket = "join";
    else if (route === "/api/parties/recover") bucket = "recovery";
    else if (
      route === "/api/parties/host-session" ||
      route === "/api/parties"
    ) {
      bucket = "hostAuth";
    } else bucket = "mutation";
    const now = Date.now();
    const key = `${request.ip}:${bucket}`;
    let counter = counters.get(key);
    if (!counter || counter.resetAt <= now) {
      counter = { count: 0, resetAt: now + windowMs };
      counters.set(key, counter);
    }

    if (counter.count >= limits[bucket]) {
      return reply
        .code(429)
        .header(
          "Retry-After",
          String(Math.ceil((counter.resetAt - now) / 1000)),
        )
        .send({
          error: "rate_limited",
          message: "För många förfrågningar. Försök igen senare.",
        });
    }

    counter.count += 1;
    if (counters.size > 10_000) {
      for (const [counterKey, value] of counters) {
        if (value.resetAt <= now) counters.delete(counterKey);
      }
      while (counters.size > 10_000) {
        const oldest = counters.keys().next().value;
        if (oldest === undefined) break;
        counters.delete(oldest);
      }
    }
  });
}
