import type { PublicCompany } from "@nyarsborsen/shared/lobby";
import type { TradeRequest, TradeSide } from "@nyarsborsen/shared/trading";

const wholeNumber = new Intl.NumberFormat("sv-SE");

export function formatVirtualMoney(amount: number | string | bigint): string {
  const minorUnits = BigInt(amount);
  const absolute = minorUnits < 0n ? -minorUnits : minorUnits;
  return `${minorUnits < 0n ? "−" : ""}${wholeNumber.format(absolute / 100n)},${String(absolute % 100n).padStart(2, "0")} virtuella SEK`;
}

export function previewTrade(
  company: PublicCompany,
  side: TradeSide,
  amount: string,
  cash: number,
  holdings: number,
) {
  const quantity = Number(amount);
  if (
    !/^\d+$/.test(amount) ||
    !Number.isSafeInteger(quantity) ||
    quantity < 1
  ) {
    throw new Error("Ange ett positivt antal hela aktier.");
  }
  if (side === "sell" && quantity > holdings) {
    throw new Error("Du kan bara sälja aktier som du äger.");
  }
  const total = BigInt(company.quote) * BigInt(quantity);
  if (side === "buy" && total > BigInt(cash)) {
    throw new Error("Du har inte tillräckligt med virtuella pengar.");
  }
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Affärens belopp är för stort.");
  }
  return {
    companyId: company.id,
    side,
    quantity,
    expectedQuote: company.quote,
    expectedQuoteRevision: company.quoteRevision,
  } satisfies Omit<TradeRequest, "idempotencyKey">;
}

export function matchesTradeQuote(
  request: TradeRequest,
  company: PublicCompany | undefined,
): boolean {
  return (
    request.companyId === company?.id &&
    request.expectedQuote === company.quote &&
    request.expectedQuoteRevision === company.quoteRevision
  );
}

export function newTradeKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function readPendingTrade(storageKey: string): TradeRequest | null {
  try {
    const saved: Partial<TradeRequest> | null = JSON.parse(
      sessionStorage.getItem(storageKey) ?? "null",
    );
    if (
      saved &&
      typeof saved.companyId === "string" &&
      typeof saved.idempotencyKey === "string" &&
      /^[a-f0-9]{32}$/.test(saved.idempotencyKey) &&
      (saved.side === "buy" || saved.side === "sell") &&
      typeof saved.quantity === "number" &&
      Number.isSafeInteger(saved.quantity) &&
      saved.quantity > 0 &&
      typeof saved.expectedQuote === "number" &&
      Number.isSafeInteger(saved.expectedQuote) &&
      saved.expectedQuote > 0 &&
      typeof saved.expectedQuoteRevision === "number" &&
      Number.isSafeInteger(saved.expectedQuoteRevision) &&
      saved.expectedQuoteRevision >= 0
    ) {
      return {
        companyId: saved.companyId,
        idempotencyKey: saved.idempotencyKey,
        side: saved.side,
        quantity: saved.quantity,
        expectedQuote: saved.expectedQuote,
        expectedQuoteRevision: saved.expectedQuoteRevision,
      };
    }
  } catch {
    // Browsers can restrict storage. The current tab still handles retries.
  }
  return null;
}

export function rememberPendingTrade(
  storageKey: string,
  request: TradeRequest | null,
) {
  try {
    if (request) sessionStorage.setItem(storageKey, JSON.stringify(request));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // The pending request is also retained in component state.
  }
}
