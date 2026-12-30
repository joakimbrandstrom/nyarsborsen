import type { DatabaseSync } from "node:sqlite";
import fastifyStatic from "@fastify/static";
import { appRoutes, type HealthResponse } from "@nyarsborsen/shared";
import Fastify from "fastify";
import { registerContentRoutes } from "./content/routes.js";
import { registerGracefulShutdown } from "./graceful-shutdown.js";
import { defaultRateLimits, type RateLimitConfig } from "./lobby/rate-limit.js";
import { registerLobbyRoutes } from "./lobby/routes.js";
import type { LobbyConfig } from "./lobby/service.js";
import type { ReporterRuntimeConfig } from "./reporter/config.js";

declare module "fastify" {
  interface FastifyInstance {
    db?: DatabaseSync;
  }
}

export function createApp(
  webRoot?: string,
  database?: DatabaseSync,
  lobbyConfig: LobbyConfig = {},
  rateLimitConfig: RateLimitConfig = defaultRateLimits,
  reporterConfig?: ReporterRuntimeConfig,
) {
  const app = Fastify();
  const shutdown = registerGracefulShutdown(app);

  if (database) {
    app.decorate("db", database);
    app.addHook("onClose", async () => {
      await shutdown.waitForHandlers();
      database.close();
    });
    app.register(
      async (scope) =>
        registerLobbyRoutes(
          scope,
          database,
          lobbyConfig,
          rateLimitConfig,
          reporterConfig,
        ),
      { prefix: "/api/parties" },
    );
    app.register(
      async (scope) => registerContentRoutes(scope, database, rateLimitConfig),
      { prefix: "/api/content" },
    );
  }

  app.get<{ Reply: HealthResponse }>("/health", async () => ({ status: "ok" }));

  if (webRoot) {
    app.register(fastifyStatic, {
      root: webRoot,
      wildcard: false,
      index: false,
    });
    for (const route of ["/", ...appRoutes]) {
      app.get(route, (_request, reply) => reply.sendFile("index.html"));
    }
  }

  return app;
}
