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
  DEFAULT_MISSION_PACK,
  DEFAULT_MISSION_PACK_ID,
  DEFAULT_MISSION_PACK_VERSION,
  DEFAULT_PARTY_SETTINGS,
  DEFAULT_PARTY_TEMPLATE_RULES,
  MAX_CONTENT_DESCRIPTION_LENGTH,
  MAX_CONTENT_ID_LENGTH,
  MAX_CONTENT_NAME_LENGTH,
  MAX_CONTENT_VERSION,
  MAX_MISSIONS_PER_PACK,
  MAX_MISSION_CONTENT_LENGTH,
  MAX_MISSION_PACKS_PER_TEMPLATE,
  validateContentId,
  validateContentVersion,
  validateMissionPackExport,
  validateMissionPackInput,
  validatePartySettings,
  validateTemplateExport,
  validateTemplateInput,
  type MissionPackInput,
  type MissionPackRef,
  type MissionPackVersion,
  type MissionTemplate,
  type PartySettings,
  type PartyTemplateInput,
  type PartyTemplateRef,
  type PartyTemplateVersion,
} from "./content.js";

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
