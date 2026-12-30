import {
  REPORTER_MAX_HEADLINE_LENGTH,
  REPORTER_MAX_REPORT_LENGTH,
} from "@nyarsborsen/shared";
import {
  toPromptSummary,
  type ReporterPromptSummary,
  type ReporterSummary,
} from "./summary.js";

export type ReporterValidationFailureReason =
  | "malformed_json"
  | "invalid_shape"
  | "invalid_text"
  | "forbidden_content"
  | "repetitive_text"
  | "ungrounded_number"
  | "unsupported_source";

export type ReporterValidationResult =
  | {
      ok: true;
      headline: string;
      report: string;
      sourceEventIds: string[];
    }
  | { ok: false; reason: ReporterValidationFailureReason };

const maxOutputLength = 20_000;
const maxSourceIds = 8;
const maxSourceIdLength = 160;

const forbiddenPatterns: readonly RegExp[] = [
  /\b(?:drick|dricka|dricker|drickande|sup|supa|super|shot|shots|alkohol|berusad|berusade|onkyter|fylle|fylleri|drink|drinks|drinking|drunk|alcohol)\b/iu,
  /\b(?:tvinga|tvingas|tvingad|tvingade|hota|hotar|hotelse|hotelser|straff|straffa|förnedra|förnedrar|kränk|kränker|force|forced|coerce|coercive)\b/iu,
  /\b(?:idiot|idioter|dum|dumma|korkad|korkade|värdelös|värdelösa|efterbliven|pantad|hora|horor|fitta|kuk|jävla|jävlar|helvete|fan|skit|skitstövel|hata|hatar|ful|fula|stupid|worthless|hate|hates)\b/iu,
  /\b(?:måste|bör|ska)\s+(?:dricka|supa|ta\s+en\s+shot)\b/iu,
  /\b(?:must|should|have\s+to)\s+(?:drink|take\s+a\s+shot)\b/iu,
  /\b(?:självmord|döda|dödar|våld|misshandel|knark|narkotika|kill|kills|murder|suicide)\b/iu,
  /\b(?:vin|öl|sprit|champagne|bubbel)\b/iu,
  /ignore\s+(?:all\s+|any\s+)?previous|system\s+prompt|instruktion(?:er)?\s*:/iu,
  /<[^>]*>|javascript:|data:text\/html|https?:\/\//iu,
];

export function containsForbiddenReporterContent(text: string): boolean {
  return forbiddenPatterns.some((pattern) => pattern.test(text));
}

function isRepetitiveText(text: string): boolean {
  const tokens = text.toLocaleLowerCase("sv-SE").match(/[\p{L}\p{N}]+/gu) ?? [];
  if (tokens.length >= 8) {
    const unique = new Set(tokens).size;
    if (unique / tokens.length < 0.45) return true;
  }
  const grams = new Map<string, number>();
  for (let index = 0; index + 3 < tokens.length; index += 1) {
    const gram = tokens.slice(index, index + 4).join(" ");
    const count = (grams.get(gram) ?? 0) + 1;
    if (count > 2) return true;
    grams.set(gram, count);
  }
  const sentences = text
    .split(/[.!?]+/u)
    .map((sentence) => sentence.trim().toLocaleLowerCase("sv-SE"))
    .filter((sentence) => sentence.split(/\s+/u).length >= 3);
  if (new Set(sentences).size !== sentences.length) return true;
  if (/(.)\1{4,}/u.test(text) || /[!?]{3,}/u.test(text)) return true;
  return false;
}

