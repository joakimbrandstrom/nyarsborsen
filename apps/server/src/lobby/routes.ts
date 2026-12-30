import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { toBuffer } from "qrcode";
import {
  applyTemplateToParty,
  requireTemplateVersion,
  writePartySettings,
} from "../content/store.js";
import { registerRevisionStream } from "../live/revisions.js";
import { registerSnapshotRoutes } from "../live/snapshot-routes.js";
import { createSnapshotReader } from "../live/snapshot.js";
import { registerMarketRoutes } from "../market/routes.js";
import { registerMissionRoutes } from "../missions/routes.js";
import { readVisiblePartyMusic, updatePartyMusic } from "../music/store.js";
import type { ReporterRuntimeConfig } from "../reporter/config.js";
import { registerReporterRoutes } from "../reporter/routes.js";
import { createReporterService } from "../reporter/service.js";
import { registerTradingRoutes } from "../trading/routes.js";
import { LobbyError } from "./errors.js";
import { registerRateLimit, type RateLimitConfig } from "./rate-limit.js";
import { createLobby, type LobbyConfig } from "./service.js";
import {
  issueSession,
  requireHostSecret,
  requireRoleSession,
} from "./session.js";
import {
  requireFields,
  requireJoinCode,
  requireName,
  requirePublicBaseUrl,
} from "./validation.js";

interface PartyParams {
  partyId: string;
}

