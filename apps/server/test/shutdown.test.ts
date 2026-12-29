import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase, transaction } from "../src/db/database.js";

const qr = vi.hoisted(() => {
  let resolveBuffer: (value: Buffer) => void = () => undefined;
  let pending = Promise.resolve(Buffer.alloc(0));
  let startedResolve: () => void = () => undefined;
  let started = Promise.resolve();

  function reset() {
    pending = new Promise<Buffer>((resolve) => {
      resolveBuffer = resolve;
    });
    started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
  }

  reset();

  return {
    reset,
    toBuffer() {
      startedResolve();
      return pending;
    },
    get started() {
      return started;
    },
    release(value: Buffer) {
      resolveBuffer(value);
    },
  };
});

vi.mock("qrcode", () => ({
  toBuffer: () => qr.toBuffer(),
}));

async function listen(app: ReturnType<typeof createApp>): Promise<number> {
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  return Number(new URL(address).port);
}

async function closeForCleanup(
  app: ReturnType<typeof createApp>,
  closing?: Promise<void>,
) {
  const done = closing ?? app.close().catch(() => undefined);
  const settled = await Promise.race([
    done.then(
      () => true,
      () => true,
    ),
    delay(500, false, { ref: false }),
  ]);
  if (settled) return;
  try {
    app.server.closeAllConnections();
  } catch {
    // The server may already be closed.
  }
  await Promise.race([
    done.catch(() => undefined),
    delay(500, undefined, { ref: false }),
  ]);
}

