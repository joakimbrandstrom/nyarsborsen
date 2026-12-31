import type {
  ActivityResultSummary,
  GamePlacement,
  PublicSnapshot,
} from "@nyarsborsen/shared/live";
import { describe, expect, it } from "vitest";
import {
  activeTvActivity,
  buildActivityResultPresentation,
  committedActivityResult,
  DEFAULT_RESULT_REVEAL_MS,
  MAX_RESULT_REVEAL_MS,
  MIN_RESULT_REVEAL_MS,
  placementOutcomeLabel,
  resolveResultRevealWindow,
  resultRevealDurationMs,
  resultRevealKey,
  resultRevealStorageKey,
  shouldShowReporterOverlay,
  tvContentMode,
} from "../src/tv-activity.js";

const companies = Array.from({ length: 10 }, (_, index) => ({
  id: `company-${index + 1}`,
  name: `Bolag ${index + 1} AB`,
  ceoName: `Vd ${index + 1}`,
  initialQuote: 10_000,
  quote: 10_000,
  quoteRevision: 0,
}));

function placement(
  companyId: string,
  outcome: GamePlacement["outcome"],
  overrides: Partial<GamePlacement> = {},
): GamePlacement {
  return {
    companyId,
    outcome,
    impactBps: 1_000,
    lastPlace: false,
    lastPlaceChoice: null,
    ...overrides,
  };
}

function result(
  placements: GamePlacement[],
  changes = placements.map((item, index) => ({
    companyId: item.companyId,
    beforeQuote: 10_000,
    quote: 10_000 + (index + 1) * 100,
  })),
): ActivityResultSummary {
  return {
    activityId: "activity-1",
    name: "Tiokampen",
    settledAt: "2026-12-31T23:00:00.000Z",
    eventId: "event-1",
    revision: 5,
    createdAt: "2026-12-31T23:00:00.000Z",
    reason: "Resultat för Tiokampen",
    winnerCompanyIds: placements
      .filter(({ outcome }) => outcome === "first")
      .map(({ companyId }) => companyId),
    placements,
    changes,
  };
}

function snapshot(overrides: Partial<PublicSnapshot> = {}): PublicSnapshot {
  const base = {
    party: {
      id: "party-1",
      name: "Börsen",
      state: "open",
      marketStatus: {
        state: "open",
        tradingOpen: true,
        manualHalt: false,
        activityHalt: false,
        canReopen: false,
        activeActivity: null,
      },
      companies,
    },
    activeActivity: null,
    activeActivityResult: null,
    finalResults: null,
  } as unknown as PublicSnapshot;
  return { ...base, ...overrides };
}