export function registerLobbyRoutes(
  app: FastifyInstance,
  db: DatabaseSync,
  config: LobbyConfig,
  rateLimitConfig: RateLimitConfig,
  reporterConfig?: ReporterRuntimeConfig,
) {
  const defaultBaseUrl = requirePublicBaseUrl(
    config.publicBaseUrl ?? "http://127.0.0.1:3000",
  );
  const lobby = createLobby(db, defaultBaseUrl);
  const scope = (partyId: string) => lobby.repository.forParty(partyId);
  const snapshotHolder: {
    reader?: ReturnType<typeof createSnapshotReader>;
  } = {};
  const reporter = createReporterService({
    db,
    config: reporterConfig,
    readSnapshot: (partyId) => {
      if (!snapshotHolder.reader) {
        throw new Error("Snapshot reader is not ready");
      }
      return snapshotHolder.reader.public(partyId);
    },
  });
  const snapshotReader = createSnapshotReader(db, lobby, reporter);
  snapshotHolder.reader = snapshotReader;
  app.addHook("preClose", () => {
    reporter.stop();
  });

  app.addHook("onRequest", async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
  });
  registerRateLimit(app, rateLimitConfig);
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof LobbyError) {
      return reply
        .code(error.statusCode)
        .send({ error: error.code, message: error.message });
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

  registerTradingRoutes(app, db, lobby.repository);
  registerMissionRoutes(app, db, lobby.repository);
  registerMarketRoutes(app, db, lobby.repository);
  registerSnapshotRoutes(app, snapshotReader);
  registerReporterRoutes(app, lobby.repository, reporter);
  registerRevisionStream(app, db);

  app.post("/", { prefixTrailingSlash: "no-slash" }, (request, reply) => {
    const body = requireFields(request.body);
    requireHostSecret(config.hostSecret, body.hostSecret);
    const name = requireName(body.name, 80, "Sällskapets namn");
    const publicBaseUrl =
      body.publicBaseUrl === undefined || body.publicBaseUrl === ""
        ? defaultBaseUrl
        : requirePublicBaseUrl(body.publicBaseUrl);
    const hasTemplate =
      body.templateId !== undefined || body.templateVersion !== undefined;
    const template = hasTemplate
      ? requireTemplateVersion(db, body.templateId, body.templateVersion)
      : undefined;
    const { party, scoped, token } = lobby.createParty(
      name,
      publicBaseUrl,
      template,
    );
    return reply.code(201).send({ ...lobby.projectHost(party, scoped), token });
  });

  app.post("/join", (request, reply) => {
    const body = requireFields(request.body);
    const code = requireJoinCode(body.joinCode);
    const participantName = requireName(body.name, 50, "Spelarnamnet");
    const companyName = requireName(body.companyName, 60, "Bolagsnamnet");
    const { party, scoped, session, token } = lobby.join(
      code,
      participantName,
      companyName,
    );
    return reply
      .code(201)
      .send({ ...lobby.projectPlayer(party, scoped, session), token });
  });

  app.post("/recover", (request) => {
    const code = requireJoinCode(requireFields(request.body).joinCode);
    const party = lobby.requireParty(
      lobby.repository.findPartyByJoinCode(code),
    );
    const scoped = scope(party.id);
    const session = requireRoleSession(
      scoped,
      request.headers.authorization,
      "player",
    );
    return lobby.projectPlayer(party, scoped, session);
  });

  app.post("/host-session", (request) => {
    const body = requireFields(request.body);
    requireHostSecret(config.hostSecret, body.hostSecret);
    const code = requireJoinCode(body.joinCode);
    const party = lobby.requireParty(
      lobby.repository.findPartyByJoinCode(code),
    );
    const token = issueSession(
      db,
      party.id,
      "host",
      null,
      new Date().toISOString(),
    );
    return { ...lobby.projectHost(party, scope(party.id)), token };
  });

  app.get<{ Params: { joinCode: string } }>("/by-code/:joinCode", (request) => {
    const code = requireJoinCode(request.params.joinCode);
    const party = lobby.requireParty(
      lobby.repository.findPartyByJoinCode(code),
    );
    return { id: party.id };
  });

  app.get<{ Params: PartyParams }>("/:partyId/public", (request) => {
    const scoped = scope(request.params.partyId);
    return lobby.projectPublic(lobby.requireParty(scoped.getParty()), scoped);
  });

  app.get<{ Params: PartyParams }>(
    "/:partyId/join-qr",
    async (request, reply) => {
      const scoped = scope(request.params.partyId);
      const { joinUrl } = lobby.projectPublic(
        lobby.requireParty(scoped.getParty()),
        scoped,
      );
      const image = await toBuffer(joinUrl, { width: 384, margin: 4 });
      reply.type("image/png");
      return image;
    },
  );

  app.get<{ Params: PartyParams }>("/:partyId/host", (request) => {
    const scoped = scope(request.params.partyId);
    requireRoleSession(scoped, request.headers.authorization, "host");
    return lobby.projectHost(lobby.requireParty(scoped.getParty()), scoped);
  });

  app.get<{ Params: PartyParams }>("/:partyId/player", (request) => {
    const scoped = scope(request.params.partyId);
    const session = requireRoleSession(
      scoped,
      request.headers.authorization,
      "player",
    );
    return lobby.projectPlayer(
      lobby.requireParty(scoped.getParty()),
      scoped,
      session,
    );
  });

  app.post<{ Params: PartyParams }>("/:partyId/music", (request) => {
    const { partyId } = request.params;
    requireRoleSession(scope(partyId), request.headers.authorization, "host");
    updatePartyMusic(db, partyId, request.body);
    const scoped = scope(partyId);
    return lobby.projectHost(lobby.requireParty(scoped.getParty()), scoped);
  });

  app.get<{ Params: PartyParams }>(
    "/:partyId/music-qr",
    async (request, reply) => {
      const scoped = scope(request.params.partyId);
      lobby.requireParty(scoped.getParty());
      const music = readVisiblePartyMusic(db, request.params.partyId);
      if (!music) {
        throw new LobbyError(
          404,
          "music_unavailable",
          "Ingen Spotify Jam-länk visas just nu.",
        );
      }
      const image = await toBuffer(music.invitationUrl, {
        width: 384,
        margin: 4,
        errorCorrectionLevel: "M",
      });
      reply.header("Cache-Control", "no-store");
      reply.type("image/png");
      return image;
    },
  );

  app.post<{ Params: PartyParams }>("/:partyId/restart", (request) => {
    const { partyId } = request.params;
    requireRoleSession(scope(partyId), request.headers.authorization, "host");
    return lobby.restart(partyId, request.body);
  });

  app.post<{ Params: PartyParams }>("/:partyId/next-game-link", (request) => {
    const { partyId } = request.params;
    requireRoleSession(scope(partyId), request.headers.authorization, "host");
    return lobby.setNextGameLink(partyId, request.body);
  });

  app.post<{ Params: PartyParams }>("/:partyId/roster", (request) => {
    const { partyId } = request.params;
    requireRoleSession(scope(partyId), request.headers.authorization, "host");
    const { locked } = requireFields(request.body);
    if (typeof locked !== "boolean") {
      throw new LobbyError(
        400,
        "invalid_roster",
        "Deltagarlistans status är ogiltig.",
      );
    }

    const { party, scoped } = lobby.setRoster(partyId, locked);
    return lobby.projectHost(party, scoped);
  });

  app.post<{ Params: PartyParams }>("/:partyId/settings", (request) => {
    const { partyId } = request.params;
    requireRoleSession(scope(partyId), request.headers.authorization, "host");
    try {
      writePartySettings(db, partyId, request.body);
    } catch (error) {
      if (error instanceof RangeError) {
        throw new LobbyError(
          400,
          "invalid_settings",
          "Kontrollera valda uppdragspaket.",
        );
      }
      throw error;
    }
    const scoped = scope(partyId);
    return lobby.projectHost(lobby.requireParty(scoped.getParty()), scoped);
  });

  app.post<{ Params: PartyParams }>("/:partyId/apply-template", (request) => {
    const { partyId } = request.params;
    requireRoleSession(scope(partyId), request.headers.authorization, "host");
    const { templateId, templateVersion } = requireFields(request.body);
    try {
      applyTemplateToParty(db, partyId, templateId, templateVersion);
    } catch (error) {
      if (error instanceof RangeError) {
        throw new LobbyError(400, "invalid_template", "Mallen är ogiltig.");
      }
      throw error;
    }
    const scoped = scope(partyId);
    return lobby.projectHost(lobby.requireParty(scoped.getParty()), scoped);
  });
}
