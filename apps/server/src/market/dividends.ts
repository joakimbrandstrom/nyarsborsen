import type {
  DividendCredit,
  DividendHolder,
  DividendPreview,
  HostDividend,
  PublicDividend,
} from "@nyarsborsen/shared/dividends";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.js";
import { createRepository, type PartyRecord } from "../db/repository.js";
import { LobbyError } from "../lobby/errors.js";
import { requireFields } from "../lobby/validation.js";
import { requireMarketKey } from "./status.js";
import { readMarketRules } from "./rules.js";

const maxAmount = BigInt(Number.MAX_SAFE_INTEGER);

function requireCompanyId(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 128 ||
    /[\p{Cc}\p{Bidi_Control}]/u.test(value)
  ) {
    throw new LobbyError(
      400,
      "invalid_dividend",
      "Välj ett bolag för utdelningen.",
    );
  }
  return value;
}

function requireAmountPerShare(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new LobbyError(
      400,
      "invalid_dividend",
      "Ange en giltig utdelning per aktie.",
    );
  }
  return value;
}

function requireDividendKey(value: unknown): string {
  return requireMarketKey(value);
}

function formatMinorUnits(amount: number): string {
  const value = BigInt(amount);
  const whole = value / 100n;
  const fraction = (value % 100n).toString().padStart(2, "0");
  return `${whole},${fraction}`;
}

function dividendReason(companyName: string, amountPerShare: number): string {
  return `Virtuell utdelning från ${companyName}: ${formatMinorUnits(amountPerShare)} virtuella SEK per aktie.`;
}

type PartyRow = {
  state: PartyRecord["state"];
  revision: number;
  rulesJson: string;
};

function readParty(db: DatabaseSync, partyId: string): PartyRow {
  const party = db
    .prepare(
      "SELECT state, revision, rules_json AS rulesJson FROM parties WHERE id = ?",
    )
    .get(partyId) as PartyRow | undefined;
  if (!party) {
    throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");
  }
  return party;
}

function requireDividendsEnabled(party: PartyRow): void {
  if (!readMarketRules(party.rulesJson).dividendsEnabled) {
    throw new LobbyError(
      409,
      "dividends_disabled",
      "Utdelningar är avstängda för sällskapet.",
    );
  }
}

function requireActiveDividendMarket(party: PartyRow): void {
  requireDividendsEnabled(party);
  if (party.state === "closed" || party.state === "archived") {
    throw new LobbyError(
      409,
      "market_closed",
      "Börsen är stängd för utdelningar.",
    );
  }
  if (party.state !== "open" && party.state !== "halted") {
    throw new LobbyError(
      409,
      "market_inactive",
      "Börsen måste vara igång för utdelningar.",
    );
  }
}

type CompanyRow = { id: string; name: string };

function readCompany(
  db: DatabaseSync,
  partyId: string,
  companyId: string,
): CompanyRow {
  const company = db
    .prepare("SELECT id, name FROM companies WHERE party_id = ? AND id = ?")
    .get(partyId, companyId) as CompanyRow | undefined;
  if (!company) {
    throw new LobbyError(404, "company_missing", "Bolaget finns inte.");
  }
  return company;
}

type SnapshotRow = {
  participantId: string;
  participantName: string;
  quantity: number;
};

function readRecordHolders(
  db: DatabaseSync,
  partyId: string,
  companyId: string,
  amountPerShare: number,
): { holders: DividendHolder[]; totalQuantity: string; totalAmount: string } {
  const rows = db
    .prepare(
      `SELECT holding.participant_id AS participantId,
        participant.name AS participantName,
        holding.quantity
       FROM holdings AS holding
       JOIN participants AS participant
         ON participant.party_id = holding.party_id
         AND participant.id = holding.participant_id
       WHERE holding.party_id = ? AND holding.company_id = ? AND holding.quantity > 0
       ORDER BY participant.joined_at, participant.rowid`,
    )
    .all(partyId, companyId) as SnapshotRow[];
  if (rows.length === 0) {
    throw new LobbyError(
      409,
      "no_holders",
      "Inget aktieinnehav finns i bolaget vid avstämningen.",
    );
  }
  const rate = BigInt(amountPerShare);
  let totalQuantity = 0n;
  let totalAmount = 0n;
  const holders = rows.map(({ participantId, participantName, quantity }) => {
    const amount = BigInt(quantity) * rate;
    if (amount > maxAmount) {
      throw new LobbyError(
        409,
        "portfolio_limit",
        "Utdelningen överskrider gränsen för virtuella belopp.",
      );
    }
    totalQuantity += BigInt(quantity);
    totalAmount += amount;
    return { participantId, participantName, quantity, amount: Number(amount) };
  });
  return {
    holders,
    totalQuantity: totalQuantity.toString(),
    totalAmount: totalAmount.toString(),
  };
}

