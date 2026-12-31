import {
  leaderboardRankMovements,
  portfolioReturnBps,
} from "@nyarsborsen/shared";
import type {
  LeaderboardSnapshotEntry,
  LeaderboardStanding,
  Standing,
} from "@nyarsborsen/shared/live";
import type { DatabaseSync } from "node:sqlite";
import { createRepository, type CompanyRecord } from "../db/repository.js";

type ValuationRow = {
  participantId: string;
  cash: bigint;
  quantity: bigint;
  quote: bigint;
};

function parseSnapshot(json: string): LeaderboardSnapshotEntry[] | null {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return null;
    const entries: LeaderboardSnapshotEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return null;
      const { companyId, netValue } = item as Record<string, unknown>;
      if (
        typeof companyId !== "string" ||
        !companyId ||
        typeof netValue !== "string"
      ) {
        return null;
      }
      entries.push({ companyId, netValue });
    }
    return entries;
  } catch {
    return null;
  }
}

export function createStandingsReader(db: DatabaseSync) {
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
  const participants = db.prepare(
    "SELECT id, name FROM participants WHERE party_id = ?",
  );
  const baselineRow = db.prepare(`
    SELECT standings_json AS json
    FROM activity_leaderboard_snapshots
    WHERE party_id = ?
    ORDER BY revision DESC
    LIMIT 1
  `);
  const insertSnapshot = db.prepare(`
    INSERT INTO activity_leaderboard_snapshots
      (party_id, game_id, revision, captured_at, standings_json)
    VALUES (?, ?, ?, ?, ?)
  `);

  function read(
    partyId: string,
    companies: readonly CompanyRecord[],
  ): Standing[] {
    const names = new Map(
      (participants.all(partyId) as { id: string; name: string }[]).map(
        ({ id, name }) => [id, name],
      ),
    );
    const values = new Map<string, bigint>();
    for (const row of valuationRows.all(partyId, partyId) as ValuationRow[]) {
      const { participantId, cash, quantity, quote } = row;
      values.set(
        participantId,
        (values.get(participantId) ?? 0n) + cash + quantity * quote,
      );
    }

    return companies
      .map(({ id, name, ownerId }) => ({
        companyId: id,
        companyName: name,
        investorName: names.get(ownerId) ?? name,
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

  function leaderboardFrom(
    partyId: string,
    standings: readonly Standing[],
    startingCash: number,
  ): LeaderboardStanding[] {
    const stored = baselineRow.get(partyId) as { json: string } | undefined;
    const baseline = stored ? parseSnapshot(stored.json) : null;
    const movements = leaderboardRankMovements(standings, baseline);
    return standings.map((standing) => {
      let returnBps: string | null = null;
      try {
        returnBps = portfolioReturnBps(standing.netValue, startingCash);
      } catch {
        returnBps = null;
      }
      return {
        ...standing,
        returnBps,
        rankMovement: movements.get(standing.companyId) ?? null,
      };
    });
  }

  function leaderboard(
    partyId: string,
    companies: readonly CompanyRecord[],
    startingCash: number,
  ): LeaderboardStanding[] {
    return leaderboardFrom(partyId, read(partyId, companies), startingCash);
  }

  function capture(
    partyId: string,
    gameId: string,
    revision: number,
    capturedAt: string,
  ): void {
    const companies = createRepository(db).forParty(partyId).listCompanies();
    const entries: LeaderboardSnapshotEntry[] = read(partyId, companies).map(
      ({ companyId, netValue }) => ({ companyId, netValue }),
    );
    insertSnapshot.run(
      partyId,
      gameId,
      revision,
      capturedAt,
      JSON.stringify(entries),
    );
  }

  return { read, leaderboard, leaderboardFrom, capture };
}

export function captureLeaderboardSnapshot(
  db: DatabaseSync,
  partyId: string,
  gameId: string,
  revision: number,
  capturedAt: string,
): void {
  createStandingsReader(db).capture(partyId, gameId, revision, capturedAt);
}
