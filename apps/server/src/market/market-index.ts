import {
  calculateMarketIndexScore,
  MARKET_INDEX_BASE_VALUE,
  MARKET_INDEX_NAME,
  type MarketIndex,
  type MarketIndexPoint,
} from "@nyarsborsen/shared";
import type { DatabaseSync } from "node:sqlite";

type OpeningRow = { openedRevision: number; openedAt: string };
type MemberRow = {
  companyId: string;
  initialQuote: number;
  quote: number;
};
type EventPriceRow = {
  revision: number;
  createdAt: string;
  companyId: string;
  quote: number;
};

export function openMarketIndex(
  db: DatabaseSync,
  partyId: string,
  revision: number,
  openedAt: string,
): void {
  if (
    db
      .prepare("SELECT 1 FROM market_index_openings WHERE party_id = ?")
      .get(partyId)
  ) {
    return;
  }
  const members = db
    .prepare(
      `SELECT id AS companyId, initial_quote AS initialQuote
       FROM companies WHERE party_id = ?
       ORDER BY name_key, id`,
    )
    .all(partyId) as { companyId: string; initialQuote: number }[];
  const insertMember = db.prepare(
    `INSERT INTO market_index_members
      (party_id, company_id, initial_quote, ordinal, added_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  for (const [ordinal, member] of members.entries()) {
    insertMember.run(
      partyId,
      member.companyId,
      member.initialQuote,
      ordinal,
      openedAt,
    );
  }
  db.prepare(
    `INSERT INTO market_index_openings (party_id, opened_revision, opened_at)
     VALUES (?, ?, ?)`,
  ).run(partyId, revision, openedAt);
}

export function readMarketIndex(
  db: DatabaseSync,
  partyId: string,
  partyState: string,
): MarketIndex | null {
  if (partyState === "lobby") return null;

  const opening = db
    .prepare(
      `SELECT opened_revision AS openedRevision, opened_at AS openedAt
       FROM market_index_openings WHERE party_id = ?`,
    )
    .get(partyId) as OpeningRow | undefined;

  const frozenMembers = db
    .prepare(
      `SELECT member.company_id AS companyId,
        member.initial_quote AS initialQuote,
        COALESCE(company.quote, member.initial_quote) AS quote
       FROM market_index_members AS member
       LEFT JOIN companies AS company
         ON company.party_id = member.party_id
         AND company.id = member.company_id
       WHERE member.party_id = ?
       ORDER BY member.ordinal`,
    )
    .all(partyId) as MemberRow[];

  let openedRevision: number;
  let openedAt: string;
  let members: MemberRow[];
  if (opening && frozenMembers.length > 0) {
    openedRevision = opening.openedRevision;
    openedAt = opening.openedAt;
    members = frozenMembers;
  } else {
    // Legacy or directly seeded parties without an opening snapshot use their
    // locked company roster as the frozen membership.
    const baseline = db
      .prepare(
        `SELECT MIN(created_at) AS createdAt FROM price_points
         WHERE party_id = ? AND revision = 0`,
      )
      .get(partyId) as { createdAt: string | null } | undefined;
    const createdAt =
      baseline?.createdAt ??
      (
        db
          .prepare("SELECT created_at AS createdAt FROM parties WHERE id = ?")
          .get(partyId) as { createdAt: string } | undefined
      )?.createdAt;
    if (!createdAt) return null;
    openedRevision = 0;
    openedAt = createdAt;
    members = db
      .prepare(
        `SELECT id AS companyId, initial_quote AS initialQuote, quote
         FROM companies WHERE party_id = ?
         ORDER BY name_key, id`,
      )
      .all(partyId) as MemberRow[];
  }
  if (members.length === 0) return null;

  const current = calculateMarketIndexScore(members);
  if (!current) return null;

  const baseline = calculateMarketIndexScore(
    members.map(({ initialQuote }) => ({
      initialQuote,
      quote: initialQuote,
    })),
  );
  if (!baseline) return null;

  const points: MarketIndexPoint[] = [
    {
      revision: openedRevision,
      value: baseline.value,
      changePercent: baseline.changePercent,
      createdAt: openedAt,
    },
  ];

  const eventPriceRows = db
    .prepare(
      `SELECT event.revision AS revision, event.created_at AS createdAt,
        point.company_id AS companyId, point.quote AS quote
       FROM market_events AS event
       JOIN price_points AS point
         ON point.party_id = event.party_id
         AND point.event_id = event.id
       WHERE event.party_id = ? AND event.revision > ?
       ORDER BY event.revision, point.rowid`,
    )
    .all(partyId, openedRevision) as EventPriceRow[];

  const memberIds = new Set(members.map(({ companyId }) => companyId));
  const historyQuotes = new Map(
    members.map(({ companyId, initialQuote }) => [companyId, initialQuote]),
  );
  let cursor = 0;
  while (cursor < eventPriceRows.length) {
    const revision = eventPriceRows[cursor]!.revision;
    const createdAt = eventPriceRows[cursor]!.createdAt;
    while (
      cursor < eventPriceRows.length &&
      eventPriceRows[cursor]!.revision === revision
    ) {
      const row = eventPriceRows[cursor]!;
      if (memberIds.has(row.companyId)) {
        historyQuotes.set(row.companyId, row.quote);
      }
      cursor += 1;
    }
    const score = calculateMarketIndexScore(
      members.map(({ companyId, initialQuote }) => ({
        initialQuote,
        quote: historyQuotes.get(companyId) ?? initialQuote,
      })),
    );
    if (!score) return null;
    points.push({
      revision,
      value: score.value,
      changePercent: score.changePercent,
      createdAt,
    });
  }

  return {
    name: MARKET_INDEX_NAME,
    baseValue: MARKET_INDEX_BASE_VALUE,
    value: current.value,
    changePercent: current.changePercent,
    memberCompanyIds: members.map(({ companyId }) => companyId),
    points,
  };
}
