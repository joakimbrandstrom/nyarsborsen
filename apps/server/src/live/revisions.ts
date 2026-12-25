import type { RevisionNotice } from "@nyarsborsen/shared/live";
import type { FastifyInstance } from "fastify";
import type { ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { LobbyError } from "../lobby/errors.js";

interface Subscriber {
  response: ServerResponse;
  revision: number;
}

function revisionMessage(revision: number): string {
  const data: RevisionNotice = { revision };
  return `id: ${revision}\nevent: revision\ndata: ${JSON.stringify(data)}\n\n`;
}

export function registerRevisionStream(app: FastifyInstance, db: DatabaseSync) {
  const selectRevision = db.prepare(
    "SELECT revision FROM parties WHERE id = ?",
  );
  const parties = new Map<string, Set<Subscriber>>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let ticks = 0;

  function stopTimer() {
    clearInterval(timer);
    timer = undefined;
    ticks = 0;
  }

  function publish() {
    ticks += 1;
    const heartbeat = ticks % 30 === 0;
    for (const [partyId, subscribers] of parties) {
      const row = selectRevision.get(partyId);
      for (const subscriber of subscribers) {
        const { response } = subscriber;
        if (typeof row?.revision !== "number") {
          response.end();
          continue;
        }
        if (row.revision > subscriber.revision) {
          subscriber.revision = row.revision;
          if (!response.write(revisionMessage(row.revision))) response.end();
        } else if (heartbeat && !response.write(": heartbeat\n\n")) {
          response.end();
        }
      }
    }
  }

  app.get<{ Params: { partyId: string } }>(
    "/:partyId/events",
    (request, reply) => {
      const { partyId } = request.params;
      const row = selectRevision.get(partyId);
      if (typeof row?.revision !== "number") {
        throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");
      }

      reply.hijack();
      const response = reply.raw;
      response.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      });
      response.write(`retry: 1500\n\n${revisionMessage(row.revision)}`);

      const subscribers = parties.get(partyId) ?? new Set<Subscriber>();
      const subscriber = { response, revision: row.revision };
      subscribers.add(subscriber);
      parties.set(partyId, subscribers);
      timer ??= setInterval(publish, 500);
      timer.unref();

      response.once("close", () => {
        subscribers.delete(subscriber);
        if (subscribers.size === 0) parties.delete(partyId);
        if (parties.size === 0) stopTimer();
      });
    },
  );

  app.addHook("preClose", async () => {
    stopTimer();
    for (const subscribers of parties.values()) {
      for (const { response } of subscribers) response.end();
    }
    parties.clear();
  });
}
