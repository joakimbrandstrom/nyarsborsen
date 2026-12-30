import { randomInt, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  LobbyHost,
  LobbyPlayer,
  MarketStatusSummary,
  PublicParty,
} from "@nyarsborsen/shared/lobby";
import type { PartyTemplateVersion } from "@nyarsborsen/shared";
import { readPartySettings } from "../content/store.js";
import { transaction } from "../db/database.js";
import {
  createRepository,
  type PartyRecord,
  type PartyRepository,
  type SessionRecord,
} from "../db/repository.js";
import { readEffectiveMarketState } from "../market/market-state.js";
import { readMarketRules } from "../market/rules.js";
import { LobbyError } from "./errors.js";
import { issueSession } from "./session.js";
import { nameKey } from "./validation.js";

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

  function projectPublic(
    party: PartyRecord,
    scoped: PartyRepository,
  ): PublicParty {
    const joinUrl = new URL("/play", party.publicBaseUrl ?? fallbackBaseUrl);
    joinUrl.searchParams.set("code", party.joinCode);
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
    };
  }

  return {
    repository,
    requireParty,
    projectPublic,

    projectHost(party: PartyRecord, scoped: PartyRepository): LobbyHost {
      const companyNames = new Map(
        scoped
          .listCompanies()
          .map((company) => [company.ownerId, company.name]),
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
      };
    },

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
          : "{}";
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
  };
}
