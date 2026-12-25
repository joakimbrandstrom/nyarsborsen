import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import type { createLobby } from "../lobby/service.js";
import { createSnapshotReader } from "./snapshot.js";

type PartyRoute = { Params: { partyId: string } };

export function registerSnapshotRoutes(
  app: FastifyInstance,
  db: DatabaseSync,
  lobby: ReturnType<typeof createLobby>,
): void {
  const snapshots = createSnapshotReader(db, lobby);

  app.get<PartyRoute>("/:partyId/snapshot/public", ({ params }) =>
    snapshots.public(params.partyId),
  );

  app.get<PartyRoute>("/:partyId/snapshot/player", ({ params, headers }) =>
    snapshots.player(params.partyId, headers.authorization),
  );

  app.get<PartyRoute>("/:partyId/snapshot/host", ({ params, headers }) =>
    snapshots.host(params.partyId, headers.authorization),
  );
}