function cashBalance(
  db: DatabaseSync,
  partyId: string,
  participantId: string,
): bigint {
  const ledger = db.prepare(
    "SELECT delta FROM cash_entries WHERE party_id = ? AND participant_id = ?",
  );
  ledger.setReadBigInts(true);
  let balance = 0n;
  for (const { delta } of ledger.iterate(partyId, participantId)) {
    if (typeof delta !== "bigint") throw new Error("Invalid cash ledger entry");
    balance += delta;
  }
  return balance;
}

export function previewDividend(
  db: DatabaseSync,
  partyId: string,
  input: unknown,
): DividendPreview {
  const { companyId: rawCompanyId, amountPerShare: rawAmount } =
    requireFields(input);
  const companyId = requireCompanyId(rawCompanyId);
  const amountPerShare = requireAmountPerShare(rawAmount);
  const party = readParty(db, partyId);
  requireActiveDividendMarket(party);
  const company = readCompany(db, partyId, companyId);
  const snapshot = readRecordHolders(db, partyId, companyId, amountPerShare);
  return {
    revision: party.revision,
    companyId,
    companyName: company.name,
    amountPerShare,
    ...snapshot,
  };
}

type DividendRow = {
  id: string;
  companyId: string;
  companyName: string;
  amountPerShare: number;
  state: "announced" | "settled";
  revision: number;
  settledRevision: number | null;
  createdAt: string;
  settledAt: string | null;
};

type HolderRow = {
  dividendId: string;
  participantId: string;
  participantName: string;
  quantity: number;
  amount: number;
};

function readHostDividend(
  db: DatabaseSync,
  partyId: string,
  dividendId: string,
): HostDividend {
  const dividend = db
    .prepare(
      `SELECT dividend.id, dividend.company_id AS companyId,
        company.name AS companyName,
        dividend.amount_per_share AS amountPerShare, dividend.state,
        dividend.revision, dividend.settled_revision AS settledRevision,
        dividend.created_at AS createdAt, dividend.settled_at AS settledAt
       FROM dividends AS dividend
       JOIN companies AS company
         ON company.party_id = dividend.party_id
         AND company.id = dividend.company_id
       WHERE dividend.party_id = ? AND dividend.id = ?`,
    )
    .get(partyId, dividendId) as DividendRow | undefined;
  if (!dividend) {
    throw new LobbyError(404, "dividend_missing", "Utdelningen finns inte.");
  }
  const holders = db
    .prepare(
      `SELECT holding.dividend_id AS dividendId,
        holding.participant_id AS participantId,
        participant.name AS participantName,
        holding.quantity, holding.amount
       FROM dividend_holdings AS holding
       JOIN participants AS participant
         ON participant.party_id = holding.party_id
         AND participant.id = holding.participant_id
       WHERE holding.party_id = ? AND holding.dividend_id = ?
       ORDER BY participant.joined_at, participant.rowid`,
    )
    .all(partyId, dividendId) as HolderRow[];
  let totalQuantity = 0n;
  let totalAmount = 0n;
  for (const holder of holders) {
    totalQuantity += BigInt(holder.quantity);
    totalAmount += BigInt(holder.amount);
  }
  return {
    id: dividend.id,
    companyId: dividend.companyId,
    companyName: dividend.companyName,
    amountPerShare: dividend.amountPerShare,
    state: dividend.state,
    revision: dividend.revision,
    settledRevision: dividend.settledRevision,
    createdAt: dividend.createdAt,
    settledAt: dividend.settledAt,
    totalQuantity: totalQuantity.toString(),
    totalAmount: totalAmount.toString(),
    holders: holders.map(
      ({ participantId, participantName, quantity, amount }) => ({
        participantId,
        participantName,
        quantity,
        amount,
      }),
    ),
  };
}

