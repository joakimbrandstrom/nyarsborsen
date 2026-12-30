export type DividendState = "announced" | "settled";

export interface PublicDividend {
  id: string;
  companyId: string;
  companyName: string;
  amountPerShare: number;
  state: DividendState;
  createdAt: string;
  settledAt: string | null;
}

export interface DividendHolder {
  participantId: string;
  participantName: string;
  quantity: number;
  amount: number;
}

export interface HostDividend extends PublicDividend {
  revision: number;
  settledRevision: number | null;
  /** Exact total share quantity as a base-10 integer. */
  totalQuantity: string;
  /** Exact minor-unit payout total as a base-10 integer. */
  totalAmount: string;
  holders: DividendHolder[];
}

export interface DividendPreview {
  revision: number;
  companyId: string;
  companyName: string;
  amountPerShare: number;
  /** Exact total share quantity as a base-10 integer. */
  totalQuantity: string;
  /** Exact minor-unit payout total as a base-10 integer. */
  totalAmount: string;
  holders: DividendHolder[];
}

export interface DividendCredit {
  dividendId: string;
  companyId: string;
  companyName: string;
  quantity: number;
  amountPerShare: number;
  amount: number;
  settledAt: string;
}
