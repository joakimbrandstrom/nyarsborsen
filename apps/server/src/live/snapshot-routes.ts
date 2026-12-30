import type { FastifyInstance } from "fastify";
import type { createSnapshotReader } from "./snapshot.js";

type PartyRoute = { Params: { partyId: string } };

export function registerSnapshotRoutes(
  app: FastifyInstance,
  snapshots: ReturnType<typeof createSnapshotReader>,
): void {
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
