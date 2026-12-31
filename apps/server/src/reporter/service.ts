import { randomInt, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_REPORTER_SETTINGS,
  REPORTER_COOLDOWN_MS,
  REPORTER_HISTORY_LIMIT,
  REPORTER_PUBLIC_HISTORY_LIMIT,
  validateReporterSettings,
  type HostReporterState,
  type PublicReporterState,
  type ReporterChange,
  type ReporterMessage,
  type ReporterSettings,
  type ReporterSource,
} from "@nyarsborsen/shared";
import type { MarketNews, PublicSnapshot } from "@nyarsborsen/shared/live";
import { transaction } from "../db/database.js";
import { LobbyError } from "../lobby/errors.js";
import {
  REPORTER_LLM_DEFAULT_TIMEOUT_MS,
  type ReporterRuntimeConfig,
} from "./config.js";
import {
  buildReporterPrompt,
  createOpenAiCompatibleClient,
  type ReporterModelClient,
} from "./llm.js";
import {
  buildReporterSummary,
  percentChange,
  type ReporterSummary,
  type ReporterSummaryEvent,
} from "./summary.js";
import { buildTemplateReport, type ReporterSelection } from "./template.js";
import { validateReporterModelOutput } from "./validation.js";

const defaultEventMaxAgeMs = 10 * 60_000;
const defaultMajorTradeThreshold = 5;
const defaultMaxParties = 200;
const seenEventIdLimit = 120;
const triggerReceiptLimit = 20;
const requestKeyPattern = /^[A-Za-z0-9_-]{1,100}$/;

interface TriggerReceipt {
  key: string;
  messageId: string;
}

interface PartyReporterState {
  settings: ReporterSettings;
  history: ReporterMessage[];
  closingReport: ReporterMessage | null;
  closingPending: boolean;
  initialized: boolean;
  lastReportAt: number | null;
  nextDueAt: number | null;
  seenEventIds: string[];
  lastLeaderCompanyId: string | null;
  lastTradeTotal: bigint;
  triggerReceipts: TriggerReceipt[];
  inFlight: boolean;
}

export interface ReporterTriggerResult {
  message: ReporterMessage;
  reporter: HostReporterState;
}

export interface ReporterDismissResult {
  dismissed: boolean;
  reporter: HostReporterState;
}

export interface ReporterService {
  publicState(partyId: string): PublicReporterState;
  hostState(partyId: string): HostReporterState;
  updateSettings(partyId: string, input: unknown): HostReporterState;
  onPartyClosed(partyId: string): void;
  trigger(partyId: string, input: unknown): Promise<ReporterTriggerResult>;
  dismiss(partyId: string, input: unknown): ReporterDismissResult;
  tick(): Promise<void>;
  stop(): void;
}

interface GeneratedReport {
  headline: string;
  report: string;
  sourceEventIds: string[];
  companyIds: string[];
  changes: ReporterChange[];
  source: ReporterSource;
}

function copySettings(settings: ReporterSettings): ReporterSettings {
  return { ...settings };
}

function parseTradeTotal(totalBought: string, totalSold: string): bigint {
  try {
    return BigInt(totalBought) + BigInt(totalSold);
  } catch {
    return 0n;
  }
}

function eventAgeMs(createdAt: string, now: number): number {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return Number.POSITIVE_INFINITY;
  return now - created;
}

function isNoteworthyEvent(event: MarketNews): boolean {
  if (event.kind === "status") return false;
  if (
    event.changes.some(
      ({ beforeQuote, quote }) =>
        Math.abs(percentChange(beforeQuote, quote)) >= 5,
    )
  ) {
    return true;
  }
  return [
    "game",
    "mission",
    "correction",
    "dividend",
    "optional",
    "shareholder_meeting",
  ].includes(event.kind);
}