describe("graceful shutdown", () => {
  it("closes an idle preconnected socket and completes shutdown", async () => {
    const app = createApp();
    const port = await listen(app);
    const accepted = once(app.server, "connection");
    const socket = connect({ host: "127.0.0.1", port });
    let closing: Promise<void> | undefined;
    try {
      await once(socket, "connect");
      await accepted;
      const closed = new Promise<void>((resolve) => {
        socket.on("error", () => undefined);
        socket.once("close", () => resolve());
      });
      closing = app.close();
      const result = await Promise.race([
        closing.then(() => true),
        delay(1_000, false, { ref: false }),
      ]);
      expect(result).toBe(true);
      await Promise.race([closed, delay(500, undefined, { ref: false })]);
      expect(socket.destroyed).toBe(true);
    } finally {
      socket.destroy();
      await closeForCleanup(app, closing);
    }
  });

  it("lets an in-flight request and its transaction finish before closing", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nyarsborsen-shutdown-"));
    const databasePath = join(directory, "party.sqlite");
    const db = openDatabase(databasePath);
    db.exec("CREATE TABLE shutdown_probe (value TEXT NOT NULL)");
    const app = createApp(undefined, db);
    let markStarted = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    app.get("/shutdown-probe", async () => {
      markStarted();
      await delay(150);
      transaction(db, () => {
        db.prepare("INSERT INTO shutdown_probe (value) VALUES (?)").run(
          "finished",
        );
      });
      return { status: "finished" };
    });

    const controller = new AbortController();
    let closing: Promise<void> | undefined;
    try {
      const port = await listen(app);
      const response = fetch(`http://127.0.0.1:${port}/shutdown-probe`, {
        signal: controller.signal,
      })
        .then(async (result) => ({
          status: result.status,
          body: await result.json(),
        }))
        .catch(() => undefined);
      await started;
      closing = app.close();
      const result = await Promise.race([
        closing.then(() => true),
        delay(2_000, false, { ref: false }),
      ]);
      expect(result).toBe(true);
      expect(await response).toEqual({
        status: 200,
        body: { status: "finished" },
      });
      expect(db.isOpen).toBe(false);

      const reopened = openDatabase(databasePath);
      try {
        expect(
          reopened.prepare("SELECT value FROM shutdown_probe").all(),
        ).toEqual([{ value: "finished" }]);
      } finally {
        reopened.close();
      }
    } finally {
      controller.abort();
      await closeForCleanup(app, closing);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("waits for a disconnected request handler before closing the database", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nyarsborsen-shutdown-"));
    const databasePath = join(directory, "party.sqlite");
    const db = openDatabase(databasePath);
    db.exec("CREATE TABLE shutdown_probe (value TEXT NOT NULL)");
    const app = createApp(undefined, db);
    let releaseHandler = () => undefined;
    const handlerGate = new Promise<void>((resolve) => {
      releaseHandler = resolve;
    });
    let markStarted = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let markHandlerFinished = () => undefined;
    const handlerFinished = new Promise<void>((resolve) => {
      markHandlerFinished = resolve;
    });
    let transactionCompleted = false;
    let handlerError: unknown;

    app.get("/shutdown-disconnect", async () => {
      markStarted();
      await handlerGate;
      try {
        transaction(db, () => {
          db.prepare("INSERT INTO shutdown_probe (value) VALUES (?)").run(
            "finished",
          );
        });
        transactionCompleted = true;
      } catch (error) {
        handlerError = error;
      } finally {
        markHandlerFinished();
      }
      return { status: "handled" };
    });

    let markResponseClosed = () => undefined;
    const responseClosed = new Promise<void>((resolve) => {
      markResponseClosed = resolve;
    });
    app.server.once("request", (_request, response) => {
      response.once("close", () => markResponseClosed());
    });

    const controller = new AbortController();
    let closing: Promise<void> | undefined;
    try {
      const port = await listen(app);
      const request = fetch(`http://127.0.0.1:${port}/shutdown-disconnect`, {
        signal: controller.signal,
      }).catch(() => undefined);
      await started;
      controller.abort();
      await responseClosed;
      await request;

      closing = app.close();
      const settledEarly = await Promise.race([
        closing.then(() => true),
        delay(100, false, { ref: false }),
      ]);
      expect(settledEarly).toBe(false);
      expect(transactionCompleted).toBe(false);
      expect(db.isOpen).toBe(true);

      releaseHandler();
      await Promise.all([closing, handlerFinished]);
      expect(handlerError).toBeUndefined();
      expect(transactionCompleted).toBe(true);
      expect(db.isOpen).toBe(false);

      const reopened = openDatabase(databasePath);
      try {
        expect(
          reopened.prepare("SELECT value FROM shutdown_probe").all(),
        ).toEqual([{ value: "finished" }]);
      } finally {
        reopened.close();
      }
    } finally {
      controller.abort();
      releaseHandler();
      await closeForCleanup(app, closing);
      await Promise.race([
        handlerFinished,
        delay(500, undefined, { ref: false }),
      ]);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not wait for a returned reply when the client aborts before a delayed send", async () => {
    const app = createApp();
    let releaseSend = () => undefined;
    const sendGate = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    let markStarted = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let markResponseClosed = () => undefined;
    const responseClosed = new Promise<void>((resolve) => {
      markResponseClosed = resolve;
    });
    app.server.once("request", (_request, response) => {
      response.once("close", () => markResponseClosed());
    });
    app.get("/shutdown-return-reply", (_request, reply) => {
      markStarted();
      void sendGate.then(() => {
        if (!reply.raw.destroyed) {
          reply.type("text/plain").send("delayed");
        }
      });
      return reply;
    });

    let closing: Promise<void> | undefined;
    const controller = new AbortController();
    try {
      const port = await listen(app);
      const request = fetch(`http://127.0.0.1:${port}/shutdown-return-reply`, {
        signal: controller.signal,
      }).catch(() => undefined);
      await started;
      controller.abort();
      await responseClosed;
      await request;

      closing = app.close();
      const result = await Promise.race([
        closing.then(() => true),
        delay(1_000, false, { ref: false }),
      ]);
      expect(result).toBe(true);
      await closing;
    } finally {
      controller.abort();
      releaseSend();
      await closeForCleanup(app, closing);
    }
  });

  it("waits for in-flight QR generation after the client aborts", async () => {
    qr.reset();
    const hostSecret = "fictional-shutdown-host-credential";
    const app = createApp(undefined, openDatabase(":memory:"), { hostSecret });
    const controller = new AbortController();
    let closing: Promise<void> | undefined;
    let markResponseClosed = () => undefined;
    const responseClosed = new Promise<void>((resolve) => {
      markResponseClosed = resolve;
    });
    try {
      const created = await app.inject({
        method: "POST",
        url: "/api/parties",
        payload: { name: "Vinterbörsen", hostSecret },
      });
      expect(created.statusCode).toBe(201);
      const partyId = created.json<{ party: { id: string } }>().party.id;
      app.server.once("request", (_request, response) => {
        response.once("close", () => markResponseClosed());
      });
      const port = await listen(app);
      const request = fetch(
        `http://127.0.0.1:${port}/api/parties/${partyId}/join-qr`,
        { signal: controller.signal },
      ).catch(() => undefined);
      await qr.started;
      controller.abort();
      await responseClosed;
      await request;

      closing = app.close();
      const settledEarly = await Promise.race([
        closing.then(() => true),
        delay(100, false, { ref: false }),
      ]);
      expect(settledEarly).toBe(false);
      qr.release(Buffer.from("gated-qr"));
      await closing;
    } finally {
      controller.abort();
      qr.release(Buffer.alloc(0));
      await closeForCleanup(app, closing);
    }
  });
});
