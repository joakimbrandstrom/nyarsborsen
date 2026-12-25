export type TradeSide = "buy" | "sell";

export interface TradeRequest {
  companyId: string;
  side: TradeSide;
  quantity: number;
  expectedQuote: number;
  expectedQuoteRevision: number;
  idempotencyKey: string;
}

export interface TradeReceipt {
  id: string;
  companyId: string;
  side: TradeSide;
  quantity: number;
  quote: number;
  quoteRevision: number;
  total: number;
  cash: number;
  holdingQuantity: number;
  createdAt: string;
}

export interface PortfolioHolding {
  companyId: string;
  companyName: string;
  quantity: number;
  quote: number;
  /** Exact minor-unit amount as a base-10 integer. */
  value: string;
}

export interface Portfolio {
  cash: number;
  /** Exact minor-unit amount as a base-10 integer. */
  netValue: string;
  holdings: PortfolioHolding[];
}