export function readHostDividends(
  db: DatabaseSync,
  partyId: string,
): HostDividend[] {
  const ids = db
    .prepare(
      "SELECT id FROM dividends WHERE party_id = ? ORDER BY revision DESC, id",
    )
    .all(partyId) as { id: string }[];
  return ids.map(({ id }) => readHostDividend(db, partyId, id));
}

export function readAnnouncedDividends(
  db: DatabaseSync,
  partyId: string,
): PublicDividend[] {
  const rows = db
    .prepare(
      `SELECT dividend.id, dividend.company_id AS companyId,
        company.name AS companyName,
        dividend.amount_per_share AS amountPerShare, dividend.state,
        dividend.created_at AS createdAt, dividend.settled_at AS settledAt
       FROM dividends AS dividend
       JOIN companies AS company
         ON company.party_id = dividend.party_id
         AND company.id = dividend.company_id
       WHERE dividend.party_id = ? AND dividend.state = 'announced'
       ORDER BY dividend.revision DESC, dividend.id`,
    )
    .all(partyId) as unknown as PublicDividend[];
  return rows;
}

export function readPlayerDividendCredits(
  db: DatabaseSync,
  partyId: string,
  participantId: string,
): DividendCredit[] {
  const rows = db
    .prepare(
      `SELECT holding.dividend_id AS dividendId,
        dividend.company_id AS companyId,
        company.name AS companyName,
        holding.quantity,
        dividend.amount_per_share AS amountPerShare,
        holding.amount,
        dividend.settled_at AS settledAt
       FROM dividend_holdings AS holding
       JOIN dividends AS dividend
         ON dividend.party_id = holding.party_id
         AND dividend.id = holding.dividend_id
       JOIN companies AS company
         ON company.party_id = dividend.party_id
         AND company.id = dividend.company_id
       WHERE holding.party_id = ?
         AND holding.participant_id = ?
         AND dividend.state = 'settled'
       ORDER BY dividend.settled_revision DESC, dividend.id`,
    )
    .all(partyId, participantId) as unknown as DividendCredit[];
  return rows;
}

export function announceDividend(
  db: DatabaseSync,
  partyId: string,
  input: unknown,
): HostDividend {
  const {
    companyId: rawCompanyId,
    amountPerShare: rawAmount,
    expectedRevision,
    idempotencyKey,
  } = requireFields(input);
  const companyId = requireCompanyId(rawCompanyId);
  const amountPerShare = requireAmountPerShare(rawAmount);
  if (
    expectedRevision !== undefined &&
    (typeof expectedRevision !== "number" ||
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 0)
  ) {
    throw new LobbyError(
      400,
      "invalid_revision",
      "Förhandsgranska utdelningen innan du annonserar den.",
    );
  }
  const key = requireDividendKey(idempotencyKey);

  return transaction(db, () => {
    const previous = db
      .prepare(
        `SELECT id, company_id AS companyId, amount_per_share AS amountPerShare
         FROM dividends WHERE party_id = ? AND idempotency_key = ?`,
      )
      .get(partyId, key) as
      { id: string; companyId: string; amountPerShare: number } | undefined;
    if (previous) {
      if (
        previous.companyId !== companyId ||
        previous.amountPerShare !== amountPerShare
      ) {
        throw new LobbyError(
          409,
          "request_conflict",
          "Bekräftelsekoden har redan använts för en annan utdelning.",
        );
      }
      return readHostDividend(db, partyId, previous.id);
    }

    const party = readParty(db, partyId);
    requireActiveDividendMarket(party);
    if (
      typeof expectedRevision === "number" &&
      party.revision !== expectedRevision
    ) {
      throw new LobbyError(
        409,
        "revision_conflict",
        "Börsläget har ändrats. Förhandsgranska utdelningen igen.",
      );
    }
    const company = createRepository(db)
      .forParty(partyId)
      .getCompany(companyId);
    if (!company) {
      throw new LobbyError(404, "company_missing", "Bolaget finns inte.");
    }
    const snapshot = readRecordHolders(db, partyId, companyId, amountPerShare);
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const revision = party.revision + 1;
    const reason = dividendReason(company.name, amountPerShare);
    db.prepare(
      `INSERT INTO dividends (
         party_id, id, company_id, amount_per_share, state, idempotency_key,
         reason, revision, created_at
       ) VALUES (?, ?, ?, ?, 'announced', ?, ?, ?, ?)`,
    ).run(
      partyId,
      id,
      companyId,
      amountPerShare,
      key,
      reason,
      revision,
      createdAt,
    );
    const recordHolder = db.prepare(
      `INSERT INTO dividend_holdings (
         party_id, dividend_id, participant_id, quantity, amount
       ) VALUES (?, ?, ?, ?, ?)`,
    );
    for (const holder of snapshot.holders) {
      recordHolder.run(
        partyId,
        id,
        holder.participantId,
        holder.quantity,
        holder.amount,
      );
    }
    db.prepare("UPDATE parties SET revision = ? WHERE id = ?").run(
      revision,
      partyId,
    );
    return readHostDividend(db, partyId, id);
  });
}