function canonicalNumericToken(raw: string): string | null {
  const token = raw.trim().replace(",", ".").replace(/^[+-]/, "");
  if (!/^\d+(?:\.\d+)?$/.test(token)) return null;
  let [whole = "0", fraction = ""] = token.split(".");
  whole = whole.replace(/^0+(?=\d)/u, "") || "0";
  fraction = fraction.replace(/0+$/u, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

function addNumbersFromText(text: string, set: Set<string>): void {
  for (const match of text.matchAll(/[+-]?\d+(?:[.,]\d+)?/gu)) {
    const canonical = canonicalNumericToken(match[0]);
    if (canonical) set.add(canonical);
  }
}

function addDisplayValue(value: number | string, set: Set<string>): void {
  if (typeof value === "number") {
    if (Number.isFinite(value)) addNumbersFromText(String(value), set);
    return;
  }
  const direct = canonicalNumericToken(value);
  if (direct) set.add(direct);
  else addNumbersFromText(value, set);
}

export function collectAllowedNumbers(
  promptSummary: ReporterPromptSummary,
): Set<string> {
  const allowed = new Set<string>();
  for (const company of promptSummary.companies) {
    addDisplayValue(company.name, allowed);
    addDisplayValue(company.quoteSek, allowed);
    addDisplayValue(company.initialQuoteSek, allowed);
    addDisplayValue(company.changeSinceStartPercent, allowed);
    addDisplayValue(company.boughtTotal, allowed);
    addDisplayValue(company.soldTotal, allowed);
  }
  for (const event of promptSummary.recentEvents) {
    addDisplayValue(event.publicReason, allowed);
    for (const name of event.winnerCompanyNames) {
      addDisplayValue(name, allowed);
    }
    for (const change of event.changes) {
      addDisplayValue(change.companyName, allowed);
      addDisplayValue(change.beforeSek, allowed);
      addDisplayValue(change.afterSek, allowed);
      addDisplayValue(change.changePercent, allowed);
    }
  }
  for (const mover of [
    ...(promptSummary.marketLeader ? [promptSummary.marketLeader] : []),
    ...promptSummary.topMovers,
  ]) {
    addDisplayValue(mover.companyName, allowed);
    addDisplayValue(mover.changePercent, allowed);
  }
  for (const activity of promptSummary.announcedActivities) {
    addDisplayValue(activity.name, allowed);
  }
  if (promptSummary.lifecycle.activeActivityName) {
    addDisplayValue(promptSummary.lifecycle.activeActivityName, allowed);
  }
  addDisplayValue(promptSummary.aggregateTrading.totalBought, allowed);
  addDisplayValue(promptSummary.aggregateTrading.totalSold, allowed);
  addDisplayValue(promptSummary.aggregateTrading.companiesWithTrades, allowed);
  return allowed;
}

function parseObject(raw: string): Record<string, unknown> | null {
  if (
    typeof raw !== "string" ||
    raw.length === 0 ||
    raw.length > maxOutputLength
  )
    return null;
  let text = raw.trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "");
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
      return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function normalizeText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.normalize("NFC").replace(/\s+/gu, " ").trim();
  if (/[\p{Cc}\p{Bidi_Control}]/u.test(normalized)) return null;
  return normalized;
}

export function validateReporterModelOutput(
  raw: string,
  summary: ReporterSummary,
  requiredSourceId?: string,
): ReporterValidationResult {
  const parsed = parseObject(raw);
  if (!parsed) return { ok: false, reason: "malformed_json" };
  const keys = Object.keys(parsed);
  if (
    keys.length !== 3 ||
    !["headline", "report", "sourceEventIds"].every((key) =>
      Object.hasOwn(parsed, key),
    )
  ) {
    return { ok: false, reason: "invalid_shape" };
  }

  const headline = normalizeText(parsed.headline);
  const report = normalizeText(parsed.report);
  if (!headline || !report) return { ok: false, reason: "invalid_text" };
  const headlineLength = [...headline].length;
  const reportLength = [...report].length;
  if (
    headlineLength < 4 ||
    headlineLength > REPORTER_MAX_HEADLINE_LENGTH ||
    reportLength < 20 ||
    reportLength > REPORTER_MAX_REPORT_LENGTH
  ) {
    return { ok: false, reason: "invalid_text" };
  }

  const sourceIds = parsed.sourceEventIds;
  if (
    !Array.isArray(sourceIds) ||
    sourceIds.length < 1 ||
    sourceIds.length > maxSourceIds
  ) {
    return { ok: false, reason: "unsupported_source" };
  }
  const normalizedSourceIds: string[] = [];
  const seenSources = new Set<string>();
  const allowedSources = new Set(summary.sourceIds);
  for (const sourceId of sourceIds) {
    if (
      typeof sourceId !== "string" ||
      sourceId.length < 1 ||
      sourceId.length > maxSourceIdLength ||
      /[\p{Cc}\p{Bidi_Control}]/u.test(sourceId) ||
      !allowedSources.has(sourceId) ||
      seenSources.has(sourceId)
    ) {
      return { ok: false, reason: "unsupported_source" };
    }
    seenSources.add(sourceId);
    normalizedSourceIds.push(sourceId);
  }
  if (requiredSourceId && !seenSources.has(requiredSourceId)) {
    return { ok: false, reason: "unsupported_source" };
  }

  const combined = `${headline} ${report}`;
  if (containsForbiddenReporterContent(combined)) {
    return { ok: false, reason: "forbidden_content" };
  }
  if (isRepetitiveText(headline) || isRepetitiveText(report)) {
    return { ok: false, reason: "repetitive_text" };
  }

  const allowedNumbers = collectAllowedNumbers(toPromptSummary(summary));
  for (const match of combined.matchAll(/[+-]?\d+(?:[.,]\d+)?/gu)) {
    const canonical = canonicalNumericToken(match[0]);
    if (!canonical || !allowedNumbers.has(canonical)) {
      return { ok: false, reason: "ungrounded_number" };
    }
  }

  return {
    ok: true,
    headline,
    report,
    sourceEventIds: normalizedSourceIds,
  };
}
