import { DEFAULT_REPORTER_SETTINGS } from "@nyarsborsen/shared";
import type {
  ActivityResultSummary,
  CompanyTradeTotals,
  GameResultOutcome,
  HostSnapshot,
  MarketHistory,
  MarketNews,
  PlayerSnapshot,
  PublicSnapshot,
} from "@nyarsborsen/shared/live";
import type {
  HostReporterState,
  PublicReporterState,
} from "@nyarsborsen/shared/reporter";
import type { PublicParty } from "@nyarsborsen/shared/lobby";
import type { DatabaseSync } from "node:sqlite";
import type { PartyRepository } from "../db/repository.js";
import type { createLobby } from "../lobby/service.js";
import { requireRoleSession } from "../lobby/session.js";
import { createClosingService } from "../market/closing.js";
import { readMarketIndex } from "../market/market-index.js";
import {
  readAnnouncedDividends,
  readHostDividends,
  readPlayerDividendCredits,
} from "../market/dividends.js";
import { listGames, type GameRecord } from "../market/games.js";
import { createOptionalEventReader } from "../market/optional-events.js";
import { createShareholderMeetingReader } from "../market/shareholder-meetings.js";
import { createMissionReader } from "../missions/read.js";
import { getPortfolio } from "../trading/service.js";
import { createStandingsReader } from "../trading/standings.js";

const newsLimit = 50;

type NewsRow = Omit<
  MarketNews,
  "changes" | "winnerCompanyIds" | "placements" | "optionalEventId"
> & {
  companyId: string | null;
  beforeQuote: number | null;
  quote: number | null;
  optionalEventId: string | null;
};

type WinnerRow = { eventId: string; companyId: string };
type GamePlacementRow = {
  companyId: string;
  outcome: GameResultOutcome;
  impactBps: number | null;
  lastPlace: number;
  lastPlaceChoice: "rank" | "penalty" | null;
};
type PlacementRow = GamePlacementRow & { eventId: string };
type HostPlacementRow = Omit<PlacementRow, "eventId"> & { gameId: string };
type ActiveResultEventRow = {
  id: string;
  revision: number;
  reason: string;
  createdAt: string;
};
type ActiveResultChangeRow = {
  companyId: string;
  beforeQuote: number;
  quote: number;
};

type HistoryPoint = MarketHistory["points"][number];
type HistoryRow = HistoryPoint & { companyId: string };

export interface ReporterSnapshotSource {
  publicState(partyId: string): PublicReporterState;
  hostState(partyId: string): HostReporterState;
}

const emptyPublicReporter: PublicReporterState = {
  active: null,
  messages: [],
  closingReport: null,
  closingPending: false,
};
const emptyHostReporter: HostReporterState = {
  settings: { ...DEFAULT_REPORTER_SETTINGS },
  activeMessage: null,
  messages: [],
  closingReport: null,
  closingPending: false,
  llmConfigured: false,
  nextScheduledAt: null,
};

function gamePlacements(rows: readonly GamePlacementRow[]) {
  return rows.map((row) => ({
    companyId: row.companyId,
    outcome: row.outcome,
    impactBps: row.impactBps,
    lastPlace: row.lastPlace === 1,
    lastPlaceChoice: row.lastPlaceChoice,
  }));
}

