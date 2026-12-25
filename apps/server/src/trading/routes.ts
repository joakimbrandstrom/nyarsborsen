import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Repository } from "../db/repository.js";
import { requireRoleSession } from "../lobby/session.js";
import { executeTrade, getPortfolio } from "./service.js";

type PartyRoute = { Params: { partyId: string } };

export function registerTradingRoutes(
  app: FastifyInstance,
  db: DatabaseSync,
  repository: Repository,
): void {
  function requirePlayer(request: FastifyRequest<PartyRoute>) {
    return requireRoleSession(
      repository.forParty(request.params.partyId),
      request.headers.authorization,
      "player",
    );
  }

  app.get<PartyRoute>("/:partyId/portfolio", (request) => {
    const { partyId, participantId } = requirePlayer(request);
    return getPortfolio(db, partyId, participantId);
  });

  app.post<PartyRoute>("/:partyId/trades", (request) => {
    const { partyId, participantId } = requirePlayer(request);
    return executeTrade(db, partyId, participantId, request.body);
  });
}
