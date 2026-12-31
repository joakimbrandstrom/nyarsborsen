import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import type { Repository } from "../db/repository.js";
import { LobbyError } from "../lobby/errors.js";
import { requireRoleSession } from "../lobby/session.js";
import { createClosingService } from "./closing.js";
import { archiveParty } from "./archive.js";
import { previewCorrection, settleCorrection } from "./corrections.js";
import {
  announceDividend,
  previewDividend,
  settleDividend,
} from "./dividends.js";
import {
  cancelGame,
  closeGame,
  createGame,
  listGames,
  previewGame,
  settleGame,
  startGame,
} from "./games.js";
import { withMarketErrors } from "./http-errors.js";
import { createOptionalEvents } from "./optional-events.js";
import { configureMarketRules } from "./rules.js";
import { createShareholderMeetings } from "./shareholder-meetings.js";
import { changeMarketStatus } from "./status.js";

type PartyParams = { partyId: string };
type GameParams = PartyParams & { gameId: string };
type DividendParams = PartyParams & { dividendId: string };
type OptionalEventParams = PartyParams & { eventId: string };
type ShareholderMeetingParams = PartyParams & { meetingId: string };

export interface MarketReporterNotifier {
  onPartyClosed(partyId: string): void;
}

export function registerMarketRoutes(
  app: FastifyInstance,
  db: DatabaseSync,
  repository: Repository,
  reporter?: MarketReporterNotifier,
) {
  const closing = createClosingService(db);
  const optionalEvents = createOptionalEvents(db);
  const shareholderMeetings = createShareholderMeetings(db);

  function asHost<T>(
    partyId: string,
    authorization: string | undefined,
    run: () => T,
  ) {
    requireRoleSession(repository.forParty(partyId), authorization, "host");
    return withMarketErrors(run);
  }

  function asPlayer<T>(
    partyId: string,
    authorization: string | undefined,
    run: (participantId: string) => T,
  ) {
    const session = requireRoleSession(
      repository.forParty(partyId),
      authorization,
      "player",
    );
    return withMarketErrors(() => run(session.participantId));
  }

  app.post<{ Params: PartyParams }>("/:partyId/market/status", (request) => {
    const { partyId } = request.params;
    return asHost(partyId, request.headers.authorization, () =>
      changeMarketStatus(db, partyId, request.body),
    );
  });

  app.post<{ Params: PartyParams }>("/:partyId/market/close", (request) => {
    const { partyId } = request.params;
    return asHost(partyId, request.headers.authorization, () => {
      const result = closing.close(repository.forParty(partyId), request.body);
      reporter?.onPartyClosed(partyId);
      return result;
    });
  });

  app.post<{ Params: PartyParams }>("/:partyId/archive", (request) => {
    const { partyId } = request.params;
    return asHost(partyId, request.headers.authorization, () =>
      archiveParty(db, repository.forParty(partyId), request.body),
    );
  });

  app.get<{ Params: PartyParams }>(
    "/:partyId/market/export",
    (request, reply) => {
      const { partyId } = request.params;
      const exportData = asHost(partyId, request.headers.authorization, () =>
        closing.export(repository.forParty(partyId)),
      );
      return reply
        .header(
          "Content-Disposition",
          'attachment; filename="nyarsborsen-slutresultat.json"',
        )
        .type("application/json")
        .send(exportData);
    },
  );

  app.post<{ Params: PartyParams }>("/:partyId/market/rules", (request) => {
    const { partyId } = request.params;
    return asHost(partyId, request.headers.authorization, () => {
      try {
        return configureMarketRules(db, partyId, request.body);
      } catch (error) {
        if (error instanceof RangeError) {
          throw new LobbyError(
            400,
            "invalid_rules",
            "Kontrollera startbelopp, kursgolv och att ändringarna ligger inom de valda gränserna.",
          );
        }
        throw error;
      }
    });
  });

  app.get<{ Params: PartyParams }>("/:partyId/games", (request) => {
    const { partyId } = request.params;
    return asHost(partyId, request.headers.authorization, () =>
      listGames(db, partyId),
    );
  });

  app.post<{ Params: PartyParams }>("/:partyId/games", (request) => {
    const { partyId } = request.params;
    return asHost(partyId, request.headers.authorization, () =>
      createGame(db, partyId, request.body),
    );
  });

  app.post<{ Params: GameParams }>(
    "/:partyId/games/:gameId/start",
    (request) => {
      const { partyId, gameId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        startGame(db, partyId, gameId, request.body),
      );
    },
  );

  app.post<{ Params: GameParams }>(
    "/:partyId/games/:gameId/close",
    (request) => {
      const { partyId, gameId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        closeGame(db, partyId, gameId, request.body),
      );
    },
  );

  app.post<{ Params: GameParams }>(
    "/:partyId/games/:gameId/cancel",
    (request) => {
      const { partyId, gameId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        cancelGame(db, partyId, gameId, request.body),
      );
    },
  );

  app.post<{ Params: GameParams }>(
    "/:partyId/games/:gameId/preview",
    (request) => {
      const { partyId, gameId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        previewGame(db, partyId, gameId, request.body),
      );
    },
  );

  app.post<{ Params: GameParams }>(
    "/:partyId/games/:gameId/settle",
    (request) => {
      const { partyId, gameId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        settleGame(db, partyId, gameId, request.body),
      );
    },
  );

  app.get<{ Params: PartyParams }>("/:partyId/optional-events", (request) => {
    const { partyId } = request.params;
    return asHost(partyId, request.headers.authorization, () =>
      optionalEvents.list(partyId),
    );
  });

  app.post<{ Params: PartyParams }>(
    "/:partyId/optional-events/launch",
    (request) => {
      const { partyId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        optionalEvents.launch(partyId, request.body),
      );
    },
  );

  app.post<{ Params: OptionalEventParams }>(
    "/:partyId/optional-events/:eventId/preview",
    (request) => {
      const { partyId, eventId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        optionalEvents.preview(partyId, eventId, request.body),
      );
    },
  );

  app.post<{ Params: OptionalEventParams }>(
    "/:partyId/optional-events/:eventId/settle",
    (request) => {
      const { partyId, eventId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        optionalEvents.settle(partyId, eventId, request.body),
      );
    },
  );

  for (const action of ["cancel", "skip"] as const) {
    app.post<{ Params: OptionalEventParams }>(
      `/:partyId/optional-events/:eventId/${action}`,
      (request) => {
        const { partyId, eventId } = request.params;
        return asHost(partyId, request.headers.authorization, () =>
          optionalEvents.finalizeWithoutAdjustment(
            partyId,
            eventId,
            action === "cancel" ? "cancelled" : "skipped",
            request.body,
          ),
        );
      },
    );
  }

  app.get<{ Params: PartyParams }>(
    "/:partyId/shareholder-meetings",
    (request) => {
      const { partyId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        shareholderMeetings.list(partyId),
      );
    },
  );

  app.post<{ Params: PartyParams }>(
    "/:partyId/shareholder-meetings/launch",
    (request) => {
      const { partyId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        shareholderMeetings.launch(partyId, request.body),
      );
    },
  );

  app.post<{ Params: ShareholderMeetingParams }>(
    "/:partyId/shareholder-meetings/:meetingId/vote",
    (request) => {
      const { partyId, meetingId } = request.params;
      return asPlayer(partyId, request.headers.authorization, (participantId) =>
        shareholderMeetings.vote(
          partyId,
          meetingId,
          participantId,
          request.body,
        ),
      );
    },
  );

  app.post<{ Params: ShareholderMeetingParams }>(
    "/:partyId/shareholder-meetings/:meetingId/decline",
    (request) => {
      const { partyId, meetingId } = request.params;
      return asPlayer(partyId, request.headers.authorization, (participantId) =>
        shareholderMeetings.decline(
          partyId,
          meetingId,
          participantId,
          request.body,
        ),
      );
    },
  );

  app.post<{ Params: ShareholderMeetingParams }>(
    "/:partyId/shareholder-meetings/:meetingId/close",
    (request) => {
      const { partyId, meetingId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        shareholderMeetings.close(partyId, meetingId, request.body),
      );
    },
  );

  app.post<{ Params: ShareholderMeetingParams }>(
    "/:partyId/shareholder-meetings/:meetingId/cancel",
    (request) => {
      const { partyId, meetingId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        shareholderMeetings.cancel(partyId, meetingId, request.body),
      );
    },
  );

  app.post<{ Params: ShareholderMeetingParams }>(
    "/:partyId/shareholder-meetings/:meetingId/outcome",
    (request) => {
      const { partyId, meetingId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        shareholderMeetings.recordOutcome(partyId, meetingId, request.body),
      );
    },
  );

  app.post<{ Params: PartyParams }>(
    "/:partyId/market/dividends/preview",
    (request) => {
      const { partyId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        previewDividend(db, partyId, request.body),
      );
    },
  );

  app.post<{ Params: PartyParams }>(
    "/:partyId/market/dividends/announce",
    (request) => {
      const { partyId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        announceDividend(db, partyId, request.body),
      );
    },
  );

  app.post<{ Params: DividendParams }>(
    "/:partyId/market/dividends/:dividendId/settle",
    (request) => {
      const { partyId, dividendId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        settleDividend(db, partyId, dividendId, request.body),
      );
    },
  );

  app.post<{ Params: PartyParams }>(
    "/:partyId/market/corrections/preview",
    (request) => {
      const { partyId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        previewCorrection(db, partyId, request.body),
      );
    },
  );

  app.post<{ Params: PartyParams }>(
    "/:partyId/market/corrections/settle",
    (request) => {
      const { partyId } = request.params;
      return asHost(partyId, request.headers.authorization, () =>
        settleCorrection(db, partyId, request.body),
      );
    },
  );
}
