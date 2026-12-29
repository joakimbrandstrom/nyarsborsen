import type { FastifyInstance } from "fastify";
import type { ServerResponse } from "node:http";
import type { Socket } from "node:net";

export interface GracefulShutdown {
  waitForHandlers(): Promise<void>;
}

/**
 * Closes preconnected and keep-alive sockets that are not serving a request
 * while letting in-flight responses finish before closing their connections.
 */
export function registerGracefulShutdown(
  app: FastifyInstance,
): GracefulShutdown {
  const connections = new Map<Socket, Set<ServerResponse>>();
  let closing = false;
  let activeHandlers = 0;
  const handlerWaiters: Array<() => void> = [];

  function beginHandler(): () => void {
    activeHandlers += 1;
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      activeHandlers -= 1;
      if (activeHandlers === 0) {
        for (const resolve of handlerWaiters.splice(0)) resolve();
      }
    };
  }

  function waitForHandlers(): Promise<void> {
    if (activeHandlers === 0) return Promise.resolve();
    return new Promise((resolve) => handlerWaiters.push(resolve));
  }

  function trackSocket(socket: Socket): Set<ServerResponse> {
    const existing = connections.get(socket);
    if (existing) return existing;
    const active = new Set<ServerResponse>();
    connections.set(socket, active);
    socket.once("close", () => {
      if (connections.get(socket) === active) connections.delete(socket);
    });
    return active;
  }

  app.addHook("onRoute", (routeOptions) => {
    const handler = routeOptions.handler;
    if (typeof handler !== "function") return;
    routeOptions.handler = function (this: FastifyInstance, request, reply) {
      // Only returned promises extend handler tracking; callback-style
      // handlers that finish asynchronously without returning a promise are
      // not tracked.
      const finish = beginHandler();
      try {
        const result = handler.call(this, request, reply);
        // Fastify replies are thenables, but a synchronous handler returning
        // `reply` has already finished; awaiting the reply can hang when the
        // client disconnects before a reply such as `sendFile` completes.
        if (
          result !== reply &&
          result !== null &&
          result !== undefined &&
          (typeof result === "object" || typeof result === "function") &&
          typeof (result as { then?: unknown }).then === "function"
        ) {
          return Promise.resolve(result).finally(finish);
        }
        finish();
        return result;
      } catch (error) {
        finish();
        throw error;
      }
    };
  });

  app.server.on("connection", (socket) => {
    trackSocket(socket);
    if (closing) socket.destroy();
  });

  app.server.on("request", (request, response) => {
    const { socket } = request;
    const active = trackSocket(socket);
    active.add(response);

    if (closing && !response.headersSent) {
      response.setHeader("Connection", "close");
    }

    let completed = false;
    const complete = () => {
      if (completed) return;
      completed = true;
      active.delete(response);
      if (closing && active.size === 0 && !socket.destroyed) {
        socket.destroySoon();
      }
    };
    response.once("finish", complete);
    response.once("close", complete);
  });

  app.addHook("preClose", async () => {
    closing = true;
    for (const [socket, active] of connections) {
      if (active.size === 0) {
        connections.delete(socket);
        if (!socket.destroyed) socket.destroy();
        continue;
      }
      for (const response of active) {
        if (!response.headersSent && !response.destroyed) {
          response.setHeader("Connection", "close");
        }
      }
    }
  });

  app.addHook("onClose", async () => {
    await waitForHandlers();
  });

  return { waitForHandlers };
}
