import type { ReporterModelClient } from "./llm.js";

export const REPORTER_LLM_DEFAULT_TIMEOUT_MS = 4000;
export const REPORTER_LLM_MIN_TIMEOUT_MS = 100;
export const REPORTER_LLM_MAX_TIMEOUT_MS = 15_000;

export interface ReporterLlmConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs: number;
}

export interface ReporterRuntimeConfig {
  llm?: ReporterLlmConfig;
  /** Test/integration hook; replaces the OpenAI-compatible HTTP client. */
  complete?: ReporterModelClient;
  /** Timeout applied to the injected model client. */
  completeTimeoutMs?: number;
  now?: () => Date;
  random?: () => number;
  tickIntervalMs?: number;
  cooldownMs?: number;
  displayMs?: number;
  historyLimit?: number;
  eventMaxAgeMs?: number;
  majorTradeThreshold?: number;
  autoStart?: boolean;
  maxParties?: number;
}

function readTimeout(environment: NodeJS.ProcessEnv): number {
  const raw = environment.REPORTER_LLM_TIMEOUT_MS?.trim();
  if (raw === undefined || raw === "") return REPORTER_LLM_DEFAULT_TIMEOUT_MS;
  const value = Number(raw);
  if (
    !/^\d+$/.test(raw) ||
    !Number.isSafeInteger(value) ||
    value < REPORTER_LLM_MIN_TIMEOUT_MS ||
    value > REPORTER_LLM_MAX_TIMEOUT_MS
  ) {
    throw new Error(
      `REPORTER_LLM_TIMEOUT_MS must be an integer between ${REPORTER_LLM_MIN_TIMEOUT_MS} and ${REPORTER_LLM_MAX_TIMEOUT_MS}.`,
    );
  }
  return value;
}

export function readReporterLlmConfig(
  environment: NodeJS.ProcessEnv = process.env,
): ReporterLlmConfig | undefined {
  const rawBaseUrl = environment.REPORTER_LLM_BASE_URL?.trim();
  const rawModel = environment.REPORTER_LLM_MODEL?.trim();
  const timeoutMs = readTimeout(environment);
  if (!rawBaseUrl && !rawModel) return undefined;
  if (!rawBaseUrl || !rawModel) {
    throw new Error(
      "Set both REPORTER_LLM_BASE_URL and REPORTER_LLM_MODEL to enable the optional reporter model.",
    );
  }
  if (rawBaseUrl.length > 512) {
    throw new Error("REPORTER_LLM_BASE_URL is too long.");
  }
  const url = URL.parse(rawBaseUrl);
  if (
    !url ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "REPORTER_LLM_BASE_URL must be an http(s) base URL without credentials, query or fragment.",
    );
  }
  let pathname = url.pathname;
  while (pathname.endsWith("/")) pathname = pathname.slice(0, -1);
  const baseUrl = `${url.origin}${pathname}`;
  if (rawModel.length > 120 || /[\p{Cc}\p{Bidi_Control}]/u.test(rawModel)) {
    throw new Error("REPORTER_LLM_MODEL is invalid.");
  }
  const rawKey = environment.REPORTER_LLM_API_KEY?.trim();
  if (
    rawKey &&
    (rawKey.length > 500 || /[\p{Cc}\p{Bidi_Control}]/u.test(rawKey))
  ) {
    throw new Error("REPORTER_LLM_API_KEY is invalid.");
  }
  return {
    baseUrl,
    model: rawModel,
    ...(rawKey ? { apiKey: rawKey } : {}),
    timeoutMs,
  };
}
