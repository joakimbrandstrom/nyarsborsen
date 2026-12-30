export const appRoutes = ["/tv", "/play", "/host"] as const;

export interface HealthResponse {
  status: "ok";
}

export {
  ACTIVITY_DIFFICULTIES,
  ACTIVITY_DIFFICULTY_SCALES,
  activityDifficultyScale,
  calculateQuote,
  calculateQuoteForDifficulty,
  DEFAULT_ACTIVITY_DIFFICULTY,
  DEFAULT_MARKET_RULES,
  isActivityDifficulty,
  scaledImpactBps,
  MARKET_IMPACT_KEYS,
  MAX_QUOTE,
  validateMarketRules,
  type ActivityDifficulty,
  type ImpactScale,
  type MarketImpact,
  type MarketRules,
} from "./market-rules.js";

export {
  companyCeoName,
  investorAwardNames,
  standingInvestorName,
  storedDisplayName,
} from "./live.js";

export type {
  DividendCredit,
  DividendHolder,
  DividendPreview,
  HostDividend,
  PublicDividend,
} from "./dividends.js";
