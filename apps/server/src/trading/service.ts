import type {
  Portfolio,
  TradeReceipt,
  TradeRequest,
  TradeSide,
} from "@nyarsborsen/shared/trading";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.js";
import { createRepository } from "../db/repository.js";
import { LobbyError } from "../lobby/errors.js";
import { requireFields } from "../lobby/validation.js";
import { readEffectiveMarketState } from "../market/market-state.js";

const maxAmount = BigInt(Number.MAX_SAFE_INTEGER);

function validateTrade(input: unknown): TradeRequest {
  const {
    companyId,
    side,
    quantity,
    expectedQuote,
    expectedQuoteRevision,
    idempotencyKey,
  } = requireFields(input);
  if (
    typeof companyId !== "string" ||
    !companyId.trim() ||
    companyId.length > 128 ||
    (side !== "buy" && side !== "sell") ||
    typeof quantity !== "number" ||
    !Number.isSafeInteger(quantity) ||
    quantity < 1 ||
    typeof expectedQuote !== "number" ||
    !Number.isSafeInteger(expectedQuote) ||
    expectedQuote < 1 ||
    typeof expectedQuoteRevision !== "number" ||
    !Number.isSafeInteger(expectedQuoteRevision) ||
    expectedQuoteRevision < 0 ||
    typeof idempotencyKey !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(idempotencyKey)
  ) {
    throw new LobbyError(
      400,
      "invalid_trade",
      "Kontrollera bolag, antal och kurs.",
    );
  }
  return {
    companyId,
    side,
    quantity,
    expectedQuote,
    expectedQuoteRevision,
    idempotencyKey,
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

function safeAmount(value: bigint): number {
  if (value < 0n || value > maxAmount) {
    throw new LobbyError(
      409,
      "portfolio_limit",
      "Handeln överskrider portföljens gräns.",
    );
  }
  return Number(value);
}

export function getPortfolio(
  db: DatabaseSync,
  partyId: string,
  participantId: string,
): Portfolio {
  const scoped = createRepository(db).forParty(partyId);
  if (!scoped.getParticipant(participantId)) {
    throw new LobbyError(
      404,
      "participant_missing",
      "Spelaren finns inte i sällskapet.",
    );
  }

  type HoldingRow = {
    companyId: string;
    companyName: string;
    quantity: number;
    quote: number;
  };
  const rows = db
    .prepare(
      `SELECT c.id AS companyId, c.name AS companyName, h.quantity, c.quote
     FROM holdings h JOIN companies c ON c.party_id = h.party_id AND c.id = h.company_id
     WHERE h.party_id = ? AND h.participant_id = ? AND h.quantity > 0
     ORDER BY c.name_key, c.id`,
    )
    .all(partyId, participantId) as HoldingRow[];
  const cash = cashBalance(db, partyId, participantId);
  let netValue = cash;
  const holdings = rows.map((row) => {
    const value = BigInt(row.quantity) * BigInt(row.quote);
    netValue += value;
    return { ...row, value: value.toString() };
  });
  return { cash: safeAmount(cash), netValue: netValue.toString(), holdings };
}

type TradeRow = {
  id: string;
  companyId: string;
  side: TradeSide;
  quantity: number;
  quote: number;
  quoteRevision: number;
  cash: number | null;
  holdingQuantity: number | null;
  createdAt: string;
};

function replayTrade(
  db: DatabaseSync,
  partyId: string,
  participantId: string,
  request: TradeRequest,
): TradeReceipt | undefined {
  const row = db
    .prepare(
      `SELECT id, company_id AS companyId, side, quantity, quote, quote_revision AS quoteRevision,
       cash_after AS cash, holding_after AS holdingQuantity, created_at AS createdAt
     FROM trades WHERE party_id = ? AND participant_id = ? AND idempotency_key = ?`,
    )
    .get(partyId, participantId, request.idempotencyKey) as
    TradeRow | undefined;
  if (!row) return;
  if (
    row.companyId !== request.companyId ||
    row.side !== request.side ||
    row.quantity !== request.quantity ||
    row.quote !== request.expectedQuote ||
    row.quoteRevision !== request.expectedQuoteRevision ||
    row.cash === null ||
    row.holdingQuantity === null
  ) {
    throw new LobbyError(
      409,
      "request_conflict",
      "Handelskoden har redan använts.",
    );
  }
  return {
    ...row,
    cash: row.cash,
    holdingQuantity: row.holdingQuantity,
    total: safeAmount(BigInt(row.quantity) * BigInt(row.quote)),
  };
}

export function executeTrade(
  db: DatabaseSync,
  partyId: string,
  participantId: string,
  input: unknown,
): TradeReceipt {
  const request = validateTrade(input);

  return transaction(db, () => {
    const replay = replayTrade(db, partyId, participantId, request);
    if (replay) return replay;

    const scoped = createRepository(db).forParty(partyId);
    const party = scoped.getParty();
    const market = party
      ? readEffectiveMarketState(db, partyId, party.state)
      : undefined;
    if (!market?.tradingOpen) {
      throw new LobbyError(
        409,
        "market_not_open",
        market?.activityHalt
          ? "Handel pausad – aktivitet pågår."
          : "Handeln är stängd eller pausad.",
      );
    }
    const company = scoped.getCompany(request.companyId);
    if (!company)
      throw new LobbyError(404, "company_missing", "Bolaget finns inte.");
    if (company.ownerId === participantId) {
      throw new LobbyError(
        403,
        "self_trade",
        "Du får inte handla i ditt eget bolag.",
      );
    }
    if (
      company.quote !== request.expectedQuote ||
      company.quoteRevision !== request.expectedQuoteRevision
    ) {
      throw new LobbyError(
        409,
        "stale_quote",
        "Kursen har ändrats. Kontrollera kursen och försök igen.",
      );
    }

    const { companyId, side, quantity, idempotencyKey } = request;
    const holding = db
      .prepare(
        "SELECT quantity FROM holdings WHERE party_id = ? AND participant_id = ? AND company_id = ?",
      )
      .get(partyId, participantId, companyId)?.quantity as number | undefined;
    const total = BigInt(quantity) * BigInt(company.quote);
    const beforeCash = cashBalance(db, partyId, participantId);
    const cashChange = side === "buy" ? -total : total;
    const shareChange = side === "buy" ? BigInt(quantity) : -BigInt(quantity);
    const afterCash = beforeCash + cashChange;
    const afterHolding = BigInt(holding ?? 0) + shareChange;

    if (afterCash < 0n) {
      throw new LobbyError(
        409,
        "insufficient_cash",
        "Du har inte tillräckligt med virtuella pengar.",
      );
    }
    if (afterHolding < 0n) {
      throw new LobbyError(
        409,
        "insufficient_holdings",
        "Du har inte så många aktier att sälja.",
      );
    }

    const receipt: TradeReceipt = {
      id: randomUUID(),
      companyId,
      side,
      quantity,
      quote: company.quote,
      quoteRevision: company.quoteRevision,
      total: safeAmount(total),
      cash: safeAmount(afterCash),
      holdingQuantity: safeAmount(afterHolding),
      createdAt: new Date().toISOString(),
    };

    db.prepare(
      `INSERT INTO trades (
         party_id, id, participant_id, company_id, side, quantity, quote, quote_revision,
         idempotency_key, created_at, cash_after, holding_after
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      partyId,
      receipt.id,
      participantId,
      companyId,
      side,
      quantity,
      receipt.quote,
      receipt.quoteRevision,
      idempotencyKey,
      receipt.createdAt,
      receipt.cash,
      receipt.holdingQuantity,
    );
    db.prepare(
      `INSERT INTO cash_entries (party_id, participant_id, id, kind, delta, trade_id, created_at)
       VALUES (?, ?, ?, 'trade', ?, ?, ?)`,
    ).run(
      partyId,
      participantId,
      receipt.id,
      Number(cashChange),
      receipt.id,
      receipt.createdAt,
    );
    db.prepare(
      `INSERT INTO holdings (party_id, participant_id, company_id, quantity) VALUES (?, ?, ?, ?)
       ON CONFLICT (party_id, participant_id, company_id) DO UPDATE SET quantity = excluded.quantity`,
    ).run(partyId, participantId, companyId, receipt.holdingQuantity);
    db.prepare("UPDATE parties SET revision = revision + 1 WHERE id = ?").run(
      partyId,
    );
    return receipt;
  });
}
