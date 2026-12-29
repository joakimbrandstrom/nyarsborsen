import type { Socket } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import fastifyStatic from "@fastify/static";
import { appRoutes, type HealthResponse } from "@nyarsborsen/shared";
import Fastify from "fastify";
import { defaultRateLimits, type RateLimitConfig } from "./lobby/rate-limit.js";
import { registerLobbyRoutes } from "./lobby/routes.js";
import type { LobbyConfig } from "./lobby/service.js";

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
) {
  const app = Fastify();

  const unrequested = new Set<Socket>();
  app.server.on("connection", (socket) => {
    unrequested.add(socket);
    socket.once("close", () => unrequested.delete(socket));
  });
  app.server.on("request", (request) => unrequested.delete(request.socket));
  app.addHook("preClose", async () => {
    for (const socket of unrequested) socket.destroy();
  });

  if (database) {
    app.decorate("db", database);
    app.addHook("onClose", async () => database.close());
    app.register(
      async (scope) =>
        registerLobbyRoutes(scope, database, lobbyConfig, rateLimitConfig),
      { prefix: "/api/parties" },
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
