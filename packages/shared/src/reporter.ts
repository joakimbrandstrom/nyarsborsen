export const DEFAULT_REPORTER_SETTINGS: ReporterSettings = {
  enabled: false,
  quiet: false,
  minIntervalSeconds: 180,
  maxIntervalSeconds: 480,
};

export const REPORTER_MIN_INTERVAL_SECONDS = 30;
export const REPORTER_MAX_INTERVAL_SECONDS = 3600;
export const REPORTER_COOLDOWN_MS = 30_000;
export const REPORTER_DISPLAY_MS = 15_000;
export const REPORTER_HISTORY_LIMIT = 20;
export const REPORTER_PUBLIC_HISTORY_LIMIT = 5;
export const REPORTER_MAX_HEADLINE_LENGTH = 90;
export const REPORTER_MAX_REPORT_LENGTH = 400;

export interface ReporterSettings {
  enabled: boolean;
  quiet: boolean;
  minIntervalSeconds: number;
  maxIntervalSeconds: number;
}

export interface ReporterChange {
  companyId: string;
  beforeQuote: number;
  quote: number;
}

export type ReporterTrigger = "event" | "scheduled" | "manual";
export type ReporterSource = "llm" | "template";

export interface ReporterMessage {
  id: string;
  revision: number;
  createdAt: string;
  expiresAt: string;
  headline: string;
  report: string;
  trigger: ReporterTrigger;
  source: ReporterSource;
  companyIds: string[];
  sourceEventIds: string[];
  changes: ReporterChange[];
  dismissed: boolean;
}

export interface PublicReporterState {
  active: ReporterMessage | null;
  /** Bounded recent history so a reconnecting TV can recover messages. */
  messages: ReporterMessage[];
}

export interface HostReporterState {
  settings: ReporterSettings;
  activeMessage: ReporterMessage | null;
  messages: ReporterMessage[];
  llmConfigured: boolean;
  nextScheduledAt: string | null;
}

function requireExactFields(input: unknown): Record<string, unknown> {
  const fields = [
    "enabled",
    "quiet",
    "minIntervalSeconds",
    "maxIntervalSeconds",
  ];
  if (
    input === null ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    !fields.every((field) => Object.hasOwn(input, field)) ||
    Object.keys(input).length !== fields.length
  ) {
    throw new RangeError("Invalid reporter settings fields");
  }
  return input as Record<string, unknown>;
}

function requireInterval(value: unknown, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < REPORTER_MIN_INTERVAL_SECONDS ||
    value > REPORTER_MAX_INTERVAL_SECONDS
  ) {
    throw new RangeError(
      `${label} must be an integer within the allowed range`,
    );
  }
  return value;
}

export function validateReporterSettings(input: unknown): ReporterSettings {
  const values = requireExactFields(input);
  if (
    typeof values.enabled !== "boolean" ||
    typeof values.quiet !== "boolean"
  ) {
    throw new RangeError("Reporter settings flags must be booleans");
  }
  const minIntervalSeconds = requireInterval(
    values.minIntervalSeconds,
    "Shortest reporter interval",
  );
  const maxIntervalSeconds = requireInterval(
    values.maxIntervalSeconds,
    "Longest reporter interval",
  );
  if (minIntervalSeconds > maxIntervalSeconds) {
    throw new RangeError(
      "Shortest reporter interval cannot exceed the longest interval",
    );
  }
  return {
    enabled: values.enabled,
    quiet: values.quiet,
    minIntervalSeconds,
    maxIntervalSeconds,
  };
}
