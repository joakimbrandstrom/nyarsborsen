export const appRoutes = ["/tv", "/play", "/host"] as const;

export interface HealthResponse {
  status: "ok";
}

export {
  ACTIVITY_DIFFICULTIES,
  ACTIVITY_DIFFICULTY_SCALES,
  ACTIVITY_RANK_IMPACT_KEYS,
  activityDifficultyScale,
  calculateQuote,
  calculateQuoteForDifficulty,
  DEFAULT_ACTIVITY_DIFFICULTY,
  DEFAULT_MARKET_RULES,
  isActivityDifficulty,
  LEGACY_DEFAULT_MARKET_RULES,
  scaledImpactBps,
  MARKET_IMPACT_KEYS,
  MAX_QUOTE,
  validateMarketRules,
  type ActivityDifficulty,
  type ActivityRankImpact,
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
  OPTIONAL_EVENT_SETTING_LABELS,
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
  type OptionalEventSettingKey,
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
  GamePlacement,
  GameResultOutcome,
  LastPlaceChoice,
} from "./live.js";

export type {
  DividendCredit,
  DividendHolder,
  DividendPreview,
  HostDividend,
  PublicDividend,
} from "./dividends.js";

export {
  isShareholderMeetingChallengeId,
  isShareholderMeetingChoice,
  SHAREHOLDER_MEETING_CHALLENGE_IDS,
  SHAREHOLDER_MEETING_CHALLENGE_TEMPLATES,
  SHAREHOLDER_MEETING_CHOICES,
  SHAREHOLDER_MEETING_STATES,
  shareholderMeetingChallenge,
  shareholderMeetingChoiceLabel,
  shareholderMeetingStateLabel,
  type HostShareholderMeeting,
  type HostShareholderMeetingEligibleVoter,
  type PlayerShareholderMeeting,
  type PublicShareholderMeeting,
  type ShareholderMeetingChallengeId,
  type ShareholderMeetingChallengeTemplate,
  type ShareholderMeetingChoice,
  type ShareholderMeetingOutcome,
  type ShareholderMeetingResult,
  type ShareholderMeetingState,
  type ShareholderMeetingVote,
  type ShareholderMeetingVoteReceipt,
} from "./shareholder-meetings.js";
