import { randomInt, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  HostNextGameLink,
  LobbyHost,
  LobbyPlayer,
  MarketStatusSummary,
  NextGameLink,
  PublicParty,
} from "@nyarsborsen/shared/lobby";
import {
  DEFAULT_MARKET_RULES,
  validateMarketRules,
  validatePartySettings,
  type MarketRules,
  type PartySettings,
  type PartyTemplateVersion,
} from "@nyarsborsen/shared";
import {
  getMissionPackVersion,
  readPartySettings,
  requireTemplateVersion,
} from "../content/store.js";
import { transaction } from "../db/database.js";
import {
  createRepository,
  type PartyRecord,
  type PartyRepository,
  type SessionRecord,
} from "../db/repository.js";
import { readEffectiveMarketState } from "../market/market-state.js";
import { readMarketRules } from "../market/rules.js";
import { requireMarketKey } from "../market/status.js";
import { readHostPartyMusic, readVisiblePartyMusic } from "../music/store.js";
import { LobbyError } from "./errors.js";
import { issueSession } from "./session.js";
import {
  nameKey,
  requireFields,
  requireName,
  requirePublicBaseUrl,
} from "./validation.js";

const joinCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function createJoinCode(): string {
  return Array.from(
    { length: 6 },
    () => joinCodeAlphabet[randomInt(joinCodeAlphabet.length)],
  ).join("");
}

export interface LobbyConfig {
  hostSecret?: string;
  publicBaseUrl?: string;
}