export function isReporterAutomaticEligible(
  snapshot: PublicSnapshot,
  settings: ReporterSettings,
): boolean {
  return (
    settings.enabled &&
    !settings.quiet &&
    snapshot.party.state === "open" &&
    snapshot.marketStatus.tradingOpen &&
    !snapshot.marketStatus.activityHalt &&
    snapshot.marketStatus.activeActivity === null &&
    snapshot.activeActivity === null &&
    snapshot.finalResults === null
  );
}

function sourceIdsForSelection(
  summary: ReporterSummary,
  eventId: string | null,
  includeLeader: boolean,
  includeTrades: boolean,
): string[] {
  const wanted = [
    ...(eventId ? [eventId] : []),
    "market:quotes",
    ...(summary.marketIndex ? ["market:index"] : []),
    ...(includeLeader && summary.marketLeader ? ["market:leader"] : []),
    ...(includeTrades ? ["trades:aggregate"] : []),
  ];
  const allowed = new Set(summary.sourceIds);
  return [...new Set(wanted.filter((id) => allowed.has(id)))];
}

function selectionForManual(
  summary: ReporterSummary,
  now: number,
  eventMaxAgeMs: number,
): ReporterSelection {
  const event =
    summary.recentEvents.find(
      (item) =>
        item.kind !== "status" &&
        eventAgeMs(item.createdAt, now) <= eventMaxAgeMs,
    ) ?? null;
  return {
    trigger: "manual",
    event,
    sourceEventIds: sourceIdsForSelection(
      summary,
      event?.id ?? null,
      true,
      true,
    ),
  };
}

function selectionForScheduled(summary: ReporterSummary): ReporterSelection {
  return {
    trigger: "scheduled",
    event: null,
    sourceEventIds: sourceIdsForSelection(summary, null, true, true),
  };
}

function selectionForClosing(summary: ReporterSummary): ReporterSelection {
  const allowed = new Set(summary.sourceIds);
  const wanted = [
    "market:final",
    "market:quotes",
    "market:status",
    "market:index",
  ];
  return {
    trigger: "closing",
    event: null,
    sourceEventIds: [...new Set(wanted.filter((id) => allowed.has(id)))],
  };
}

function requiredSourceIdFor(
  summary: ReporterSummary,
  selection: ReporterSelection,
): string | undefined {
  if (selection.trigger === "closing") {
    return summary.sourceIds.includes("market:final")
      ? "market:final"
      : undefined;
  }
  return selection.event?.id;
}

function selectionForMarketActivity(
  summary: ReporterSummary,
  leaderChanged: boolean,
  majorTrading: boolean,
): ReporterSelection {
  return {
    trigger: "event",
    event: null,
    sourceEventIds: sourceIdsForSelection(
      summary,
      null,
      leaderChanged,
      majorTrading,
    ),
  };
}

