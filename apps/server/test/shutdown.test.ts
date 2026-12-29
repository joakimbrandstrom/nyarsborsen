import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { expect, it } from "vitest";
import { createApp } from "../src/app.js";

async function listening(
  register?: (app: ReturnType<typeof createApp>) => void,
) {
  const app = createApp();
  register?.(app);
  await app.listen({ host: "127.0.0.1", port: 0 });
  return { app, port: (app.server.address() as AddressInfo).port };
}

it("closes while a connected socket has sent no request", async () => {
  const { app, port } = await listening();
  const socket = connect(port, "127.0.0.1");
  await once(socket, "connect");
  const closed = once(socket, "close");
  await app.close();
  await closed;
  expect(socket.destroyed).toBe(true);
});

it("lets an active request finish before closing", async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started: () => void = () => undefined;
  const requestStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const { app, port } = await listening((instance) => {
    instance.get("/slow", async () => {
      started();
      await gate;
      return { done: true };
    });
  });
  const pending = fetch(`http://127.0.0.1:${port}/slow`);
  await requestStarted;
  const closing = app.close();
  release();
  const response = await pending;
  expect(await response.json()).toEqual({ done: true });
  await closing;
});
