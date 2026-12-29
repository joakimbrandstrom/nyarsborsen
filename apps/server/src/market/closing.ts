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

type StoredCompany = Omit<PublicCompany, "ceoName"> & { ceoName?: unknown };
type StoredStanding = Omit<Standing, "investorName"> & {
  investorName?: unknown;
};
type StoredResults = Omit<
  FinalResults,
  "companies" | "standings" | "awards"
> & {
  companies: StoredCompany[];
  standings: StoredStanding[];
  awards: Omit<FinalResults["awards"], "investorNames"> & {
    investorNames?: unknown;
  };
};

function topInvestors(standings: readonly Standing[]): Standing[] {
  const top = standings[0]?.netValue;
  return top === undefined
    ? []
    : standings.filter((standing) => standing.netValue === top);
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
  const readParticipants = db.prepare(
    "SELECT id, name FROM participants WHERE party_id = ?",
  );
  const readCompanyOwners = db.prepare(
    "SELECT id, owner_id AS ownerId FROM companies WHERE party_id = ?",
  );

  function participantNames(partyId: string) {
    return new Map(
      (readParticipants.all(partyId) as { id: string; name: string }[]).map(
        ({ id, name }) => [id, name],
      ),
    );
  }

  function normalizeStored(partyId: string, raw: StoredResults): FinalResults {
    const names = participantNames(partyId);
    const owners = new Map(
      (
        readCompanyOwners.all(partyId) as {
          id: string;
          ownerId: string;
        }[]
      ).map(({ id, ownerId }) => [id, ownerId]),
    );
    const companies = raw.companies.map((company) => ({
      ...company,
      ceoName:
        typeof company.ceoName === "string" && company.ceoName.trim()
          ? company.ceoName
          : (names.get(owners.get(company.id) ?? "") ?? company.name),
    }));
    const standings = raw.standings.map((standing) => ({
      ...standing,
      investorName:
        typeof standing.investorName === "string" &&
        standing.investorName.trim()
          ? standing.investorName
          : (names.get(owners.get(standing.companyId) ?? "") ??
            standing.companyName),
    }));
    const standingsByCompany = new Map(
      standings.map((standing) => [standing.companyId, standing]),
    );
    const companiesById = new Map(
      companies.map((company) => [company.id, company]),
    );
    const expectedInvestorNames = raw.awards.investor.map(
      (companyId) =>
        standingsByCompany.get(companyId)?.investorName ??
        companiesById.get(companyId)?.ceoName ??
        companiesById.get(companyId)?.name ??
        companyId,
    );
    const storedInvestorNames = raw.awards.investorNames;
    const investorNames: string[] =
      Array.isArray(storedInvestorNames) &&
      storedInvestorNames.length === expectedInvestorNames.length &&
      storedInvestorNames.every(
        (name, index) =>
          typeof name === "string" && name === expectedInvestorNames[index],
      )
        ? (storedInvestorNames as string[])
        : expectedInvestorNames;
    return {
      ...raw,
      companies,
      standings,
      awards: { ...raw.awards, investorNames },
    };
  }

  function readStored(partyId: string) {
    const stored = read.get(partyId) as
      { key: string; json: string } | undefined;
    return (
      stored && {
        key: stored.key,
        results: normalizeStored(
          partyId,
          JSON.parse(stored.json) as StoredResults,
        ),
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
        const names = participantNames(party.id);
        const companies: PublicCompany[] = records.map(
          ({ id, ownerId, name, initialQuote, quote, quoteRevision }) => ({
            id,
            name,
            ceoName: names.get(ownerId) ?? name,
            initialQuote,
            quote,
            quoteRevision,
          }),
        );
        const standings = readStandings(party.id, records);
        const investorWinners = topInvestors(standings);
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
            investor: investorWinners.map(({ companyId }) => companyId),
            investorNames: investorWinners.map(
              ({ investorName }) => investorName,
            ),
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