export function createReporterService(options: {
  db: DatabaseSync;
  readSnapshot: (partyId: string) => PublicSnapshot;
  config?: ReporterRuntimeConfig;
}): ReporterService {
  const { db, readSnapshot, config = {} } = options;
  const nowMs = () => (config.now ? config.now().getTime() : Date.now());
  const random = () => {
    const value = config.random
      ? config.random()
      : randomInt(0, 1000000) / 1000000;
    if (!Number.isFinite(value)) return 0.5;
    return Math.min(Math.max(value, 0), 0.999999);
  };
  const configuredDisplayMs = config.displayMs;
  const cooldownMs = config.cooldownMs ?? REPORTER_COOLDOWN_MS;
  const historyLimit = config.historyLimit ?? REPORTER_HISTORY_LIMIT;
  const eventMaxAgeMs = config.eventMaxAgeMs ?? defaultEventMaxAgeMs;
  const majorTradeThreshold = BigInt(
    Math.max(
      1,
      Math.trunc(config.majorTradeThreshold ?? defaultMajorTradeThreshold),
    ),
  );
  const maxParties = config.maxParties ?? defaultMaxParties;
  const tickIntervalMs = config.tickIntervalMs ?? 1000;
  const timeoutMs =
    config.llm?.timeoutMs ??
    config.completeTimeoutMs ??
    REPORTER_LLM_DEFAULT_TIMEOUT_MS;
  const modelClient: ReporterModelClient | undefined =
    config.complete ??
    (config.llm ? createOpenAiCompatibleClient(config.llm) : undefined);

  const states = new Map<string, PartyReporterState>();
  const abortController = new AbortController();
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let tickPromise: Promise<void> | undefined;
  const selectPartyState = db.prepare("SELECT state FROM parties WHERE id = ?");
  const bumpRevision = db.prepare(
    "UPDATE parties SET revision = revision + 1 WHERE id = ?",
  );
  const readRevision = db.prepare("SELECT revision FROM parties WHERE id = ?");

  function getState(partyId: string): PartyReporterState {
    let state = states.get(partyId);
    if (state) return state;
    if (states.size >= maxParties) {
      for (const key of states.keys()) {
        if (key !== partyId) {
          states.delete(key);
          break;
        }
      }
    }
    state = {
      settings: copySettings(DEFAULT_REPORTER_SETTINGS),
      history: [],
      closingReport: null,
      closingPending: false,
      initialized: false,
      lastReportAt: null,
      nextDueAt: null,
      seenEventIds: [],
      lastLeaderCompanyId: null,
      lastTradeTotal: 0n,
      triggerReceipts: [],
      inFlight: false,
    };
    states.set(partyId, state);
    return state;
  }

  function displayMsFor(settings: ReporterSettings): number {
    return configuredDisplayMs ?? settings.displaySeconds * 1000;
  }

  function randomIntervalMs(settings: ReporterSettings): number {
    const span = settings.maxIntervalSeconds - settings.minIntervalSeconds;
    const seconds =
      settings.minIntervalSeconds + Math.floor(random() * (span + 1));
    return seconds * 1000;
  }

  function pushNextDue(
    state: PartyReporterState,
    now: number,
    settings: ReporterSettings,
  ): void {
    const candidate = now + randomIntervalMs(settings);
    state.nextDueAt =
      state.nextDueAt === null
        ? candidate
        : Math.max(state.nextDueAt, candidate);
  }

  function activeMessage(
    state: PartyReporterState,
    now: number,
  ): ReporterMessage | null {
    const latest = state.history[0];
    if (!latest || latest.dismissed) return null;
    const expiresAt = Date.parse(latest.expiresAt);
    return Number.isFinite(expiresAt) && expiresAt > now ? latest : null;
  }

  function rememberEventIds(state: PartyReporterState, ids: string[]): void {
    const next = [...new Set([...ids, ...state.seenEventIds])];
    state.seenEventIds = next.slice(0, seenEventIdLimit);
  }

  function updateBaselines(
    state: PartyReporterState,
    snapshot: PublicSnapshot,
    summary: ReporterSummary,
  ): void {
    rememberEventIds(
      state,
      snapshot.news.map(({ id }) => id),
    );
    state.lastLeaderCompanyId = summary.marketLeader?.companyId ?? null;
    state.lastTradeTotal = parseTradeTotal(
      summary.aggregateTrading.totalBought,
      summary.aggregateTrading.totalSold,
    );
  }

  function initializeState(
    state: PartyReporterState,
    snapshot: PublicSnapshot,
    summary: ReporterSummary,
    now: number,
  ): void {
    state.initialized = true;
    updateBaselines(state, snapshot, summary);
    state.nextDueAt = now + randomIntervalMs(state.settings);
  }

  async function generateReport(
    summary: ReporterSummary,
    selection: ReporterSelection,
  ): Promise<GeneratedReport> {
    const fallback = buildTemplateReport(summary, selection);
    if (!modelClient) {
      return { ...fallback, source: "template" };
    }
    try {
      const prompt = buildReporterPrompt(summary, selection);
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const signal = AbortSignal.any([abortController.signal, timeoutSignal]);
      let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timeoutTimer = setTimeout(
          () => reject(new Error("Reporter model timeout")),
          timeoutMs,
        );
        timeoutTimer.unref();
      });
      let raw: string;
      try {
        raw = await Promise.race([modelClient(prompt, signal), timeout]);
      } finally {
        if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
      }
      if (stopped) {
        return { ...fallback, source: "template" };
      }
      const validation = validateReporterModelOutput(
        raw,
        summary,
        requiredSourceIdFor(summary, selection),
      );
      if (!validation.ok) {
        return { ...fallback, source: "template" };
      }
      return {
        headline: validation.headline,
        report: validation.report,
        sourceEventIds: validation.sourceEventIds,
        companyIds: fallback.companyIds,
        changes: fallback.changes,
        source: "llm",
      };
    } catch {
      return { ...fallback, source: "template" };
    }
  }

  function commitMessage(options: {
    partyId: string;
    state: PartyReporterState;
    snapshot: PublicSnapshot;
    summary: ReporterSummary;
    selection: ReporterSelection;
    generated: GeneratedReport;
    now: number;
  }): ReporterMessage {
    const { partyId, state, snapshot, summary, selection, generated, now } =
      options;
    const revision = transaction(db, () => {
      const row = readRevision.get(partyId) as { revision: number } | undefined;
      if (!row) {
        throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");
      }
      const next = Number(row.revision) + 1;
      bumpRevision.run(partyId);
      return next;
    });
    const message: ReporterMessage = {
      id: randomUUID(),
      revision,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + displayMsFor(state.settings)).toISOString(),
      headline: generated.headline,
      report: generated.report,
      trigger: selection.trigger,
      source: generated.source,
      companyIds: generated.companyIds,
      sourceEventIds: generated.sourceEventIds,
      changes: generated.changes,
      dismissed: false,
    };
    state.history.unshift(message);
    state.history = state.history.slice(0, historyLimit);
    state.lastReportAt = now;
    state.nextDueAt = now + randomIntervalMs(state.settings);
    updateBaselines(state, snapshot, summary);
    return message;
  }

  function commitClosingMessage(options: {
    partyId: string;
    state: PartyReporterState;
    snapshot: PublicSnapshot;
    summary: ReporterSummary;
    generated: GeneratedReport;
    now: number;
  }): ReporterMessage {
    const { partyId, state, snapshot, summary, generated, now } = options;
    const revision = transaction(db, () => {
      const row = readRevision.get(partyId) as { revision: number } | undefined;
      if (!row) {
        throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");
      }
      const next = Number(row.revision) + 1;
      bumpRevision.run(partyId);
      return next;
    });
    const message: ReporterMessage = {
      id: randomUUID(),
      revision,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + displayMsFor(state.settings)).toISOString(),
      headline: generated.headline,
      report: generated.report,
      trigger: "closing",
      source: generated.source,
      companyIds: generated.companyIds,
      sourceEventIds: generated.sourceEventIds,
      changes: generated.changes,
      dismissed: false,
    };
    state.closingReport = message;
    state.closingPending = false;
    updateBaselines(state, snapshot, summary);
    return message;
  }

  function isClosingState(snapshot: PublicSnapshot): boolean {
    return (
      snapshot.party.state === "closed" || snapshot.party.state === "archived"
    );
  }

  async function generateClosingReport(
    partyId: string,
    state: PartyReporterState,
  ): Promise<void> {
    if (stopped || !state.settings.enabled) return;
    const snapshot = readSnapshot(partyId);
    if (!isClosingState(snapshot)) return;
    const summary = buildReporterSummary(snapshot);
    const selection = selectionForClosing(summary);
    const generated = await generateReport(summary, selection);
    if (stopped || !state.settings.enabled) return;
    const current = readSnapshot(partyId);
    if (!isClosingState(current)) return;
    const freshSummary = buildReporterSummary(current);
    const freshSelection = selectionForClosing(freshSummary);
    const finalGenerated = finalizeGeneratedReport(
      generated,
      freshSummary,
      freshSelection,
    );
    commitClosingMessage({
      partyId,
      state,
      snapshot: current,
      summary: freshSummary,
      generated: finalGenerated,
      now: nowMs(),
    });
  }

  function onPartyClosed(partyId: string): void {
    const state = getState(partyId);
    if (
      !state.settings.enabled ||
      state.closingReport ||
      state.closingPending
    ) {
      return;
    }
    const row = selectPartyState.get(partyId) as { state: string } | undefined;
    if (!row || (row.state !== "closed" && row.state !== "archived")) return;
    state.closingPending = true;
    void generateClosingReport(partyId, state)
      .catch(() => undefined)
      .finally(() => {
        state.closingPending = false;
      });
  }

  function requireTriggerKey(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !requestKeyPattern.test(value)) {
      throw new LobbyError(
        400,
        "invalid_request_key",
        "Bekräftelsekoden är ogiltig.",
      );
    }
    return value;
  }

  function parseTriggerInput(input: unknown): string | undefined {
    if (input === undefined || input === null) return undefined;
    if (typeof input !== "object" || Array.isArray(input)) {
      throw new LobbyError(
        400,
        "invalid_reporter_request",
        "Begäran är ogiltig.",
      );
    }
    const values = input as Record<string, unknown>;
    for (const key of Object.keys(values)) {
      if (key !== "idempotencyKey") {
        throw new LobbyError(
          400,
          "invalid_reporter_request",
          "Begäran är ogiltig.",
        );
      }
    }
    return requireTriggerKey(values.idempotencyKey);
  }

  function parseDismissInput(input: unknown): string | undefined {
    if (input === undefined || input === null) return undefined;
    if (typeof input !== "object" || Array.isArray(input)) {
      throw new LobbyError(
        400,
        "invalid_reporter_request",
        "Begäran är ogiltig.",
      );
    }
    const values = input as Record<string, unknown>;
    for (const key of Object.keys(values)) {
      if (key !== "messageId") {
        throw new LobbyError(
          400,
          "invalid_reporter_request",
          "Begäran är ogiltig.",
        );
      }
    }
    if (
      values.messageId !== undefined &&
      (typeof values.messageId !== "string" ||
        values.messageId.length < 1 ||
        values.messageId.length > 100 ||
        /[\p{Cc}\p{Bidi_Control}]/u.test(values.messageId))
    ) {
      throw new LobbyError(
        400,
        "invalid_reporter_request",
        "Rapportens id är ogiltigt.",
      );
    }
    return values.messageId as string | undefined;
  }

  function isFreshNoteworthyEvent(event: MarketNews, now: number): boolean {
    return (
      isNoteworthyEvent(event) &&
      eventAgeMs(event.createdAt, now) <= eventMaxAgeMs
    );
  }

  function resolveEventCandidate(
    summary: ReporterSummary,
    freshNoteworthy: readonly MarketNews[],
    state: PartyReporterState,
  ): ReporterSummaryEvent | null {
    const first = freshNoteworthy[0];
    if (!first) return null;
    const event =
      summary.recentEvents.find(({ id }) => id === first.id) ?? null;
    if (!event) {
      // The bounded summary omits older events; wait for a newer public event.
      rememberEventIds(
        state,
        freshNoteworthy.map(({ id }) => id),
      );
    }
    return event;
  }

  function buildAutomaticSelection(
    snapshot: PublicSnapshot,
    summary: ReporterSummary,
    state: PartyReporterState,
    now: number,
  ): ReporterSelection | null {
    const unseenEvents = snapshot.news.filter(
      ({ id }) => !state.seenEventIds.includes(id),
    );
    const staleOrIrrelevant = unseenEvents.filter(
      (event) => !isFreshNoteworthyEvent(event, now),
    );
    if (staleOrIrrelevant.length > 0) {
      rememberEventIds(
        state,
        staleOrIrrelevant.map(({ id }) => id),
      );
    }
    const freshNoteworthy = unseenEvents.filter((event) =>
      isFreshNoteworthyEvent(event, now),
    );
    const event = resolveEventCandidate(summary, freshNoteworthy, state);
    if (event) {
      return {
        trigger: "event",
        event,
        sourceEventIds: sourceIdsForSelection(summary, event.id, false, false),
      };
    }
    const leader = summary.marketLeader?.companyId ?? null;
    const leaderChanged =
      leader !== null && leader !== state.lastLeaderCompanyId;
    const currentTradeTotal = parseTradeTotal(
      summary.aggregateTrading.totalBought,
      summary.aggregateTrading.totalSold,
    );
    const majorTrading =
      currentTradeTotal - state.lastTradeTotal >= majorTradeThreshold;
    if (leaderChanged || majorTrading) {
      return selectionForMarketActivity(summary, leaderChanged, majorTrading);
    }
    if (state.nextDueAt !== null && now >= state.nextDueAt) {
      return selectionForScheduled(summary);
    }
    return null;
  }

  function freshSelectionFor(
    original: ReporterSelection,
    summary: ReporterSummary,
    now: number,
  ): ReporterSelection | null {
    if (original.trigger === "closing") {
      return selectionForClosing(summary);
    }
    if (original.event) {
      const event =
        summary.recentEvents.find(({ id }) => id === original.event?.id) ??
        null;
      if (event) {
        const includeSynthetic = original.trigger === "manual";
        return {
          trigger: original.trigger,
          event,
          sourceEventIds: sourceIdsForSelection(
            summary,
            event.id,
            includeSynthetic,
            includeSynthetic,
          ),
        };
      }
      if (original.trigger !== "manual") return null;
      return selectionForManual(summary, now, eventMaxAgeMs);
    }
    if (original.trigger === "scheduled") return selectionForScheduled(summary);
    if (original.trigger === "manual") {
      return selectionForManual(summary, now, eventMaxAgeMs);
    }
    return selectionForMarketActivity(summary, true, true);
  }

  function finalizeGeneratedReport(
    generated: GeneratedReport,
    summary: ReporterSummary,
    selection: ReporterSelection,
  ): GeneratedReport {
    const template = buildTemplateReport(summary, selection);
    if (generated.source !== "llm") return { ...template, source: "template" };
    const validation = validateReporterModelOutput(
      JSON.stringify({
        headline: generated.headline,
        report: generated.report,
        sourceEventIds: generated.sourceEventIds,
      }),
      summary,
      requiredSourceIdFor(summary, selection),
    );
    if (!validation.ok) return { ...template, source: "template" };
    return {
      ...template,
      headline: validation.headline,
      report: validation.report,
      sourceEventIds: validation.sourceEventIds,
      source: "llm",
    };
  }

  function commitFreshReport(options: {
    partyId: string;
    state: PartyReporterState;
    originalSelection: ReporterSelection;
    generated: GeneratedReport;
    now: number;
    automatic: boolean;
  }): ReporterMessage | null {
    const { partyId, state, originalSelection, generated, now, automatic } =
      options;
    const current = readSnapshot(partyId);
    if (automatic) {
      if (!isReporterAutomaticEligible(current, state.settings)) {
        pushNextDue(state, now, state.settings);
        return null;
      }
    } else if (!state.settings.enabled) {
      return null;
    }
    const freshSummary = buildReporterSummary(current);
    const freshSelection = freshSelectionFor(
      originalSelection,
      freshSummary,
      now,
    );
    if (!freshSelection) return null;
    const finalGenerated = finalizeGeneratedReport(
      generated,
      freshSummary,
      freshSelection,
    );
    return commitMessage({
      partyId,
      state,
      snapshot: current,
      summary: freshSummary,
      selection: freshSelection,
      generated: finalGenerated,
      now,
    });
  }

  async function processParty(
    partyId: string,
    state: PartyReporterState,
    now: number,
  ): Promise<void> {
    if (stopped || state.inFlight || !state.settings.enabled) return;
    const snapshot = readSnapshot(partyId);
    if (!state.initialized) {
      const summary = buildReporterSummary(snapshot);
      initializeState(state, snapshot, summary, now);
      return;
    }
    if (!isReporterAutomaticEligible(snapshot, state.settings)) {
      pushNextDue(state, now, state.settings);
      return;
    }
    if (
      state.lastReportAt !== null &&
      now - state.lastReportAt < state.settings.minIntervalSeconds * 1000
    ) {
      return;
    }
    const summary = buildReporterSummary(snapshot);
    const selection = buildAutomaticSelection(snapshot, summary, state, now);
    if (!selection) return;
    if (state.lastReportAt !== null && now - state.lastReportAt < cooldownMs) {
      return;
    }
    state.inFlight = true;
    try {
      const generated = await generateReport(summary, selection);
      if (stopped) return;
      commitFreshReport({
        partyId,
        state,
        originalSelection: selection,
        generated,
        now: nowMs(),
        automatic: true,
      });
    } catch {
      // Reporter failures must never affect game or trading state.
    } finally {
      state.inFlight = false;
    }
  }

  async function processTickParty(
    partyId: string,
    state: PartyReporterState,
    now: number,
  ): Promise<void> {
    if (!state.settings.enabled) return;
    const row = selectPartyState.get(partyId) as { state: string } | undefined;
    if (!row) return;
    if (row.state === "closed" || row.state === "archived") {
      state.nextDueAt = null;
      onPartyClosed(partyId);
      return;
    }
    if (row.state !== "open") {
      if (state.initialized) pushNextDue(state, now, state.settings);
      return;
    }
    await processParty(partyId, state, now);
  }

  async function tick(): Promise<void> {
    if (stopped) return;
    const now = nowMs();
    for (const [partyId, state] of states.entries()) {
      if (stopped) return;
      try {
        await processTickParty(partyId, state, now);
      } catch {
        // Keep the reporter isolated from snapshot or model failures.
      }
    }
  }

  function publicState(partyId: string): PublicReporterState {
    const state = getState(partyId);
    const now = nowMs();
    return {
      active: activeMessage(state, now),
      messages: state.history.slice(0, REPORTER_PUBLIC_HISTORY_LIMIT),
      closingReport: state.settings.enabled ? state.closingReport : null,
      closingPending: state.settings.enabled && state.closingPending,
    };
  }

  function hostState(partyId: string): HostReporterState {
    const state = getState(partyId);
    const now = nowMs();
    return {
      settings: copySettings(state.settings),
      activeMessage: activeMessage(state, now),
      messages: state.history.slice(0, historyLimit),
      closingReport: state.settings.enabled ? state.closingReport : null,
      closingPending: state.settings.enabled && state.closingPending,
      llmConfigured: modelClient !== undefined,
      nextScheduledAt:
        state.settings.enabled && state.nextDueAt !== null
          ? new Date(state.nextDueAt).toISOString()
          : null,
    };
  }

  function updateSettings(partyId: string, input: unknown): HostReporterState {
    let settings: ReporterSettings;
    try {
      settings = validateReporterSettings(input);
    } catch {
      throw new LobbyError(
        400,
        "invalid_reporter_settings",
        "Kontrollera reporterinställningarna.",
      );
    }
    const state = getState(partyId);
    const previous = state.settings;
    state.settings = settings;
    const now = nowMs();
    if (!settings.enabled) {
      state.nextDueAt = null;
    } else if (
      !previous.enabled ||
      previous.minIntervalSeconds !== settings.minIntervalSeconds ||
      previous.maxIntervalSeconds !== settings.maxIntervalSeconds ||
      (previous.quiet && !settings.quiet)
    ) {
      if (state.initialized) {
        state.nextDueAt = now + randomIntervalMs(settings);
      } else {
        state.nextDueAt = null;
      }
    }
    const row = selectPartyState.get(partyId) as { state: string } | undefined;
    if (
      settings.enabled &&
      row &&
      (row.state === "closed" || row.state === "archived")
    ) {
      onPartyClosed(partyId);
    }
    return hostState(partyId);
  }

  async function trigger(
    partyId: string,
    input: unknown,
  ): Promise<ReporterTriggerResult> {
    const key = parseTriggerInput(input);
    const state = getState(partyId);
    if (!state.settings.enabled) {
      throw new LobbyError(
        409,
        "reporter_disabled",
        "Börsreportern är avstängd.",
      );
    }
    if (key) {
      const receipt = state.triggerReceipts.find((item) => item.key === key);
      if (receipt) {
        const message = state.history.find(
          (item) => item.id === receipt.messageId,
        );
        if (message) {
          return { message, reporter: hostState(partyId) };
        }
        state.triggerReceipts = state.triggerReceipts.filter(
          (item) => item.key !== key,
        );
      }
    }
    if (state.inFlight) {
      throw new LobbyError(
        409,
        "reporter_busy",
        "Börsreportern håller på med en rapport. Försök igen om en stund.",
      );
    }
    const now = nowMs();
    if (state.lastReportAt !== null && now - state.lastReportAt < cooldownMs) {
      throw new LobbyError(
        409,
        "reporter_cooldown",
        "Börsreportern vilar en kort stund. Försök igen om en liten stund.",
      );
    }
    const snapshot = readSnapshot(partyId);
    const summary = buildReporterSummary(snapshot);
    const selection = selectionForManual(summary, now, eventMaxAgeMs);
    state.inFlight = true;
    try {
      const generated = await generateReport(summary, selection);
      if (stopped) {
        throw new LobbyError(
          503,
          "reporter_unavailable",
          "Börsreportern är inte tillgänglig just nu.",
        );
      }
      if (!state.settings.enabled) {
        throw new LobbyError(
          409,
          "reporter_disabled",
          "Börsreportern är avstängd.",
        );
      }
      const message = commitFreshReport({
        partyId,
        state,
        originalSelection: selection,
        generated,
        now: nowMs(),
        automatic: false,
      });
      if (!message) {
        throw new LobbyError(
          409,
          "reporter_suppressed",
          "Rapporten hoppades över eftersom läget ändrades.",
        );
      }
      if (key) {
        state.triggerReceipts.unshift({ key, messageId: message.id });
        state.triggerReceipts = state.triggerReceipts.slice(
          0,
          triggerReceiptLimit,
        );
      }
      return { message, reporter: hostState(partyId) };
    } finally {
      state.inFlight = false;
    }
  }

  function dismiss(partyId: string, input: unknown): ReporterDismissResult {
    const messageId = parseDismissInput(input);
    const state = getState(partyId);
    let target: ReporterMessage | undefined;
    if (messageId) {
      target = state.history.find((message) => message.id === messageId);
      if (!target) {
        throw new LobbyError(
          404,
          "reporter_message_missing",
          "Rapporten finns inte.",
        );
      }
    } else {
      target = activeMessage(state, nowMs()) ?? undefined;
    }
    if (!target || target.dismissed) {
      return { dismissed: false, reporter: hostState(partyId) };
    }
    target.dismissed = true;
    transaction(db, () => {
      const row = readRevision.get(partyId) as { revision: number } | undefined;
      if (!row) {
        throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");
      }
      bumpRevision.run(partyId);
    });
    return { dismissed: true, reporter: hostState(partyId) };
  }

  function stop(): void {
    stopped = true;
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    abortController.abort();
  }

  if (config.autoStart !== false && tickIntervalMs > 0) {
    timer = setInterval(() => {
      if (stopped || tickPromise) return;
      tickPromise = tick().finally(() => {
        tickPromise = undefined;
      });
    }, tickIntervalMs);
    timer.unref();
  }

  return {
    publicState,
    hostState,
    updateSettings,
    onPartyClosed,
    trigger,
    dismiss,
    tick,
    stop,
  };
}
