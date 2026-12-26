import type {
  FinalResults,
  MarketSummary,
  Standing,
} from "@nyarsborsen/shared/live";
import type { PublicCompany } from "@nyarsborsen/shared/lobby";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.js";
import type { CompanyRecord, PartyRepository } from "../db/repository.js";
import { LobbyError } from "../lobby/errors.js";
import { requireFields } from "../lobby/validation.js";
import { createStandingsReader } from "../trading/standings.js";
import { requireMarketKey } from "./status.js";

function highestGrowth(companies: readonly PublicCompany[]): string[] {
  let leader: PublicCompany | undefined;
  let winners: string[] = [];
  for (const company of companies) {
    // Comparing ratios by cross multiplication avoids rounding when assigning awards.
    const difference = leader
      ? BigInt(company.quote) * BigInt(leader.initialQuote) -
        BigInt(leader.quote) * BigInt(company.initialQuote)
      : 1n;
    if (difference > 0n) {
      leader = company;
      winners = [company.id];
    } else if (difference === 0n) {
      winners.push(company.id);
    }
  }
  return winners;
}

function topInvestors(standings: readonly Standing[]): string[] {
  return standings
    .filter((standing) => standing.netValue === standings[0]?.netValue)
    .map(({ companyId }) => companyId);
}

function missionLeaders(
  db: DatabaseSync,
  partyId: string,
  companies: readonly CompanyRecord[],
) {
  const rows = db
    .prepare(
      `
    SELECT participant_id, COUNT(*) AS approved
    FROM missions WHERE party_id = ? AND state = 'approved'
    GROUP BY participant_id
  `,
    )
    .all(partyId) as { participant_id: string; approved: number }[];
  const counts = new Map(
    rows.map(({ participant_id, approved }) => [participant_id, approved]),
  );
  const mostApprovedMissions = rows.reduce(
    (max, row) => Math.max(max, row.approved),
    0,
  );
  return {
    mostApprovedMissions,
    winners: companies
      .filter(
        ({ ownerId }) => (counts.get(ownerId) ?? 0) === mostApprovedMissions,
      )
      .map(({ id }) => id),
  };
}

function requireParty(scoped: PartyRepository) {
  const party = scoped.getParty();
  if (!party)
    throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");
  return party;
}

export function createClosingService(db: DatabaseSync) {
  const readStandings = createStandingsReader(db);
  const read = db.prepare(`
    SELECT idempotency_key AS key, results_json AS json FROM final_market_results WHERE party_id = ?
  `);

  function readStored(partyId: string) {
    const stored = read.get(partyId) as
      { key: string; json: string } | undefined;
    return (
      stored && {
        key: stored.key,
        results: JSON.parse(stored.json) as FinalResults,
      }
    );
  }

  return {
    close(scoped: PartyRepository, input: unknown): FinalResults {
      const { expectedRevision, idempotencyKey } = requireFields(input);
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

      return transaction(db, () => {
        const party = requireParty(scoped);
        const stored = readStored(party.id);
        if (
          stored?.key === key &&
          stored.results.revision - 1 === expectedRevision
        )
          return stored.results;
        if (stored?.key === key)
          throw new LobbyError(
            409,
            "request_conflict",
            "Bekräftelsekoden har redan använts.",
          );
        if (party.state !== "open" && party.state !== "halted") {
          throw new LobbyError(
            409,
            "market_close_unavailable",
            "Börsen kan inte stängas från det aktuella läget.",
          );
        }
        if (party.revision !== expectedRevision) {
          throw new LobbyError(
            409,
            "stale_market_revision",
            "Börsläget har ändrats. Kontrollera läget innan du stänger.",
          );
        }

        const records = scoped.listCompanies();
        const companies = records.map(
          ({ id, name, initialQuote, quote, quoteRevision }) => ({
            id,
            name,
            initialQuote,
            quote,
            quoteRevision,
          }),
        );
        const standings = readStandings(party.id, records);
        const { mostApprovedMissions, winners } = missionLeaders(
          db,
          party.id,
          records,
        );
        const results: FinalResults = {
          closedAt: new Date().toISOString(),
          revision: party.revision + 1,
          companies,
          standings,
          awards: {
            investor: topInvestors(standings),
            growth: highestGrowth(companies),
            missions: winners,
          },
          mostApprovedMissions,
        };

        db.prepare(
          `
          UPDATE parties SET state = 'closed', roster_locked = 1, revision = ?, closed_at = ?
          WHERE id = ?
        `,
        ).run(results.revision, results.closedAt, party.id);
        db.prepare(
          `
          INSERT INTO final_market_results (party_id,idempotency_key,results_json) VALUES (?,?,?)
        `,
        ).run(party.id, key, JSON.stringify(results));
        db.prepare(
          `
          INSERT INTO market_events (party_id,id,revision,kind,reason,idempotency_key,created_at)
          VALUES (?,?,?,'status','Börsen har stängt.',?,?)
        `,
        ).run(
          party.id,
          randomUUID(),
          results.revision,
          `close:${key}`,
          results.closedAt,
        );
        return results;
      });
    },

    read(partyId: string): FinalResults | null {
      return readStored(partyId)?.results ?? null;
    },

    export(scoped: PartyRepository): MarketSummary {
      const party = requireParty(scoped);
      const results = readStored(party.id)?.results;
      if (!results) {
        throw new LobbyError(
          409,
          "market_not_closed",
          "Stäng börsen innan du hämtar slutresultatet.",
        );
      }
      return {
        version: 1,
        partyId: party.id,
        partyName: party.name,
        currency: "virtual_SEK",
        results,
      };
    },
  };
}
