import {
  validateMissionPackExport,
  validateMissionPackInput,
  validateTemplateExport,
  validateTemplateInput,
} from "@nyarsborsen/shared";
import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { LobbyError } from "../lobby/errors.js";
import {
  registerRateLimit,
  type RateLimitConfig,
} from "../lobby/rate-limit.js";
import { requireAnyHostSession } from "../lobby/session.js";
import {
  getMissionPackVersion,
  getTemplateVersion,
  importMissionPackVersion,
  importTemplateVersion,
  listMissionPackVersions,
  listTemplateVersions,
  saveMissionPackVersion,
  saveTemplateVersion,
} from "./store.js";

type VersionParams = { packId: string; version: string };
type TemplateVersionParams = { templateId: string; version: string };

function parseVersion(value: string): number | undefined {
  if (!/^\d+$/.test(value)) return undefined;
  const version = Number(value);
  return Number.isSafeInteger(version) && version >= 1 ? version : undefined;
}

export function registerContentRoutes(
  app: FastifyInstance,
  db: DatabaseSync,
  rateLimitConfig: RateLimitConfig,
) {
  registerRateLimit(app, rateLimitConfig);
  app.addHook("onRequest", async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof LobbyError) {
      return reply
        .code(error.statusCode)
        .send({ error: error.code, message: error.message });
    }
    if (error instanceof RangeError) {
      return reply.code(400).send({
        error: "invalid_content",
        message:
          "Kontrollera börsregler, uppdrag och att importerad data är giltig.",
      });
    }
    const statusCode =
      error instanceof Error &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 500;
    if (statusCode < 500) {
      return reply
        .code(statusCode)
        .send({ error: "bad_request", message: "Begäran är ogiltig." });
    }
    return reply
      .code(500)
      .send({ error: "internal_error", message: "Ett serverfel inträffade." });
  });

  app.get("/mission-packs", () => ({
    packs: listMissionPackVersions(db),
  }));

  app.get<{ Params: VersionParams }>(
    "/mission-packs/:packId/versions/:version/export",
    ({ params }) => {
      const version = parseVersion(params.version);
      const pack =
        version === undefined
          ? undefined
          : getMissionPackVersion(db, params.packId, version);
      if (!pack) {
        throw new LobbyError(
          404,
          "mission_pack_missing",
          "Uppdragspaketet finns inte.",
        );
      }
      return pack;
    },
  );

  app.post("/mission-packs/preview", (request) => {
    requireAnyHostSession(db, request.headers.authorization);
    return { pack: validateMissionPackInput(request.body) };
  });

  app.post("/mission-packs", (request) => {
    requireAnyHostSession(db, request.headers.authorization);
    return { pack: saveMissionPackVersion(db, request.body) };
  });

  app.post("/mission-packs/import/preview", (request) => {
    requireAnyHostSession(db, request.headers.authorization);
    return { pack: validateMissionPackExport(request.body) };
  });

  app.post("/mission-packs/import", (request) => {
    requireAnyHostSession(db, request.headers.authorization);
    return { pack: importMissionPackVersion(db, request.body) };
  });

  app.get("/templates", () => ({
    templates: listTemplateVersions(db),
  }));

  app.get<{ Params: TemplateVersionParams }>(
    "/templates/:templateId/versions/:version/export",
    ({ params }) => {
      const version = parseVersion(params.version);
      const template =
        version === undefined
          ? undefined
          : getTemplateVersion(db, params.templateId, version);
      if (!template) {
        throw new LobbyError(404, "template_missing", "Mallen finns inte.");
      }
      return template;
    },
  );

  app.post("/templates/preview", (request) => {
    requireAnyHostSession(db, request.headers.authorization);
    return { template: validateTemplateInput(request.body) };
  });

  app.post("/templates", (request) => {
    requireAnyHostSession(db, request.headers.authorization);
    return { template: saveTemplateVersion(db, request.body) };
  });

  app.post("/templates/import/preview", (request) => {
    requireAnyHostSession(db, request.headers.authorization);
    return { template: validateTemplateExport(request.body) };
  });

  app.post("/templates/import", (request) => {
    requireAnyHostSession(db, request.headers.authorization);
    return { template: importTemplateVersion(db, request.body) };
  });
}