export function settleDividend(
  db: DatabaseSync,
  partyId: string,
  dividendId: string,
  input: unknown,
): HostDividend {
  const { idempotencyKey } = requireFields(input);
  const key = requireDividendKey(idempotencyKey);

  return transaction(db, () => {
    const party = readParty(db, partyId);
    requireDividendsEnabled(party);
    const existing = db
      .prepare(
        `SELECT id, state, amount_per_share AS amountPerShare
         FROM dividends WHERE party_id = ? AND id = ?`,
      )
      .get(partyId, dividendId) as
      { id: string; state: string; amountPerShare: number } | undefined;
    if (!existing) {
      throw new LobbyError(404, "dividend_missing", "Utdelningen finns inte.");
    }
    if (existing.state === "settled") {
      return readHostDividend(db, partyId, dividendId);
    }

    requireActiveDividendMarket(party);
    const holders = db
      .prepare(
        `SELECT participant_id AS participantId, quantity, amount
         FROM dividend_holdings
         WHERE party_id = ? AND dividend_id = ?
         ORDER BY participant_id`,
      )
      .all(partyId, dividendId) as {
      participantId: string;
      quantity: number;
      amount: number;
    }[];
    const revision = party.revision + 1;
    const settledAt = new Date().toISOString();
    const insertEntry = db.prepare(
      `INSERT INTO cash_entries (
         party_id, participant_id, id, kind, delta, trade_id, dividend_id, created_at
       ) VALUES (?, ?, ?, 'dividend', ?, NULL, ?, ?)`,
    );
    for (const holder of holders) {
      const amount = BigInt(holder.amount);
      if (
        amount <= 0n ||
        amount > maxAmount ||
        BigInt(holder.quantity) * BigInt(existing.amountPerShare) !== amount
      ) {
        throw new Error("Invalid dividend snapshot amount");
      }
      const afterCash = cashBalance(db, partyId, holder.participantId) + amount;
      if (afterCash > maxAmount) {
        throw new LobbyError(
          409,
          "portfolio_limit",
          "Utdelningen överskrider gränsen för virtuella belopp.",
        );
      }
      insertEntry.run(
        partyId,
        holder.participantId,
        randomUUID(),
        Number(amount),
        dividendId,
        settledAt,
      );
    }
    db.prepare(
      `UPDATE dividends
       SET state = 'settled', settled_at = ?, settled_revision = ?,
         settled_idempotency_key = ?
       WHERE party_id = ? AND id = ? AND state = 'announced'`,
    ).run(settledAt, revision, key, partyId, dividendId);
    db.prepare("UPDATE parties SET revision = ? WHERE id = ?").run(
      revision,
      partyId,
    );
    return readHostDividend(db, partyId, dividendId);
  });
}
