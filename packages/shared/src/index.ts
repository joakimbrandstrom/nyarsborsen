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
  ACTIVITY_CATEGORIES,
  activityCategoryLabel,
  DEFAULT_OPTIONAL_EVENT_SETTINGS,
  isActivityCategory,
  isOptionalEventType,
  OPTIONAL_EVENT_SETTING_KEYS,
  OPTIONAL_EVENT_STATES,
  OPTIONAL_EVENT_TEMPLATES,
  OPTIONAL_EVENT_TYPES,
  PRESS_CONFERENCE_MS,
  PRESS_CONFERENCE_SECONDS,
  type ActivityCategoryId,
  type HostOptionalEvent,
  type InsiderTip,
  type OptionalEventChange,
  type OptionalEventPreview,
  type OptionalEventQuoteChange,
  type OptionalEventSettings,
  type OptionalEventSettlement,
  type OptionalEventState,
  type OptionalEventTemplate,
  type OptionalEventType,
  type PublicOptionalEvent,
} from "./optional-events.js";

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
