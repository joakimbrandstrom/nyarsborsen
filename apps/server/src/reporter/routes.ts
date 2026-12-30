import type { FastifyInstance } from "fastify";
import type { Repository } from "../db/repository.js";
import { LobbyError } from "../lobby/errors.js";
import { requireRoleSession } from "../lobby/session.js";
import type { ReporterService } from "./service.js";

type PartyParams = { partyId: string };

export function registerReporterRoutes(
  app: FastifyInstance,
  repository: Repository,
  reporter: ReporterService,
): void {
  function requireHost(partyId: string, authorization: string | undefined) {
    const scoped = repository.forParty(partyId);
    requireRoleSession(scoped, authorization, "host");
    if (!scoped.getParty()) {
      throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");
    }
  }

  app.post<{ Params: PartyParams }>(
    "/:partyId/reporter/settings",
    (request) => {
      const { partyId } = request.params;
      requireHost(partyId, request.headers.authorization);
      return { reporter: reporter.updateSettings(partyId, request.body) };
    },
  );

  app.post<{ Params: PartyParams }>(
    "/:partyId/reporter/trigger",
    async (request) => {
      const { partyId } = request.params;
      requireHost(partyId, request.headers.authorization);
      return reporter.trigger(partyId, request.body);
    },
  );

  app.post<{ Params: PartyParams }>("/:partyId/reporter/dismiss", (request) => {
    const { partyId } = request.params;
    requireHost(partyId, request.headers.authorization);
    return reporter.dismiss(partyId, request.body);
  });
}
