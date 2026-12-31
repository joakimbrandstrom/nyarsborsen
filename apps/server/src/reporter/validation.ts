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

const forbiddenWords = new Set([
  "drick",
  "dricka",
  "dricker",
  "drickande",
  "sup",
  "supa",
  "super",
  "shot",
  "shots",
  "alkohol",
  "berusad",
  "berusade",
  "onkyter",
  "fylle",
  "fylleri",
  "drink",
  "drinks",
  "drinking",
  "drunk",
  "alcohol",
  "tvinga",
  "tvingas",
  "tvingad",
  "tvingade",
  "hota",
  "hotar",
  "hotelse",
  "hotelser",
  "straff",
  "straffa",
  "förnedra",
  "förnedrar",
  "kränk",
  "kränker",
  "force",
  "forced",
  "coerce",
  "coercive",
  "idiot",
  "idioter",
  "dum",
  "dumma",
  "korkad",
  "korkade",
  "värdelös",
  "värdelösa",
  "efterbliven",
  "pantad",
  "hora",
  "horor",
  "fitta",
  "kuk",
  "jävla",
  "jävlar",
  "helvete",
  "fan",
  "skit",
  "skitstövel",
  "hata",
  "hatar",
  "ful",
  "fula",
  "stupid",
  "worthless",
  "hate",
  "hates",
  "självmord",
  "döda",
  "dödar",
  "våld",
  "misshandel",
  "knark",
  "narkotika",
  "kill",
  "kills",
  "murder",
  "suicide",
  "vin",
  "öl",
  "sprit",
  "champagne",
  "bubbel",
]);

const forbiddenPhrases: readonly (readonly string[])[] = [
  ["ignore", "previous"],
  ["ignore", "all", "previous"],
  ["ignore", "any", "previous"],
  ["system", "prompt"],
];

function containsTokenSequence(
  tokens: readonly string[],
  sequence: readonly string[],
): boolean {
  for (let index = 0; index <= tokens.length - sequence.length; index += 1) {
    let matches = true;
    for (let offset = 0; offset < sequence.length; offset += 1) {
      if (tokens[index + offset] !== sequence[offset]) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }
  return false;
}

export function containsForbiddenReporterContent(text: string): boolean {
  const lowered = text.toLocaleLowerCase("sv-SE");
  if (
    lowered.includes("<") ||
    lowered.includes(">") ||
    lowered.includes("javascript:") ||
    lowered.includes("data:text/html") ||
    lowered.includes("http://") ||
    lowered.includes("https://") ||
    lowered.includes("instruktion:") ||
    lowered.includes("instruktioner:")
  ) {
    return true;
  }
  const tokens = lowered.match(/[\p{L}\p{N}]+/gu) ?? [];
  for (const token of tokens) {
    if (forbiddenWords.has(token)) return true;
  }
  for (const phrase of forbiddenPhrases) {
    if (containsTokenSequence(tokens, phrase)) return true;
  }
  return false;
}

function hasRepeatedCharacterRun(
  text: string,
  target: string,
  minimum: number,
): boolean {
  let run = 0;
  for (const character of text) {
    if (character === target) {
      run += 1;
      if (run >= minimum) return true;
    } else {
      run = 0;
    }
  }
  return false;
}

function hasAnyRepeatedCharacterRun(text: string, minimum: number): boolean {
  let previous = "";
  let run = 0;
  for (const character of text) {
    // Long digit runs are valid numbers (for example 1000000,00), not spam.
    if (character === previous && !isAsciiDigit(character)) {
      run += 1;
      if (run >= minimum) return true;
    } else {
      previous = character;
      run = 1;
    }
  }
  return false;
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
  if (hasAnyRepeatedCharacterRun(text, 5)) return true;
  if (
    hasRepeatedCharacterRun(text, "!", 3) ||
    hasRepeatedCharacterRun(text, "?", 3)
  ) {
    return true;
  }
  return false;
}

function canonicalNumericToken(raw: string): string | null {
  let token = raw.trim().replace(",", ".");
  if (token.startsWith("+") || token.startsWith("-")) token = token.slice(1);
  if (!/^\d+(?:\.\d+)?$/.test(token)) return null;
  let [whole = "0", fraction = ""] = token.split(".");
  while (whole.length > 1 && whole.startsWith("0")) whole = whole.slice(1);
  while (fraction.endsWith("0")) fraction = fraction.slice(0, -1);
  return fraction ? `${whole}.${fraction}` : whole;
}

function isAsciiDigit(character: string | undefined): boolean {
  return character !== undefined && character >= "0" && character <= "9";
}

function extractNumericTokens(text: string): string[] {
  const tokens: string[] = [];
  let start = -1;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] ?? "";
    if (start < 0) {
      if (
        ((character === "+" || character === "-") &&
          isAsciiDigit(text[index + 1])) ||
        isAsciiDigit(character)
      ) {
        start = index;
      }
      continue;
    }
    if (isAsciiDigit(character)) continue;
    if (
      (character === "." || character === ",") &&
      isAsciiDigit(text[index + 1])
    ) {
      continue;
    }
    tokens.push(text.slice(start, index));
    start = -1;
    if (
      (character === "+" || character === "-") &&
      isAsciiDigit(text[index + 1])
    ) {
      start = index;
    }
  }
  if (start >= 0) tokens.push(text.slice(start));
  return tokens;
}