export function createSnapshotReader(
  db: DatabaseSync,
  lobby: ReturnType<typeof createLobby>,
  reporter?: ReporterSnapshotSource,
) {
  const missionReader = createMissionReader(db);
  const optionalEventReader = createOptionalEventReader(db);
  const shareholderMeetingReader = createShareholderMeetingReader(db);
  const closing = createClosingService(db);
  const standingsReader = createStandingsReader(db);
  const newsRows = db.prepare(`
    SELECT event.id, event.revision, event.kind,
      CASE WHEN event.kind = 'mission' THEN 'Ett hemligt uppdrag påverkade kursen.'
        ELSE event.reason END AS reason,
      event.created_at AS createdAt, event.optional_event_id AS optionalEventId,
      point.company_id AS companyId,
      point.before_quote AS beforeQuote, point.quote
    FROM (
      SELECT party_id, id, revision, kind, reason, created_at, optional_event_id
      FROM market_events WHERE party_id = ?
      ORDER BY revision DESC LIMIT ?
    ) AS event
    LEFT JOIN price_points AS point
      ON point.party_id = event.party_id AND point.event_id = event.id
    ORDER BY event.revision DESC, point.rowid
  `);
  const winnerRows = db.prepare(`
    SELECT event.id AS eventId, result.company_id AS companyId
    FROM (
      SELECT party_id, id, revision, game_id
      FROM market_events
      WHERE party_id = ? AND kind = 'game' AND game_id IS NOT NULL
      ORDER BY revision DESC LIMIT ?
    ) AS event
    JOIN game_results AS result
      ON result.party_id = event.party_id
      AND result.game_id = event.game_id
      AND result.outcome = 'first'
    ORDER BY event.revision DESC, result.rowid
  `);
  const placementRows = db.prepare(`
    SELECT event.id AS eventId, result.company_id AS companyId, result.outcome,
      result.impact_bps AS impactBps, result.last_place AS lastPlace,
      result.last_place_choice AS lastPlaceChoice
    FROM (
      SELECT party_id, id, revision, game_id
      FROM market_events
      WHERE party_id = ? AND kind = 'game' AND game_id IS NOT NULL
      ORDER BY revision DESC LIMIT ?
    ) AS event
    JOIN game_results AS result
      ON result.party_id = event.party_id
      AND result.game_id = event.game_id
    ORDER BY event.revision DESC, result.rowid
  `);
  const hostPlacementRows = db.prepare(`
    SELECT game_id AS gameId, company_id AS companyId, outcome,
      impact_bps AS impactBps, last_place AS lastPlace,
      last_place_choice AS lastPlaceChoice
    FROM game_results WHERE party_id = ? ORDER BY rowid
  `);
  const settledAtRow = db.prepare(`
    SELECT settled_at AS settledAt FROM games WHERE party_id = ? AND id = ?
  `);
  const activeResultEventRow = db.prepare(`
    SELECT id, revision, reason, created_at AS createdAt
    FROM market_events
    WHERE party_id = ? AND kind = 'game' AND game_id = ?
    ORDER BY revision DESC
    LIMIT 1
  `);
  const activeResultPlacementRows = db.prepare(`
    SELECT company_id AS companyId, outcome, impact_bps AS impactBps,
      last_place AS lastPlace, last_place_choice AS lastPlaceChoice
    FROM game_results
    WHERE party_id = ? AND game_id = ?
    ORDER BY rowid
  `);
  const activeResultChangeRows = db.prepare(`
    SELECT company_id AS companyId, before_quote AS beforeQuote, quote
    FROM price_points
    WHERE party_id = ? AND event_id = ?
    ORDER BY rowid
  `);

  const dividendNewsRows = db.prepare(`
    SELECT id, settled_revision AS revision, reason, settled_at AS createdAt
    FROM dividends
    WHERE party_id = ? AND state = 'settled'
    ORDER BY settled_revision DESC, id
    LIMIT ?
  `);

  const historyRows = db.prepare(`
    SELECT company_id AS companyId, revision, quote, created_at AS createdAt
    FROM price_points
    WHERE party_id = ?
    ORDER BY company_id, revision
  `);
  const tradeRows = db.prepare(`
    -- Batches of at most 512 safe-integer quantities cannot overflow SQLite SUM.
    SELECT company_id AS companyId, side, SUM(quantity) AS quantity
    FROM trades WHERE party_id = ?
    GROUP BY company_id, side, (rowid >> 9)
  `);
  tradeRows.setReadBigInts(true);

  function readMarketNews(partyId: string): Map<string, MarketNews> {
    const news = new Map<string, MarketNews>();
    for (const row of newsRows.all(partyId, newsLimit) as NewsRow[]) {
      const item = news.get(row.id) ?? {
        id: row.id,
        revision: row.revision,
        kind: row.kind,
        reason: row.reason,
        createdAt: row.createdAt,
        ...(row.optionalEventId === null
          ? {}
          : { optionalEventId: row.optionalEventId }),
        changes: [],
      };
      if (
        row.companyId !== null &&
        row.beforeQuote !== null &&
        row.quote !== null
      ) {
        item.changes.push({
          companyId: row.companyId,
          beforeQuote: row.beforeQuote,
          quote: row.quote,
        });
      }
      news.set(row.id, item);
    }
    for (const row of dividendNewsRows.all(
      partyId,
      newsLimit,
    ) as unknown as Omit<MarketNews, "kind" | "changes">[]) {
      news.set(row.id, { ...row, kind: "dividend", changes: [] });
    }
    for (const source of [
      optionalEventReader.news(partyId),
      shareholderMeetingReader.news(partyId),
    ]) {
      for (const item of source) {
        if (!news.has(item.id)) news.set(item.id, item);
      }
    }
    return news;
  }

  function attachGameWinners(items: MarketNews[], partyId: string): void {
    const gameNews = items.filter(({ kind }) => kind === "game");
    if (gameNews.length === 0) return;
    const winners = new Map<string, string[]>();
    for (const row of winnerRows.all(partyId, newsLimit) as WinnerRow[]) {
      const ids = winners.get(row.eventId) ?? [];
      ids.push(row.companyId);
      winners.set(row.eventId, ids);
    }
    const placements = new Map<string, PlacementRow[]>();
    for (const row of placementRows.all(partyId, newsLimit) as PlacementRow[]) {
      const rows = placements.get(row.eventId) ?? [];
      rows.push(row);
      placements.set(row.eventId, rows);
    }
    for (const item of gameNews) {
      item.winnerCompanyIds = winners.get(item.id) ?? [];
      item.placements = gamePlacements(placements.get(item.id) ?? []);
    }
  }

  function readHostGames(games: GameRecord[], partyId: string) {
    const byGame = new Map<string, GamePlacementRow[]>();
    for (const row of hostPlacementRows.all(partyId) as HostPlacementRow[]) {
      const rows = byGame.get(row.gameId) ?? [];
      rows.push(row);
      byGame.set(row.gameId, rows);
    }

    return games.map((game) => ({
      ...game,
      placements: gamePlacements(byGame.get(game.id) ?? []),
    }));
  }

  function readActiveActivityResult(
    partyId: string,
    active: PublicParty["marketStatus"]["activeActivity"],
  ): ActivityResultSummary | null {
    if (!active || active.resultState !== "settled") return null;
    const event = activeResultEventRow.get(partyId, active.id) as
      ActiveResultEventRow | undefined;
    if (!event) return null;
    const settled = settledAtRow.get(partyId, active.id) as
      { settledAt: string | null } | undefined;
    const placements = activeResultPlacementRows.all(
      partyId,
      active.id,
    ) as GamePlacementRow[];
    const changes = activeResultChangeRows.all(
      partyId,
      event.id,
    ) as ActiveResultChangeRow[];
    return {
      activityId: active.id,
      name: active.name,
      settledAt: settled?.settledAt ?? event.createdAt,
      eventId: event.id,
      revision: event.revision,
      createdAt: event.createdAt,
      reason: event.reason,
      winnerCompanyIds: placements
        .filter(({ outcome }) => outcome === "first")
        .map(({ companyId }) => companyId),
      placements: gamePlacements(placements),
      changes,
    };
  }

  function readNews(partyId: string): MarketNews[] {
    const items = [...readMarketNews(partyId).values()]
      .sort((left, right) => right.revision - left.revision)
      .slice(0, newsLimit);
    attachGameWinners(items, partyId);
    return items;
  }

  function readHistory(party: PublicParty): MarketHistory[] {
    const history = new Map<string, HistoryPoint[]>();
    for (const row of historyRows.all(party.id) as HistoryRow[]) {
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

  function readTradeTotals(party: PublicParty): CompanyTradeTotals[] {
    const totals = new Map<string, { bought: bigint; sold: bigint }>();
    for (const row of tradeRows.iterate(party.id)) {
      const companyId = row.companyId as string;
      const total = totals.get(companyId) ?? { bought: 0n, sold: 0n };
      if (row.side === "buy") total.bought += row.quantity as bigint;
      else if (row.side === "sell") total.sold += row.quantity as bigint;
      totals.set(companyId, total);
    }
    return party.companies.map(({ id }) => ({
      companyId: id,
      bought: (totals.get(id)?.bought ?? 0n).toString(),
      sold: (totals.get(id)?.sold ?? 0n).toString(),
    }));
  }

  function project(
    party: PublicParty,
    scoped: PartyRepository,
    games: GameRecord[],
  ): PublicSnapshot {
    const finalResults = closing.read(party.id);
    const activeActivity = finalResults
      ? null
      : party.marketStatus.activeActivity;
    const startingCash = party.marketRules.initialCash;
    return {
      party: finalResults
        ? { ...party, companies: finalResults.companies }
        : party,
      marketStatus: party.marketStatus,
      activeActivity,
      activeActivityResult: readActiveActivityResult(party.id, activeActivity),
      news: readNews(party.id),
      history: readHistory(party),
      tradeTotals: readTradeTotals(party),
      standings: finalResults
        ? standingsReader.leaderboardFrom(
            party.id,
            finalResults.standings,
            startingCash,
          )
        : standingsReader.leaderboard(
            party.id,
            scoped.listCompanies(),
            startingCash,
          ),
      announcedGames: finalResults
        ? []
        : games.filter(({ state }) => state === "announced"),
      announcedDividends: readAnnouncedDividends(db, party.id),
      optionalEvents: optionalEventReader.public(party.id),
      shareholderMeetings: shareholderMeetingReader.public(party.id),
      revealedMissions: missionReader.revealed(party.id),
      finalResults,
      nextGame: lobby.projectPublicNextGame(party.id),
      reporter: reporter?.publicState(party.id) ?? emptyPublicReporter,
      marketIndex: readMarketIndex(db, party.id, party.state),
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
        insiderTips: optionalEventReader.insiderTips(
          partyId,
          session.participantId,
        ),
        portfolio: getPortfolio(db, partyId, session.participantId),
        dividendCredits: readPlayerDividendCredits(
          db,
          partyId,
          session.participantId,
        ),
        shareholderMeetings: shareholderMeetingReader.player(
          partyId,
          session.participantId,
        ),
      };
    },

    host(partyId: string, authorization: string | undefined): HostSnapshot {
      const scoped = lobby.repository.forParty(partyId);
      requireRoleSession(scoped, authorization, "host");
      const { party, participants, settings, template, nextGame, music } =
        lobby.projectHost(lobby.requireParty(scoped.getParty()), scoped);
      const games = listGames(db, partyId);
      return {
        ...project(party, scoped, games),
        nextGame,
        music,
        participants,
        settings,
        template,
        games: readHostGames(games, partyId),
        dividends: readHostDividends(db, partyId),
        missions: missionReader.host(partyId),
        optionalEvents: optionalEventReader.host(partyId),
        shareholderMeetings: shareholderMeetingReader.host(partyId),
        reporter: reporter?.hostState(partyId) ?? emptyHostReporter,
      };
    },
  };
}