export function createLobby(db: DatabaseSync, fallbackBaseUrl: string) {
  const repository = createRepository(db);

  function requireParty(party: PartyRecord | undefined): PartyRecord {
    if (!party)
      throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");
    return party;
  }

  function joinUrlFor(party: PartyRecord): string {
    const joinUrl = new URL("/play", party.publicBaseUrl ?? fallbackBaseUrl);
    joinUrl.searchParams.set("code", party.joinCode);
    return joinUrl.toString();
  }

  function requireAvailableMissionPacks(settings: PartySettings): void {
    for (const { packId, version } of settings.missionPacks) {
      if (!getMissionPackVersion(db, packId, version)) {
        throw new LobbyError(
          400,
          "invalid_settings",
          "Uppdragspaketet finns inte eller är ogiltigt.",
        );
      }
    }
  }

  function resolveRestartNameAndBaseUrl(
    values: Record<string, unknown>,
    source: PartyRecord,
  ) {
    const name =
      values.name === undefined
        ? source.name
        : requireName(values.name, 80, "Sällskapets namn");
    const requestedPublicBaseUrl =
      values.publicBaseUrl === undefined || values.publicBaseUrl === ""
        ? null
        : requirePublicBaseUrl(values.publicBaseUrl);
    const publicBaseUrl =
      requestedPublicBaseUrl ?? source.publicBaseUrl ?? fallbackBaseUrl;
    return { name, requestedPublicBaseUrl, publicBaseUrl };
  }

  function resolveRestartRulesAndSettings(
    values: Record<string, unknown>,
    source: PartyRecord,
  ) {
    const hasTemplate =
      values.templateId !== undefined || values.templateVersion !== undefined;
    let rules: MarketRules;
    let settings: PartySettings;
    let templateRef: { templateId: string; version: number } | null = null;
    if (hasTemplate) {
      const template = requireTemplateVersion(
        db,
        values.templateId,
        values.templateVersion,
      );
      rules = template.marketRules;
      settings = template.settings;
      templateRef = {
        templateId: template.templateId,
        version: template.version,
      };
    } else {
      rules = readMarketRules(source.rulesJson);
      settings = readPartySettings(source.settingsJson);
      if (source.templateId && source.templateVersion) {
        templateRef = {
          templateId: source.templateId,
          version: source.templateVersion,
        };
      }
    }
    if (values.marketRules !== undefined) {
      try {
        rules = validateMarketRules(values.marketRules);
      } catch {
        throw new LobbyError(
          400,
          "invalid_rules",
          "Kontrollera startbelopp, kursgolv och att ändringarna ligger inom de valda gränserna.",
        );
      }
      templateRef = null;
    }
    if (values.settings !== undefined) {
      try {
        settings = validatePartySettings(values.settings);
      } catch {
        throw new LobbyError(
          400,
          "invalid_settings",
          "Kontrollera valda uppdragspaket.",
        );
      }
      templateRef = null;
    }
    requireAvailableMissionPacks(settings);
    return { rules, settings, templateRef };
  }

  function resolveExistingRestart(
    existing: NonNullable<ReturnType<typeof readRestartRow>>,
    key: string,
    requestJson: string,
    sourcePartyId: string,
  ) {
    if (existing.idempotencyKey !== key) {
      throw new LobbyError(
        409,
        "restart_already_started",
        "Ett nytt spel har redan startats från det här sällskapet.",
      );
    }
    if (existing.requestJson !== requestJson) {
      throw new LobbyError(
        409,
        "request_conflict",
        "Bekräftelsekoden har redan använts.",
      );
    }
    const nextScoped = repository.forParty(existing.nextPartyId);
    const nextParty = requireParty(nextScoped.getParty());
    const token = issueSession(
      db,
      nextParty.id,
      "host",
      null,
      new Date().toISOString(),
    );
    return {
      ...projectHost(nextParty, nextScoped),
      token,
      previousPartyId: sourcePartyId,
    };
  }

  function requireRestartableParty(
    source: PartyRecord,
    expectedRevision: number,
  ): void {
    if (source.state !== "closed" && source.state !== "archived") {
      throw new LobbyError(
        409,
        "restart_unavailable",
        "Stäng börsen permanent innan du startar ett nytt spel.",
      );
    }
    if (source.revision !== expectedRevision) {
      throw new LobbyError(
        409,
        "stale_market_revision",
        "Börsläget har ändrats. Kontrollera läget innan du startar ett nytt spel.",
      );
    }
  }

  function uniqueJoinCode(): string {
    let joinCode = createJoinCode();
    while (repository.findPartyByJoinCode(joinCode))
      joinCode = createJoinCode();
    return joinCode;
  }

  function readRestartRow(sourcePartyId: string) {
    return db
      .prepare(
        `SELECT next_party_id AS nextPartyId,
          idempotency_key AS idempotencyKey,
          request_json AS requestJson,
          share_next_game AS shareNextGame
         FROM party_restarts WHERE source_party_id = ?`,
      )
      .get(sourcePartyId) as
      | {
          nextPartyId: string;
          idempotencyKey: string;
          requestJson: string;
          shareNextGame: 0 | 1;
        }
      | undefined;
  }

  function projectNextGame(
    sourcePartyId: string,
    includeHidden: boolean,
  ): HostNextGameLink | null {
    const restart = readRestartRow(sourcePartyId);
    if (!restart) return null;
    if (!includeHidden && restart.shareNextGame !== 1) return null;
    const next = repository.forParty(restart.nextPartyId).getParty();
    if (!next) return null;
    return {
      partyId: next.id,
      name: next.name,
      joinCode: next.joinCode,
      joinUrl: joinUrlFor(next),
      state: next.state,
      visible: restart.shareNextGame === 1,
    };
  }

  function publicNextGame(sourcePartyId: string): NextGameLink | null {
    const next = projectNextGame(sourcePartyId, false);
    if (!next) return null;
    return {
      partyId: next.partyId,
      name: next.name,
      joinCode: next.joinCode,
      joinUrl: next.joinUrl,
      state: next.state,
    };
  }

  function projectPublic(
    party: PartyRecord,
    scoped: PartyRepository,
  ): PublicParty {
    const joinUrl = joinUrlFor(party);
    const participantNames = new Map(
      scoped.listParticipants().map(({ id, name }) => [id, name]),
    );
    const market = readEffectiveMarketState(db, party.id, party.state);
    const marketStatus: MarketStatusSummary = {
      state: market.state,
      tradingOpen: market.tradingOpen,
      manualHalt: market.manualHalt,
      activityHalt: market.activityHalt,
      canReopen: market.canReopen,
      activeActivity: market.activeActivity,
    };
    return {
      id: party.id,
      name: party.name,
      state: market.state,
      rosterLocked: party.rosterLocked,
      revision: party.revision,
      joinCode: party.joinCode,
      joinUrl: joinUrl.toString(),
      marketRules: readMarketRules(party.rulesJson),
      companies: scoped
        .listCompanies()
        .map(({ id, ownerId, name, initialQuote, quote, quoteRevision }) => ({
          id,
          name,
          ceoName: participantNames.get(ownerId) ?? name,
          initialQuote,
          quote,
          quoteRevision,
        })),
      marketStatus,
      music: readVisiblePartyMusic(db, party.id),
    };
  }

  function projectHost(party: PartyRecord, scoped: PartyRepository): LobbyHost {
    const companyNames = new Map(
      scoped.listCompanies().map((company) => [company.ownerId, company.name]),
    );
    return {
      party: projectPublic(party, scoped),
      participants: scoped.listParticipants().map(({ id, name }) => ({
        id,
        name,
        companyName: companyNames.get(id) ?? null,
      })),
      settings: readPartySettings(party.settingsJson),
      template:
        party.templateId && party.templateVersion
          ? {
              templateId: party.templateId,
              version: party.templateVersion,
            }
          : null,
      nextGame: projectNextGame(party.id, true),
      music: readHostPartyMusic(db, party.id),
    };
  }

  return {
    repository,
    requireParty,
    projectPublic,
    projectHost,
    projectPublicNextGame: publicNextGame,

    projectPlayer(
      party: PartyRecord,
      scoped: PartyRepository,
      session: SessionRecord & { role: "player" },
    ): LobbyPlayer {
      const participant = scoped.getParticipant(session.participantId);
      const company = scoped
        .listCompanies()
        .find(({ ownerId }) => ownerId === session.participantId);
      if (!participant || !company) {
        throw new LobbyError(
          401,
          "invalid_session",
          "Spelarsessionen är inte längre tillgänglig.",
        );
      }
      const { id, name, initialQuote, quote, quoteRevision } = company;
      return {
        party: projectPublic(party, scoped),
        player: {
          id: participant.id,
          name: participant.name,
          company: {
            id,
            name,
            ceoName: participant.name,
            initialQuote,
            quote,
            quoteRevision,
          },
        },
      };
    },

    createParty(
      name: string,
      publicBaseUrl: string,
      template?: PartyTemplateVersion,
    ) {
      return transaction(db, () => {
        let joinCode = createJoinCode();
        while (repository.findPartyByJoinCode(joinCode))
          joinCode = createJoinCode();

        const id = randomUUID();
        const now = new Date().toISOString();
        const rulesJson = template
          ? JSON.stringify(template.marketRules)
          : JSON.stringify(validateMarketRules(DEFAULT_MARKET_RULES));
        const settingsJson = template
          ? JSON.stringify(template.settings)
          : "{}";
        db.prepare(
          `INSERT INTO parties
            (id, join_code, name, public_base_url, rules_json, settings_json,
             template_id, template_version, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          joinCode,
          name,
          publicBaseUrl,
          rulesJson,
          settingsJson,
          template?.templateId ?? null,
          template?.version ?? null,
          now,
        );
        const token = issueSession(db, id, "host", null, now);
        const scoped = repository.forParty(id);
        return { party: requireParty(scoped.getParty()), scoped, token };
      });
    },

    join(joinCode: string, participantName: string, companyName: string) {
      return transaction(db, () => {
        const party = requireParty(repository.findPartyByJoinCode(joinCode));
        if (party.rosterLocked || party.state !== "lobby") {
          throw new LobbyError(
            409,
            "registration_closed",
            "Anmälan är stängd. Använd din återställningskod om du redan har gått med.",
          );
        }

        const participantNameKey = nameKey(participantName);
        if (
          db
            .prepare(
              "SELECT 1 FROM participants WHERE party_id = ? AND name_key = ?",
            )
            .get(party.id, participantNameKey)
        ) {
          throw new LobbyError(
            409,
            "participant_name_taken",
            "Spelarnamnet används redan.",
          );
        }
        const companyNameKey = nameKey(companyName);
        if (
          db
            .prepare(
              "SELECT 1 FROM companies WHERE party_id = ? AND name_key = ?",
            )
            .get(party.id, companyNameKey)
        ) {
          throw new LobbyError(
            409,
            "company_name_taken",
            "Bolagsnamnet används redan.",
          );
        }

        const participantId = randomUUID();
        const companyId = randomUUID();
        const { initialQuote, initialCash } = readMarketRules(party.rulesJson);
        const now = new Date().toISOString();
        db.prepare(
          "INSERT INTO participants (party_id, id, name, name_key, joined_at) VALUES (?, ?, ?, ?, ?)",
        ).run(
          party.id,
          participantId,
          participantName,
          participantNameKey,
          now,
        );
        db.prepare(
          "INSERT INTO companies (party_id, id, owner_id, name, name_key, initial_quote, quote) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ).run(
          party.id,
          companyId,
          participantId,
          companyName,
          companyNameKey,
          initialQuote,
          initialQuote,
        );
        db.prepare(
          "INSERT INTO price_points (party_id, company_id, revision, quote, created_at) VALUES (?, ?, 0, ?, ?)",
        ).run(party.id, companyId, initialQuote, now);
        db.prepare(
          "INSERT INTO cash_entries (party_id, participant_id, id, kind, delta, created_at) VALUES (?, ?, ?, 'starting_cash', ?, ?)",
        ).run(party.id, participantId, randomUUID(), initialCash, now);
        db.prepare(
          "UPDATE parties SET revision = revision + 1 WHERE id = ?",
        ).run(party.id);

        const token = issueSession(db, party.id, "player", participantId, now);
        const scoped = repository.forParty(party.id);
        const session = {
          partyId: party.id,
          participantId,
          role: "player" as const,
          createdAt: now,
        };
        return {
          party: requireParty(scoped.getParty()),
          scoped,
          session,
          token,
        };
      });
    },

    setRoster(partyId: string, locked: boolean) {
      return transaction(db, () => {
        const scoped = repository.forParty(partyId);
        const party = requireParty(scoped.getParty());
        if (party.state !== "lobby") {
          throw new LobbyError(
            409,
            "market_started",
            "Deltagarlistan kan bara ändras innan börsen öppnar.",
          );
        }
        if (party.rosterLocked !== locked) {
          db.prepare(
            "UPDATE parties SET roster_locked = ?, revision = revision + 1 WHERE id = ?",
          ).run(Number(locked), partyId);
        }
        return { party: requireParty(scoped.getParty()), scoped };
      });
    },

    restart(sourcePartyId: string, input: unknown) {
      const values = requireFields(input);
      const { expectedRevision, idempotencyKey } = values;
      if (
        typeof expectedRevision !== "number" ||
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 0
      ) {
        throw new LobbyError(
          400,
          "invalid_revision",
          "Bekräftelsen saknar en giltig börsrevision.",
        );
      }
      const key = requireMarketKey(idempotencyKey);
      if (
        values.shareNextGame !== undefined &&
        typeof values.shareNextGame !== "boolean"
      ) {
        throw new LobbyError(
          400,
          "invalid_restart",
          "Kontrollera inställningarna för det nya spelet.",
        );
      }
      const shareNextGame = values.shareNextGame === true;

      return transaction(db, () => {
        const scoped = repository.forParty(sourcePartyId);
        const source = requireParty(scoped.getParty());
        const { name, requestedPublicBaseUrl, publicBaseUrl } =
          resolveRestartNameAndBaseUrl(values, source);
        const { rules, settings, templateRef } = resolveRestartRulesAndSettings(
          values,
          source,
        );
        const requestJson = JSON.stringify({
          expectedRevision,
          name,
          publicBaseUrl: requestedPublicBaseUrl,
          marketRules: rules,
          settings,
          templateId: templateRef?.templateId ?? null,
          templateVersion: templateRef?.version ?? null,
          shareNextGame,
        });
        const existing = readRestartRow(sourcePartyId);
        if (existing) {
          return resolveExistingRestart(
            existing,
            key,
            requestJson,
            sourcePartyId,
          );
        }

        requireRestartableParty(source, expectedRevision);

        const joinCode = uniqueJoinCode();
        const id = randomUUID();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO parties
            (id, join_code, name, public_base_url, rules_json, settings_json,
             template_id, template_version, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          joinCode,
          name,
          publicBaseUrl,
          JSON.stringify(rules),
          JSON.stringify(settings),
          templateRef?.templateId ?? null,
          templateRef?.version ?? null,
          now,
        );
        db.prepare(
          `INSERT INTO party_restarts
            (source_party_id, next_party_id, idempotency_key, request_json,
             share_next_game, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          sourcePartyId,
          id,
          key,
          requestJson,
          Number(shareNextGame),
          now,
          now,
        );
        const token = issueSession(db, id, "host", null, now);
        const nextScoped = repository.forParty(id);
        return {
          ...projectHost(requireParty(nextScoped.getParty()), nextScoped),
          token,
          previousPartyId: sourcePartyId,
        };
      });
    },

    setNextGameLink(sourcePartyId: string, input: unknown) {
      const { visible } = requireFields(input);
      if (typeof visible !== "boolean") {
        throw new LobbyError(
          400,
          "invalid_link_visibility",
          "Ange om länken ska visas eller inte.",
        );
      }
      return transaction(db, () => {
        const scoped = repository.forParty(sourcePartyId);
        const source = requireParty(scoped.getParty());
        if (source.state !== "closed" && source.state !== "archived") {
          throw new LobbyError(
            409,
            "restart_unavailable",
            "Länken är bara tillgänglig efter att börsen har stängt.",
          );
        }
        if (!readRestartRow(sourcePartyId)) {
          throw new LobbyError(
            409,
            "no_next_game",
            "Det finns inget nytt spel att länka till.",
          );
        }
        db.prepare(
          `UPDATE party_restarts
           SET share_next_game = ?, updated_at = ?
           WHERE source_party_id = ?`,
        ).run(Number(visible), new Date().toISOString(), sourcePartyId);
        return projectHost(source, scoped);
      });
    },
  };
}
