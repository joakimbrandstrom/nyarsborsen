import fastifyStatic from "@fastify/static";
import { appRoutes, type HealthResponse } from "@nyarsborsen/shared";
import Fastify from "fastify";

export function createApp(webRoot?: string) {
  const app = Fastify();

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
