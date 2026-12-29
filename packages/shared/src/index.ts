export const appRoutes = ["/tv", "/play", "/host"] as const;

export interface HealthResponse {
  status: "ok";
}

export {
  calculateQuote,
  DEFAULT_MARKET_RULES,
  MARKET_IMPACT_KEYS,
  MAX_QUOTE,
  validateMarketRules,
  type MarketImpact,
  type MarketRules,
} from "./market-rules.js";

export {
  companyCeoName,
  investorAwardNames,
  standingInvestorName,
  storedDisplayName,
} from "./live.js";
