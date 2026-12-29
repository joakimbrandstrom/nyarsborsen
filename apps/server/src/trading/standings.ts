import type { Standing } from "@nyarsborsen/shared/live";
import type { DatabaseSync } from "node:sqlite";
import type { CompanyRecord } from "../db/repository.js";

type ValuationRow = {
  participantId: string;
  cash: bigint;
  quantity: bigint;
  quote: bigint;
};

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

  return (partyId: string, companies: readonly CompanyRecord[]): Standing[] => {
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
  };
}
