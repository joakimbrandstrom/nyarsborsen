import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import type { Repository } from "../db/repository.js";
import { LobbyError } from "../lobby/errors.js";
import { requireRoleSession } from "../lobby/session.js";
import { requireFields } from "../lobby/validation.js";
import { createMissionReader } from "./read.js";
import { createMissions } from "./service.js";

type PartyParams = { partyId: string };
type MissionParams = PartyParams & { missionId: string };

export function registerMissionRoutes(
  app: FastifyInstance,
  db: DatabaseSync,
  repository: Repository,
) {
  const reader = createMissionReader(db);
  const missions = createMissions(db);

  app.get<{ Params: PartyParams }>(
    "/:partyId/missions",
    ({ params, headers }) => {
      const session = requireRoleSession(
        repository.forParty(params.partyId),
        headers.authorization,
        "player",
      );
      return reader.player(params.partyId, session.participantId);
    },
  );

  app.post<{ Params: PartyParams }>(
    "/:partyId/missions/assign",
    ({ params, headers }) => {
      const session = requireRoleSession(
        repository.forParty(params.partyId),
        headers.authorization,
        "player",
      );
      return missions.assign(params.partyId, session.participantId);
    },
  );

  for (const action of ["claim", "decline", "swap"] as const) {
    app.post<{ Params: MissionParams }>(
      `/:partyId/missions/:missionId/${action}`,
      ({ params, headers }) => {
        const session = requireRoleSession(
          repository.forParty(params.partyId),
          headers.authorization,
          "player",
        );
        return missions.playerAction(
          params.partyId,
          session.participantId,
          params.missionId,
          action,
        );
      },
    );
  }

  app.get<{ Params: PartyParams }>(
    "/:partyId/host/missions",
    ({ params, headers }) => {
      requireRoleSession(
        repository.forParty(params.partyId),
        headers.authorization,
        "host",
      );
      return { missions: reader.host(params.partyId) };
    },
  );

  app.post<{ Params: MissionParams }>(
    "/:partyId/host/missions/:missionId/review",
    ({ params, headers, body }) => {
      requireRoleSession(
        repository.forParty(params.partyId),
        headers.authorization,
        "host",
      );
      const { decision } = requireFields(body);
      if (
        decision !== "approved" &&
        decision !== "rejected" &&
        decision !== "exposed"
      ) {
        throw new LobbyError(
          400,
          "invalid_mission_decision",
          "Välj ett giltigt beslut för uppdraget.",
        );
      }
      return missions.review(params.partyId, params.missionId, decision);
    },
  );

  app.post<{ Params: MissionParams }>(
    "/:partyId/host/missions/:missionId/reveal",
    ({ params, headers }) => {
      requireRoleSession(
        repository.forParty(params.partyId),
        headers.authorization,
        "host",
      );
      return missions.reveal(params.partyId, params.missionId);
    },
  );
}