function hasDigitSpaceDigit(text: string): boolean {
  let digitSeen = false;
  let spaceAfterDigit = false;
  for (const character of text) {
    if (isAsciiDigit(character)) {
      if (spaceAfterDigit) return true;
      digitSeen = true;
    } else if (digitSeen && character.trim().length === 0) {
      spaceAfterDigit = true;
    } else {
      digitSeen = false;
      spaceAfterDigit = false;
    }
  }
  return false;
}

function addNumbersFromText(text: string, set: Set<string>): void {
  for (const token of extractNumericTokens(text)) {
    const canonical = canonicalNumericToken(token);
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
  if (promptSummary.marketIndex) {
    addDisplayValue(promptSummary.marketIndex.name, allowed);
    addDisplayValue(promptSummary.marketIndex.value, allowed);
    addDisplayValue(promptSummary.marketIndex.changePercent, allowed);
    addDisplayValue(promptSummary.marketIndex.memberCount, allowed);
  }
  if (promptSummary.final) {
    addDisplayValue(promptSummary.final.companyCount, allowed);
    addDisplayValue(promptSummary.final.awards.mostApprovedMissions, allowed);
    for (const name of promptSummary.final.awards.investorNames) {
      addDisplayValue(name, allowed);
    }
    for (const name of promptSummary.final.awards.growthCompanyNames) {
      addDisplayValue(name, allowed);
    }
    for (const name of promptSummary.final.awards.missionCompanyNames) {
      addDisplayValue(name, allowed);
    }
    for (const entry of promptSummary.final.leaderboard) {
      addDisplayValue(entry.rank, allowed);
      addDisplayValue(entry.investorName, allowed);
      addDisplayValue(entry.companyName, allowed);
      addDisplayValue(entry.netValueSek, allowed);
    }
  }
  return allowed;
}

function stripCodeFence(text: string): string {
  let cleaned = text.trim();
  if (!cleaned.startsWith("```")) return cleaned;
  const newline = cleaned.indexOf("\n");
  if (newline >= 0) {
    cleaned = cleaned.slice(newline + 1);
  } else if (cleaned.toLocaleLowerCase("sv-SE").startsWith("```json")) {
    cleaned = cleaned.slice("```json".length);
  } else {
    cleaned = cleaned.slice(3);
  }
  if (cleaned.endsWith("```")) cleaned = cleaned.slice(0, -3);
  return cleaned.trim();
}

function parseObject(raw: string): Record<string, unknown> | null {
  if (
    typeof raw !== "string" ||
    raw.length === 0 ||
    raw.length > maxOutputLength
  )
    return null;
  const text = stripCodeFence(raw);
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
  if (hasDigitSpaceDigit(combined)) {
    return { ok: false, reason: "ungrounded_number" };
  }

  const allowedNumbers = collectAllowedNumbers(toPromptSummary(summary));
  for (const token of extractNumericTokens(combined)) {
    const canonical = canonicalNumericToken(token);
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
