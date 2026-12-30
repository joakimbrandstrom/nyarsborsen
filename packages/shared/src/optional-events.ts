export const OPTIONAL_EVENT_TYPES = [
  "insider",
  "press_conference",
  "duel",
  "alliance",
] as const;

export type OptionalEventType = (typeof OPTIONAL_EVENT_TYPES)[number];

export const OPTIONAL_EVENT_STATES = [
  "active",
  "settled",
  "cancelled",
  "skipped",
] as const;

export type OptionalEventState = (typeof OPTIONAL_EVENT_STATES)[number];

export interface OptionalEventSettings {
  insider: boolean;
  press_conference: boolean;
  duel: boolean;
  alliance: boolean;
  general_meeting: boolean;
}

export const OPTIONAL_EVENT_SETTING_KEYS = [
  "insider",
  "press_conference",
  "duel",
  "alliance",
  "general_meeting",
] as const;

export type OptionalEventSettingKey =
  (typeof OPTIONAL_EVENT_SETTING_KEYS)[number];

export const DEFAULT_OPTIONAL_EVENT_SETTINGS = Object.freeze({
  insider: false,
  press_conference: false,
  duel: false,
  alliance: false,
  general_meeting: false,
}) satisfies OptionalEventSettings;

export function isOptionalEventType(
  value: unknown,
): value is OptionalEventType {
  return (
    typeof value === "string" &&
    (OPTIONAL_EVENT_TYPES as readonly string[]).includes(value)
  );
}

export const OPTIONAL_EVENT_SETTING_LABELS = Object.freeze({
  insider: "Insiderinformation",
  press_conference: "Presskonferens",
  duel: "Duell",
  alliance: "Allians",
  general_meeting: "Aktieägarstämma",
}) satisfies Record<OptionalEventSettingKey, string>;

export const ACTIVITY_CATEGORIES = [
  { id: "physical", label: "Fysisk aktivitet" },
  { id: "knowledge", label: "Kunskap och frågesport" },
  { id: "creative", label: "Kreativitet" },
  { id: "social", label: "Sällskap och samarbete" },
  { id: "performance", label: "Show och framträdande" },
  { id: "strategy", label: "Strategi och spel" },
] as const;

export type ActivityCategoryId = (typeof ACTIVITY_CATEGORIES)[number]["id"];

export function isActivityCategory(
  value: unknown,
): value is ActivityCategoryId {
  return ACTIVITY_CATEGORIES.some((category) => category.id === value);
}

export function activityCategoryLabel(category: ActivityCategoryId): string {
  return (
    ACTIVITY_CATEGORIES.find((entry) => entry.id === category)?.label ??
    "Aktivitetskategori"
  );
}

export interface OptionalEventTemplate {
  type: OptionalEventType;
  label: string;
  description: string;
}

export const OPTIONAL_EVENT_TEMPLATES = Object.freeze({
  insider: Object.freeze({
    type: "insider",
    label: "Insiderinformation",
    description:
      "En vald spelare får veta nästa aktivitetskategori. Resultat och privata kurser delas aldrig.",
  }),
  press_conference: Object.freeze({
    type: "press_conference",
    label: "Presskonferens",
    description: "En 30-sekunders företagspresentation med timer.",
  }),
  duel: Object.freeze({
    type: "duel",
    label: "Duell",
    description:
      "Frivillig duell mellan valda bolag. Värden registrerar resultatet.",
  }),
  alliance: Object.freeze({
    type: "alliance",
    label: "Allians",
    description:
      "Frivillig allians mellan valda bolag. Värden registrerar resultatet.",
  }),
}) satisfies Record<OptionalEventType, OptionalEventTemplate>;

/** The press conference timer is fixed at 30 seconds. */
export const PRESS_CONFERENCE_SECONDS = 30;
export const PRESS_CONFERENCE_MS = PRESS_CONFERENCE_SECONDS * 1_000;

export interface PublicOptionalEvent {
  id: string;
  type: OptionalEventType;
  state: OptionalEventState;
  title: string;
  description: string;
  createdAt: string;
  startedAt: string;
  endsAt: string | null;
  settledAt: string | null;
  revision: number;
  companyIds: string[];
}

export interface HostOptionalEvent extends PublicOptionalEvent {
  participantId: string | null;
  participantName: string | null;
  category: ActivityCategoryId | null;
  companyId: string | null;
  finalizedAt: string | null;
  finalizedRevision: number | null;
  finalizeReason: string | null;
}

export interface InsiderTip {
  eventId: string;
  category: ActivityCategoryId;
  categoryLabel: string;
  createdAt: string;
  state: OptionalEventState;
  settledAt: string | null;
}

export interface OptionalEventChange {
  companyId: string;
  beforeQuote: number;
  quote: number;
  impactBps: number;
  outcome?: "duel" | "custom";
}

export interface OptionalEventPreview {
  revision: number;
  changes: OptionalEventChange[];
}

export interface OptionalEventQuoteChange {
  companyId: string;
  beforeQuote: number;
  quote: number;
}

export interface OptionalEventSettlement {
  id: string;
  revision: number;
  kind: "optional";
  reason: string;
  createdAt: string;
  changes: OptionalEventQuoteChange[];
  event: HostOptionalEvent;
}