describe("TV activity modes and result reveal", () => {
  it("parses a bounded, configurable reveal duration", () => {
    expect(resultRevealDurationMs("")).toBe(DEFAULT_RESULT_REVEAL_MS);
    expect(resultRevealDurationMs("?revealMs=2500")).toBe(2_500);
    expect(resultRevealDurationMs("?revealMs=0")).toBe(MIN_RESULT_REVEAL_MS);
    expect(resultRevealDurationMs("?revealMs=999999")).toBe(
      MAX_RESULT_REVEAL_MS,
    );
    expect(resultRevealDurationMs("?revealMs=abc")).toBe(
      DEFAULT_RESULT_REVEAL_MS,
    );
  });

  it("derives modes from authoritative party and activity state", () => {
    expect(
      tvContentMode(
        snapshot({
          party: {
            ...snapshot().party,
            state: "lobby",
            marketStatus: {
              ...snapshot().party.marketStatus,
              state: "lobby",
              tradingOpen: false,
            },
          },
        }),
      ),
    ).toBe("lobby");

    expect(tvContentMode(snapshot())).toBe("trading");

    const manuallyHalted = snapshot({
      party: {
        ...snapshot().party,
        state: "halted",
        marketStatus: {
          ...snapshot().party.marketStatus,
          state: "halted",
          tradingOpen: false,
          manualHalt: true,
        },
      },
    });
    expect(tvContentMode(manuallyHalted)).toBe("trading");

    const activeActivity = {
      id: "activity-1",
      name: "Stafetten",
      startedAt: "2026-12-31T22:00:00.000Z",
      resultState: "announced" as const,
    };
    const active = snapshot({
      party: {
        ...snapshot().party,
        state: "halted",
        marketStatus: {
          ...snapshot().party.marketStatus,
          state: "halted",
          tradingOpen: false,
          activityHalt: true,
          activeActivity,
        },
      },
      activeActivity,
    });
    expect(activeTvActivity(active)?.id).toBe("activity-1");
    expect(tvContentMode(active)).toBe("activity");

    const settled = {
      ...active,
      activeActivity: { ...activeActivity, resultState: "settled" as const },
    } as PublicSnapshot;
    settled.party = {
      ...settled.party,
      marketStatus: {
        ...settled.party.marketStatus,
        activeActivity: settled.activeActivity,
      },
    };
    expect(tvContentMode(settled)).toBe("activity");

    const finalResults = {
      closedAt: "2026-12-31T23:59:00.000Z",
      revision: 10,
      companies,
      standings: [],
      awards: { investor: [], investorNames: [], growth: [], missions: [] },
      mostApprovedMissions: 0,
    };
    expect(
      tvContentMode(
        snapshot({
          party: {
            ...snapshot().party,
            state: "closed",
            marketStatus: {
              ...snapshot().party.marketStatus,
              state: "closed",
              tradingOpen: false,
            },
          },
          finalResults,
        }),
      ),
    ).toBe("final");
  });

  it("reveals only the committed result for the matching active activity", () => {
    const committed = result([placement("company-1", "first")]);
    const active = {
      id: "activity-1",
      name: "Tiokampen",
      startedAt: "2026-12-31T22:00:00.000Z",
      resultState: "settled" as const,
    };
    expect(
      committedActivityResult({
        activeActivity: active,
        activeActivityResult: committed,
      }),
    ).toBe(committed);
    expect(
      committedActivityResult({
        activeActivity: { ...active, resultState: "announced" },
        activeActivityResult: committed,
      }),
    ).toBeNull();
    expect(
      committedActivityResult({
        activeActivity: active,
        activeActivityResult: null,
      }),
    ).toBeNull();
    expect(
      committedActivityResult({
        activeActivity: active,
        activeActivityResult: { ...committed, activityId: "activity-2" },
      }),
    ).toBeNull();
  });

  it("builds readable ranks, shared winners and actual price impacts", () => {
    const presentation = buildActivityResultPresentation(
      result([
        placement("company-6", "sixth", { impactBps: 300 }),
        placement("company-2", "first", { impactBps: 2_000 }),
        placement("company-1", "first", { impactBps: 2_000 }),
        placement("company-4", "third", { impactBps: 800 }),
        placement("company-3", "second", { impactBps: 1_000 }),
        placement("company-5", "fourth", {
          impactBps: null,
          lastPlace: true,
          lastPlaceChoice: "penalty",
        }),
        placement("company-7", "custom", { impactBps: 500 }),
        placement("company-8", "tenth", { impactBps: 0 }),
      ]),
      companies,
    );

    expect(presentation.winners.map(({ companyId }) => companyId)).toEqual([
      "company-2",
      "company-1",
    ]);
    expect(presentation.topThree.map(({ companyId }) => companyId)).toEqual([
      "company-2",
      "company-1",
      "company-3",
      "company-4",
    ]);
    expect(presentation.remaining.map(({ companyId }) => companyId)).toEqual([
      "company-5",
      "company-6",
      "company-8",
      "company-7",
    ]);
    expect(presentation.all[0]).toMatchObject({
      companyName: "Bolag 2 AB",
      ceoName: "Vd 2",
      outcomeLabel: "Förstaplats",
      rank: 1,
      isWinner: true,
      recordedEffectLabel: "+20,00 %",
      beforeQuote: 10_000,
      afterQuote: 10_200,
      direction: "up",
    });
    expect(presentation.all[0]?.moveLabel).toContain("2,00");
    const fourth = presentation.remaining.find(
      ({ companyId }) => companyId === "company-5",
    );
    expect(fourth).toMatchObject({
      outcomeLabel: "Fjärdeplats (sistaplatsavdrag)",
      rank: 4,
      recordedEffectLabel: null,
    });
  });

  it("handles a result without a recorded first place or matching price point", () => {
    const presentation = buildActivityResultPresentation(
      result(
        [
          placement("company-3", "second", { impactBps: 1_000 }),
          placement("company-9", "custom", { impactBps: 500 }),
        ],
        [
          {
            companyId: "company-3",
            beforeQuote: 10_000,
            quote: 10_500,
          },
        ],
      ),
      companies,
    );
    expect(presentation.winners).toEqual([]);
    expect(presentation.topThree.map(({ companyId }) => companyId)).toEqual([
      "company-3",
    ]);
    expect(presentation.remaining).toHaveLength(1);
    expect(presentation.remaining[0]).toMatchObject({
      companyId: "company-9",
      beforeQuote: null,
      afterQuote: null,
      moveLabel: null,
      direction: null,
    });
  });

  it("formats penalty placements without inferring last place from tenth", () => {
    expect(
      placementOutcomeLabel(
        placement("company-1", "tenth", {
          lastPlace: true,
          lastPlaceChoice: "penalty",
        }),
      ),
    ).toBe("Tiondeplats (sistaplatsavdrag)");
    expect(placementOutcomeLabel(placement("company-1", "tenth"))).toBe(
      "Tiondeplats",
    );
  });

  it("never extends a reveal on duplicate snapshots and does not replay after expiry", () => {
    const key = resultRevealKey({
      activityId: "activity-1",
      eventId: "event-1",
    });
    expect(resultRevealStorageKey("party-1")).toBe(
      "nyarsborsen.tv.resultReveal.party-1",
    );

    const first = resolveResultRevealWindow({
      record: null,
      resultKey: key,
      now: 1_000,
      durationMs: 4_000,
    });
    expect(first).toMatchObject({
      visible: true,
      created: true,
      record: { key, expiresAt: 5_000 },
    });

    const duplicate = resolveResultRevealWindow({
      record: first.record,
      resultKey: key,
      now: 3_000,
      durationMs: 4_000,
    });
    expect(duplicate).toMatchObject({
      visible: true,
      created: false,
      record: { key, expiresAt: 5_000 },
    });

    const resumed = resolveResultRevealWindow({
      record: duplicate.record,
      resultKey: key,
      now: 4_500,
      durationMs: 4_000,
    });
    expect(resumed).toMatchObject({
      visible: true,
      created: false,
      record: { key, expiresAt: 5_000 },
    });

    const stale = resolveResultRevealWindow({
      record: resumed.record,
      resultKey: key,
      now: 5_000,
      durationMs: 4_000,
    });
    expect(stale.visible).toBe(false);

    const otherResult = resolveResultRevealWindow({
      record: resumed.record,
      resultKey: "activity-1:event-2",
      now: 5_001,
      durationMs: 4_000,
    });
    expect(otherResult).toMatchObject({
      visible: true,
      created: true,
      record: { key: "activity-1:event-2", expiresAt: 9_001 },
    });
  });

  it("suppresses a fresh-tab reveal when the committed result is older than its window", () => {
    const resultKey = "activity-1:event-1";
    const now = Date.parse("2026-12-31T23:00:30.000Z");
    const oldResult = resolveResultRevealWindow({
      record: null,
      resultKey,
      resultTimestamp: "2026-12-31T23:00:00.000Z",
      now,
      durationMs: 12_000,
      clockSkewMs: 5_000,
    });
    expect(oldResult).toMatchObject({
      visible: false,
      created: true,
      record: { key: resultKey },
    });
    expect(oldResult.record.expiresAt).toBeLessThanOrEqual(now);

    const storedExpired = resolveResultRevealWindow({
      record: oldResult.record,
      resultKey,
      resultTimestamp: "2026-12-31T23:00:00.000Z",
      now: now + 1_000,
      durationMs: 12_000,
    });
    expect(storedExpired).toMatchObject({
      visible: false,
      created: false,
    });

    const withinClockSkew = resolveResultRevealWindow({
      record: null,
      resultKey,
      resultTimestamp: "2026-12-31T23:00:13.000Z",
      now,
      durationMs: 12_000,
      clockSkewMs: 5_000,
    });
    expect(withinClockSkew.visible).toBe(true);
    expect(withinClockSkew.created).toBe(true);

    const beyondClockSkew = resolveResultRevealWindow({
      record: null,
      resultKey,
      resultTimestamp: "2026-12-31T23:00:12.000Z",
      now,
      durationMs: 12_000,
      clockSkewMs: 5_000,
    });
    expect(beyondClockSkew.visible).toBe(false);

    const recentResult = resolveResultRevealWindow({
      record: null,
      resultKey,
      resultTimestamp: "2026-12-31T23:00:25.000Z",
      now,
      durationMs: 12_000,
    });
    expect(recentResult.visible).toBe(true);
  });

  it("shows the reporter overlay only during normal trading", () => {
    for (const mode of ["lobby", "final", "activity", undefined] as const) {
      expect(
        shouldShowReporterOverlay({
          mode,
          resultRevealVisible: false,
        }),
      ).toBe(false);
    }
    expect(
      shouldShowReporterOverlay({
        mode: "activity",
        resultRevealVisible: false,
      }),
    ).toBe(false);
    expect(
      shouldShowReporterOverlay({
        mode: "trading",
        resultRevealVisible: true,
      }),
    ).toBe(false);
    expect(
      shouldShowReporterOverlay({
        mode: "trading",
        resultRevealVisible: false,
      }),
    ).toBe(true);
  });
});
