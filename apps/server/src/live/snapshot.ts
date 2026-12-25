import type {
  HostSnapshot,
  MarketHistory,
  MarketNews,
  PlayerSnapshot,
  PublicSnapshot,
  Standing,
} from "@nyarsborsen/shared/live";
import type { PublicParty } from "@nyarsborsen/shared/lobby";
import type { DatabaseSync } from "node:sqlite";
import type { PartyRepository } from "../db/repository.js";
import type { createLobby } from "../lobby/service.js";
import { requireRoleSession } from "../lobby/session.js";
import { listGames, type GameRecord } from "../market/games.js";
import { createMissionReader } from "../missions/read.js";
import { getPortfolio } from "../trading/service.js";

const newsLimit = 50;
const historyLimit = 60;

type NewsRow = Omit<MarketNews, "changes"> & {
  companyId: string | null;
  beforeQuote: number | null;
  quote: number | null;
};

type HistoryPoint = MarketHistory["points"][number];
type HistoryRow = HistoryPoint & { companyId: string };

type ValuationRow = {
  participantId: string;
  cash: bigint;
  quantity: bigint;
  quote: bigint;
};

export function createSnapshotReader(
  db: DatabaseSync,
  lobby: ReturnType<typeof createLobby>,
) {
  const missionReader = createMissionReader(db);
  const newsRows = db.prepare(`
    SELECT event.id, event.revision, event.kind,
      CASE WHEN event.kind = 'mission' THEN 'Ett hemligt uppdrag påverkade kursen.'
        ELSE event.reason END AS reason,
      event.created_at AS createdAt, point.company_id AS companyId,
      point.before_quote AS beforeQuote, point.quote
    FROM (
      SELECT party_id, id, revision, kind, reason, created_at
      FROM market_events WHERE party_id = ?
      ORDER BY revision DESC LIMIT ?
    ) AS event
    LEFT JOIN price_points AS point
      ON point.party_id = event.party_id AND point.event_id = event.id
    ORDER BY event.revision DESC, point.rowid
  `);

  const historyRows = db.prepare(`
    SELECT company_id AS companyId, revision, quote, created_at AS createdAt
    FROM (
      SELECT company_id, revision, quote, created_at,
        row_number() OVER (PARTITION BY company_id ORDER BY revision DESC) AS point_rank
      FROM price_points WHERE party_id = ?
    )
    WHERE point_rank <= ? ORDER BY company_id, revision
  `);

  const valuationRows = db.prepare(`
    SELECT participant_id AS participantId, delta AS cash, 0 AS quantity, 0 AS quote
    FROM cash_entries WHERE party_id = ?
    UNION ALL
    SELECT holding.participant_id, 0, holding.quantity, company.quote
    FROM holdings AS holding
    JOIN companies AS company
      ON company.party_id = holding.party_id AND company.id = holding.company_id
    WHERE holding.party_id = ? AND holding.quantity > 0
  `);
  valuationRows.setReadBigInts(true);

  function readNews(partyId: string): MarketNews[] {
    const news = new Map<string, MarketNews>();
    for (const row of newsRows.all(partyId, newsLimit) as NewsRow[]) {
      const {
        id,
        revision,
        kind,
        reason,
        createdAt,
        companyId,
        beforeQuote,
        quote,
      } = row;
      const item = news.get(id) ?? {
        id,
        revision,
        kind,
        reason,
        createdAt,
        changes: [],
      };
      if (companyId !== null && beforeQuote !== null && quote !== null) {
        item.changes.push({ companyId, beforeQuote, quote });
      }
      news.set(id, item);
    }
    return [...news.values()];
  }

  function readHistory(party: PublicParty): MarketHistory[] {
    const history = new Map<string, HistoryPoint[]>();
    for (const row of historyRows.all(party.id, historyLimit) as HistoryRow[]) {
      const { companyId, ...point } = row;
      const points = history.get(companyId) ?? [];
      points.push(point);
      history.set(companyId, points);
    }
    return party.companies.map(({ id }) => ({
      companyId: id,
      points: history.get(id) ?? [],
    }));
  }

  function readStandings(partyId: string, scoped: PartyRepository): Standing[] {
    const values = new Map<string, bigint>();
    for (const row of valuationRows.all(partyId, partyId) as ValuationRow[]) {
      const { participantId, cash, quantity, quote } = row;
      values.set(
        participantId,
        (values.get(participantId) ?? 0n) + cash + quantity * quote,
      );
    }

    return scoped
      .listCompanies()
      .map(({ id, name, ownerId }) => ({
        companyId: id,
        companyName: name,
        value: values.get(ownerId) ?? 0n,
      }))
      .sort((left, right) =>
        left.value === right.value ? 0 : left.value > right.value ? -1 : 1,
      )
      .map(({ value, ...company }) => ({
        ...company,
        netValue: value.toString(),
      }));
  }

  function project(
    party: PublicParty,
    scoped: PartyRepository,
    games: GameRecord[],
  ): PublicSnapshot {
    return {
      party,
      news: readNews(party.id),
      history: readHistory(party),
      standings: readStandings(party.id, scoped),
      announcedGames: games.filter(({ state }) => state === "announced"),
      revealedMissions: missionReader.revealed(party.id),
    };
  }

  return {
    public(partyId: string): PublicSnapshot {
      const scoped = lobby.repository.forParty(partyId);
      const party = lobby.projectPublic(
        lobby.requireParty(scoped.getParty()),
        scoped,
      );
      return project(party, scoped, listGames(db, partyId));
    },

    player(partyId: string, authorization: string | undefined): PlayerSnapshot {
      const scoped = lobby.repository.forParty(partyId);
      const session = requireRoleSession(scoped, authorization, "player");
      const { party, player } = lobby.projectPlayer(
        lobby.requireParty(scoped.getParty()),
        scoped,
        session,
      );
      return {
        ...project(party, scoped, listGames(db, partyId)),
        player,
        ...missionReader.player(partyId, session.participantId),
        portfolio: getPortfolio(db, partyId, session.participantId),
      };
    },

    host(partyId: string, authorization: string | undefined): HostSnapshot {
      const scoped = lobby.repository.forParty(partyId);
      requireRoleSession(scoped, authorization, "host");
      const { party, participants } = lobby.projectHost(
        lobby.requireParty(scoped.getParty()),
        scoped,
      );
      const games = listGames(db, partyId);
      return {
        ...project(party, scoped, games),
        participants,
        games,
        missions: missionReader.host(partyId),
      };
    },
  };
}
