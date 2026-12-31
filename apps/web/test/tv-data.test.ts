import type { MarketNews } from "@nyarsborsen/shared/live";
import { describe, expect, it } from "vitest";
import {
  buildTickerEntries,
  companyAwardWinners,
  companyCeoName,
  formatIndexValue,
  formatNewsTime,
  formatReturnBps,
  indexChangeLabel,
  indexTrendGeometry,
  investorAwardNames,
  marketIndexDirection,
  marketMovers,
  moveDirection,
  priceMove,
  rankMovementDisplay,
  rankingReturnAriaLabel,
  returnDirection,
  historyGeometry,
  historyScale,
  MIN_HISTORY_RATIO,
  normalizeHistorySeries,
  rankStandings,
  standingInvestorName,
  tickerDurationSeconds,
  tickerGroupRepeatCount,
  tickerGroupTextLength,
  tickerUsesStaticStrip,
  tvLiveAnnouncement,
  tvMoney,
} from "../src/tv-data.js";

describe("TV market formatting", () => {
  it("uses Swedish currency and explicit signs for price changes", () => {
    expect(tvMoney(123456)).toBe("1\u00a0234,56");
    expect(tvMoney("922337203685477580799")).toBe(
      "9\u00a0223\u00a0372\u00a0036\u00a0854\u00a0775\u00a0807,99",
    );
    expect(priceMove(10000, 12000).label).toBe("+20,00\u00a0%");
    expect(priceMove(10000, 9500).label).toBe("−5,00\u00a0%");
    expect(priceMove(10000, 10000).label).toBe("0,00\u00a0%");
  });

  it("formats signed portfolio returns and ranking movement as text alternatives", () => {
    expect(formatReturnBps("200")).toBe("+2,00\u00a0%");
    expect(formatReturnBps("-100")).toBe("−1,00\u00a0%");
    expect(formatReturnBps("0")).toBe("0,00\u00a0%");
    expect(formatReturnBps("-5")).toBe("−0,05\u00a0%");
    expect(formatReturnBps(null)).toBe("–");
    expect(formatReturnBps("123456")).toBe("+1\u00a0234,56\u00a0%");
    expect(returnDirection("200")).toBe("up");
    expect(returnDirection("-100")).toBe("down");
    expect(returnDirection("0")).toBe("flat");
    expect(returnDirection(null)).toBeNull();
    expect(rankingReturnAriaLabel("200", 1_000_000)).toBe(
      "Avkastning +2,00\u00a0% mot startkapitalet 10\u00a0000,00 virtuella SEK",
    );
    expect(rankingReturnAriaLabel(null)).toBe("Avkastning kan inte beräknas");
    expect(rankMovementDisplay(null)).toBeNull();
    expect(
      rankMovementDisplay({ direction: "up", positions: 2, previousRank: 3 }),
    ).toEqual({
      direction: "up",
      label: "▲ +2",
      ariaLabel: "Plats upp 2 jämfört med senaste avslutade aktiviteten",
    });
    expect(
      rankMovementDisplay({
        direction: "down",
        positions: 1,
        previousRank: 1,
      }),
    ).toEqual({
      direction: "down",
      label: "▼ −1",
      ariaLabel: "Plats ner 1 jämfört med senaste avslutade aktiviteten",
    });
    expect(
      rankMovementDisplay({ direction: "flat", positions: 0, previousRank: 2 }),
    ).toEqual({
      direction: "flat",
      label: "= 0",
      ariaLabel: "Plats oförändrad jämfört med senaste avslutade aktiviteten",
    });
  });

  it("formats the NYÅRS10 index with signed change and a truthful step trend", () => {
    expect(formatIndexValue(100)).toBe("100,00");
    expect(formatIndexValue(103.33)).toBe("103,33");
    expect(indexChangeLabel(3.33)).toBe("+3,33\u00a0%");
    expect(indexChangeLabel(-1)).toBe("−1,00\u00a0%");
    expect(indexChangeLabel(0)).toBe("0,00\u00a0%");
    expect(marketIndexDirection(0.01)).toBe("up");
    expect(marketIndexDirection(-0.01)).toBe("down");
    expect(marketIndexDirection(0)).toBe("flat");

    const points = [
      {
        revision: 1,
        value: 100,
        changePercent: 0,
        createdAt: "2026-12-31T20:00:00.000Z",
      },
      {
        revision: 2,
        value: 110,
        changePercent: 10,
        createdAt: "2026-12-31T20:10:00.000Z",
      },
      {
        revision: 3,
        value: 105,
        changePercent: 5,
        createdAt: "2026-12-31T20:20:00.000Z",
      },
    ];
    const geometry = indexTrendGeometry(points, 100, 40);
    expect(geometry.baselineY).toBe(20);
    expect(geometry.path).toEqual([
      [3, 20],
      [50, 20],
      [50, 4],
      [97, 4],
      [97, 12],
    ]);
    expect(geometry.last).toEqual([97, 12]);

    const single = indexTrendGeometry([points[0]!], 100, 40);
    expect(single.path).toEqual([
      [3, 20],
      [97, 20],
    ]);
    const flat = indexTrendGeometry(
      points.map((point) => ({ ...point, value: 100, changePercent: 0 })),
      100,
      40,
    );
    expect(flat.path.every(([, y]) => y === 20)).toBe(true);
    expect(indexTrendGeometry([], 100, 40)).toEqual({
      path: [],
      baselineY: 20,
      last: [97, 20],
    });
  });

  it("ranks movers by absolute change and shares tied leaderboard positions", () => {
    const companies = [12500, 6000, 10000].map((quote) => ({
      id: String(quote),
      name: String(quote),
      ceoName: `Vd ${quote}`,
      initialQuote: 10000,
      quote,
      quoteRevision: 1,
    }));
    expect(marketMovers(companies).map(({ company }) => company.quote)).toEqual(
      [6000, 12500],
    );
    const standings = ["90000", "90000", "60000"].map((netValue, index) => ({
      companyId: String(index),
      companyName: String(index),
      investorName: `Investerare ${index}`,
      netValue,
    }));
    expect(rankStandings(standings).map(({ rank }) => rank)).toEqual([1, 1, 3]);
  });

  it("keeps company CEO labels and investor names separate, including legacy results", () => {
    const results = {
      awards: {
        investor: ["company-a"],
        investorNames: ["Snöflingan"],
        growth: ["company-a"],
        missions: [],
      },
      standings: [
        {
          companyId: "company-a",
          companyName: "Flinga AB",
          investorName: "Snöflingan",
          netValue: "1003000",
        },
      ],
      companies: [
        {
          id: "company-a",
          name: "Flinga AB",
          ceoName: "Snöflingan",
          initialQuote: 10000,
          quote: 11500,
          quoteRevision: 1,
        },
      ],
    };
    expect(companyCeoName(results.companies[0]!)).toBe("Snöflingan");
    expect(standingInvestorName(results.standings[0]!)).toBe("Snöflingan");
    expect(investorAwardNames(results)).toEqual(["Snöflingan"]);
    expect(companyAwardWinners(["company-a"], results.companies)).toEqual([
      { name: "Flinga AB", detail: "Vd: Snöflingan" },
    ]);

    const legacyResults = {
      awards: { investor: ["company-a"], growth: ["company-a"], missions: [] },
      standings: [
        {
          companyId: "company-a",
          companyName: "Flinga AB",
          investorName: "Snöflingan",
          netValue: "1003000",
        },
      ],
      companies: results.companies,
    };
    expect(investorAwardNames(legacyResults)).toEqual(["Snöflingan"]);

    expect(
      investorAwardNames({
        ...results,
        awards: {
          ...results.awards,
          investorNames: ["Fel antal", "Extra namn"],
        },
      }),
    ).toEqual(["Snöflingan"]);
    expect(
      investorAwardNames({
        ...results,
        awards: { ...results.awards, investorNames: ["Fel namn"] },
      }),
    ).toEqual(["Snöflingan"]);

    const rawLegacyResults = {
      awards: { investor: ["company-a"], growth: ["company-a"], missions: [] },
      standings: [
        {
          companyId: "company-a",
          companyName: "Flinga AB",
          netValue: "1003000",
        },
      ],
      companies: [
        {
          id: "company-a",
          name: "Flinga AB",
          initialQuote: 10000,
          quote: 11500,
          quoteRevision: 1,
        },
      ],
    };
    expect(standingInvestorName(rawLegacyResults.standings[0]!)).toBe(
      "Flinga AB",
    );
    expect(investorAwardNames(rawLegacyResults)).toEqual(["Flinga AB"]);
    expect(
      companyAwardWinners(["company-a"], rawLegacyResults.companies),
    ).toEqual([{ name: "Flinga AB", detail: "Vd: Flinga AB" }]);
  });

  it("keeps trimming padded legacy names for TV display", () => {
    const padded = {
      awards: { investor: ["company-a"], investorNames: ["  Bo  "] },
      standings: [
        {
          companyId: "company-a",
          companyName: "Flinga AB",
          investorName: "  Bo  ",
          netValue: "1003000",
        },
      ],
      companies: [{ id: "company-a", name: "Flinga AB", ceoName: " Anna " }],
    };
    expect(companyCeoName(padded.companies[0]!)).toBe("Anna");
    expect(standingInvestorName(padded.standings[0]!)).toBe("Bo");
    expect(investorAwardNames(padded)).toEqual(["Bo"]);
  });

  it("plots committed history on a shared time scale instead of index spacing", () => {
    const points = [
      { revision: 0, quote: 10000, createdAt: "2026-12-31T22:00:00.000Z" },
      { revision: 1, quote: 12000, createdAt: "2026-12-31T22:10:00.000Z" },
      { revision: 2, quote: 9000, createdAt: "2026-12-31T23:00:00.000Z" },
    ];
    const input = { initialQuote: 10000, quote: 9000, points };
    const scale = historyScale([input]);
    expect(scale.ratio).toBeCloseTo(0.2);
    const geometry = historyGeometry(input, scale, 100, 40);
    expect(geometry.path).toHaveLength(5);
    expect(geometry.path[0]).toEqual([6, 20]);
    expect(geometry.path[1]?.[0]).toBeCloseTo(20.6667);
    expect(geometry.path[1]?.[1]).toBe(20);
    expect(geometry.path[2]?.[0]).toBeCloseTo(20.6667);
    expect(geometry.path[2]?.[1]).toBe(8);
    expect(geometry.path[3]).toEqual([94, 8]);
    expect(geometry.path[4]).toEqual([94, 26]);
    expect(geometry.baselineY).toBe(20);
    expect(geometry.last).toEqual([94, 26]);
  });

  it("keeps flat and single-point histories flat at the reference baseline", () => {
    const single = {
      initialQuote: 10000,
      quote: 10000,
      points: [
        {
          revision: 0,
          quote: 10000,
          createdAt: "2026-12-31T22:00:00.000Z",
        },
      ],
    };
    const singleScale = historyScale([single]);
    expect(singleScale.ratio).toBe(MIN_HISTORY_RATIO);
    const singleGeometry = historyGeometry(single, singleScale, 100, 40);
    expect(singleGeometry.path).toEqual([
      [6, 20],
      [94, 20],
    ]);
    expect(singleGeometry.last).toEqual([94, 20]);

    const flat = {
      ...single,
      points: [
        single.points[0]!,
        {
          revision: 1,
          quote: 10000,
          createdAt: "2026-12-31T23:00:00.000Z",
        },
      ],
    };
    const flatGeometry = historyGeometry(flat, historyScale([flat]), 100, 40);
    expect(flatGeometry.path.every(([, y]) => y === 20)).toBe(true);
    expect(flatGeometry.path).toEqual([
      [6, 20],
      [94, 20],
    ]);
  });

  it("handles missing initial points, current quotes and many long-session events", () => {
    const fallback = normalizeHistorySeries({
      initialQuote: 10000,
      quote: 11000,
      points: [
        {
          revision: 5,
          quote: 11000,
          createdAt: "2026-12-31T23:00:00.000Z",
        },
      ],
    });
    expect(
      fallback.map(({ revision, quote }) => ({ revision, quote })),
    ).toEqual([
      { revision: 0, quote: 10000 },
      { revision: 5, quote: 11000 },
    ]);

    const appended = normalizeHistorySeries({
      initialQuote: 10000,
      quote: 12000,
      points: [
        {
          revision: 0,
          quote: 10000,
          createdAt: "2026-12-31T22:00:00.000Z",
        },
      ],
    });
    expect(appended.at(-1)).toMatchObject({ quote: 12000 });

    const invalidTimestamp = normalizeHistorySeries({
      initialQuote: 10000,
      quote: 11000,
      points: [
        {
          revision: 0,
          quote: 10000,
          createdAt: "not-a-date",
        },
        {
          revision: 1,
          quote: 11000,
          createdAt: "2026-12-31T23:00:00.000Z",
        },
      ],
    });
    expect(
      invalidTimestamp.map(({ revision, quote }) => ({ revision, quote })),
    ).toEqual([
      { revision: 0, quote: 10000 },
      { revision: 1, quote: 11000 },
    ]);
    expect(invalidTimestamp[0]?.time).toBe(
      Date.parse("2026-12-31T23:00:00.000Z"),
    );

    const points = Array.from({ length: 80 }, (_, revision) => ({
      revision,
      quote: 10000 + (revision % 7) * 150,
      createdAt: new Date(
        Date.UTC(2026, 11, 31, 20, 0, revision),
      ).toISOString(),
    }));
    const input = { initialQuote: 10000, quote: points.at(-1)!.quote, points };
    const scale = historyScale([input]);
    const geometry = historyGeometry(input, scale, 560, 80);
    expect(geometry.path.length).toBeGreaterThan(80);
    expect(
      geometry.path.every(([x, y]) => x >= 6 && x <= 554 && y >= 8 && y <= 72),
    ).toBe(true);
  });

  it("uses one shared symmetric percentage domain and consistent x geometry across companies", () => {
    const rising = {
      initialQuote: 10000,
      quote: 11000,
      points: [
        { revision: 0, quote: 10000, createdAt: "2026-12-31T22:00:00.000Z" },
        { revision: 1, quote: 11000, createdAt: "2026-12-31T23:00:00.000Z" },
      ],
    };
    const flatLater = {
      initialQuote: 10000,
      quote: 10000,
      points: [
        { revision: 0, quote: 10000, createdAt: "2026-12-31T22:30:00.000Z" },
        { revision: 0, quote: 10000, createdAt: "2026-12-31T23:30:00.000Z" },
      ],
    };
    const scale = historyScale([rising, flatLater]);
    expect(scale.time).toEqual({
      start: Date.parse("2026-12-31T22:00:00.000Z"),
      end: Date.parse("2026-12-31T23:30:00.000Z"),
    });
    expect(scale.ratio).toBeCloseTo(0.1);
    const risingGeometry = historyGeometry(rising, scale, 100, 40);
    const flatGeometry = historyGeometry(flatLater, scale, 100, 40);
    expect(risingGeometry.last[1]).toBe(8);
    expect(flatGeometry.last[1]).toBe(20);
    const laterStartX = flatGeometry.path[0]![0];
    expect(laterStartX).toBeGreaterThan(risingGeometry.path[0]![0]);
  });

  it("handles falling histories and zero-span timestamps without clipping", () => {
    const falling = {
      initialQuote: 10000,
      quote: 7500,
      points: [
        { revision: 0, quote: 10000, createdAt: "2026-12-31T22:00:00.000Z" },
        { revision: 1, quote: 7500, createdAt: "2026-12-31T23:00:00.000Z" },
      ],
    };
    const scale = historyScale([falling]);
    expect(scale.ratio).toBeCloseTo(0.25);
    const geometry = historyGeometry(falling, scale, 100, 40);
    expect(geometry.path.at(-1)).toEqual([94, 32]);

    const sameTime = {
      initialQuote: 10000,
      quote: 12000,
      points: [
        { revision: 0, quote: 10000, createdAt: "2026-12-31T23:00:00.000Z" },
        { revision: 1, quote: 12000, createdAt: "2026-12-31T23:00:00.000Z" },
      ],
    };
    const sameTimeGeometry = historyGeometry(
      sameTime,
      historyScale([sameTime]),
      100,
      40,
    );
    expect(sameTimeGeometry.path).toEqual([
      [6, 20],
      [94, 20],
      [94, 8],
    ]);
    expect(sameTimeGeometry.last).toEqual([94, 8]);
  });

  it("formats ticker entries with placements, signed moves and result state", () => {
    const companies = [
      {
        id: "company-a",
        name: "Flinga AB",
        ceoName: "Snöflingan",
        initialQuote: 10000,
        quote: 12000,
        quoteRevision: 2,
      },
    ];
    const entries: MarketNews[] = [
      {
        id: "game-1",
        revision: 2,
        kind: "game",
        reason: "Resultat för Stjärnbanan",
        createdAt: "2026-12-31T23:00:00.000Z",
        placements: [
          {
            companyId: "company-a",
            outcome: "first",
            impactBps: 2000,
            lastPlace: false,
            lastPlaceChoice: null,
          },
        ],
        changes: [{ companyId: "company-a", beforeQuote: 10000, quote: 12000 }],
      },
      {
        id: "status-1",
        revision: 1,
        kind: "status",
        reason: "Handeln är öppen",
        createdAt: "2026-12-31T22:55:00.000Z",
        changes: [],
      },
    ];
    const built = buildTickerEntries(entries, companies);
    expect(built).toHaveLength(2);
    expect(built[0]).toMatchObject({
      id: "game-1",
      result: true,
      placements: ["Flinga AB (Vd: Snöflingan): Förstaplats +20,00 %"],
      change: {
        companyName: "Flinga AB",
        direction: "up",
        label: "+20,00\u00a0%",
      },
    });
    expect(built[1]).toMatchObject({
      id: "status-1",
      result: false,
      placements: [],
    });
    expect(built[1]?.change).toBeUndefined();
    expect(buildTickerEntries(entries, companies, 1)).toHaveLength(1);
    expect(buildTickerEntries(entries, companies, 0)).toEqual([]);

    expect(tickerGroupTextLength(built)).toBeGreaterThan(
      built[0]!.placements[0]!.length,
    );
    expect(tickerGroupRepeatCount([built[1]!])).toBeGreaterThan(1);
    const wideResult = {
      ...built[0]!,
      placements: Array.from(
        { length: 10 },
        (_, index) =>
          `Bolag ${index + 1} (Vd: Deltagare ${index + 1}): Förstaplats +20,00 %`,
      ),
    };
    expect(tickerGroupRepeatCount([wideResult])).toBe(1);
    const shortDuration = tickerDurationSeconds([built[1]!], 8);
    const wideDuration = tickerDurationSeconds([wideResult], 1);
    expect(shortDuration).toBeGreaterThanOrEqual(20);
    expect(wideDuration).toBeGreaterThan(shortDuration);

    expect(moveDirection(10000, 12000)).toBe("up");
    expect(moveDirection(10000, 9500)).toBe("down");
    expect(moveDirection(10000, 10000)).toBe("flat");
  });

  it("announces market status, active activities and public results", () => {
    expect(tvLiveAnnouncement({ marketLabel: "Handeln är öppen" })).toBe(
      "Handeln är öppen.",
    );
    expect(
      tvLiveAnnouncement({
        marketLabel: "Handeln är pausad",
        activeActivityName: "Stjärnbanan",
      }),
    ).toBe("Handel pausad – aktivitet pågår: Stjärnbanan.");
    const announcement = tvLiveAnnouncement({
      marketLabel: "Handeln är pausad",
      activeActivityName: "Stjärnbanan",
      latestNews: {
        kind: "game",
        reason: "Resultat för Stjärnbanan",
        placements: [
          {
            companyId: "company-a",
            outcome: "first",
            impactBps: 2000,
            lastPlace: false,
            lastPlaceChoice: null,
          },
        ],
      },
      companies: [
        { id: "company-a", name: "Flinga AB", ceoName: "Snöflingan" },
      ],
    });
    expect(announcement).toContain(
      "Handel pausad – aktivitet pågår: Stjärnbanan.",
    );
    expect(announcement).toContain("Nytt: Resultat för Stjärnbanan.");
    expect(announcement).toContain(
      "Resultat: Flinga AB (Vd: Snöflingan): Förstaplats +20,00 %.",
    );
    expect(
      tvLiveAnnouncement({
        marketLabel: "Handeln är öppen.",
        latestNews: { kind: "status", reason: "Handeln är öppen." },
      }),
    ).toBe("Handeln är öppen. Nytt: Handeln är öppen.");
  });
});

describe("ticker news selection", () => {
  const companies = [
    { id: "company-a", name: "Flinga AB", ceoName: "Snöflingan" },
  ];

  function news(overrides: Partial<MarketNews> & { id: string }): MarketNews {
    return {
      revision: 1,
      kind: "status",
      reason: "Handeln är öppen",
      createdAt: "2026-12-30T20:00:00.000Z",
      changes: [],
      ...overrides,
    };
  }

  function mission(
    overrides: Partial<MarketNews> & { id: string },
  ): MarketNews {
    return news({
      kind: "mission",
      reason: "Ett hemligt uppdrag påverkade kursen.",
      ...overrides,
    });
  }

  /** Four critical status/result events, newest first. */
  function criticalCycle(): MarketNews[] {
    return [
      news({ id: "status-4", revision: 8, reason: "Handeln är pausad" }),
      news({ id: "game-3", revision: 7, kind: "game", reason: "Resultat" }),
      news({ id: "status-2", revision: 6, reason: "Handeln är öppen" }),
      news({ id: "game-1", revision: 5, kind: "game", reason: "Resultat" }),
    ];
  }

  function selectedIds(feed: MarketNews[], limit = 4): string[] {
    return buildTickerEntries(feed, companies, limit).map(({ id }) => id);
  }

  it("returns no entries for an empty or blank feed", () => {
    expect(buildTickerEntries([], companies)).toEqual([]);
    expect(
      buildTickerEntries([news({ id: "blank", reason: "   " })], companies),
    ).toEqual([]);
  });

  it("de-duplicates events by stable identity and merges identical generic mission lines", () => {
    const repeatedMission = mission({ id: "mission-1", revision: 5 });
    const entries = buildTickerEntries(
      [
        repeatedMission,
        { ...repeatedMission },
        mission({ id: "mission-2", revision: 4 }),
        news({ id: "status-1", revision: 3 }),
      ],
      companies,
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      id: "mission-1",
      count: 2,
      revision: 5,
    });
    expect(entries[1]).toMatchObject({ id: "status-1", count: 1 });
  });

  it("never merges repeated distinct status events or same text across kinds", () => {
    const entries = buildTickerEntries(
      [
        news({ id: "status-1", revision: 6, reason: "Handeln är pausad" }),
        news({ id: "status-2", revision: 5, reason: "Handeln är pausad" }),
        news({
          id: "mission-1",
          revision: 4,
          kind: "mission",
          reason: "Handeln är pausad",
        }),
      ],
      companies,
    );
    expect(entries.map(({ id, count }) => [id, count])).toEqual([
      ["status-1", 1],
      ["status-2", 1],
      ["mission-1", 1],
    ]);
  });

  it("keeps the newest revision and timestamp when aggregating out-of-order missions", () => {
    const entries = buildTickerEntries(
      [
        mission({
          id: "mission-old",
          revision: 2,
          createdAt: "2026-12-30T18:00:00.000Z",
        }),
        mission({
          id: "mission-new",
          revision: 9,
          createdAt: "2026-12-30T20:30:00.000Z",
        }),
      ],
      companies,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "mission-old",
      count: 2,
      revision: 9,
      createdAt: "2026-12-30T20:30:00.000Z",
    });
  });

  it("keeps newer routine events visible despite many critical events", () => {
    expect(
      selectedIds([
        news({
          id: "dividend",
          revision: 10,
          kind: "dividend",
          reason: "Utdelare",
        }),
        mission({ id: "mission", revision: 9 }),
        ...criticalCycle(),
      ]),
    ).toEqual(["dividend", "mission", "status-4", "game-3"]);
  });

  it("fills remaining slots with older critical events when routine news is scarce", () => {
    expect(selectedIds(criticalCycle())).toEqual([
      "status-4",
      "game-3",
      "status-2",
      "game-1",
    ]);
  });

  it("shows the largest move and extra-company context for multi-company events", () => {
    const [entry] = buildTickerEntries(
      [
        news({
          id: "multi",
          revision: 3,
          kind: "correction",
          reason: "Korrigerat notering",
          changes: [
            { companyId: "company-a", beforeQuote: 10000, quote: 10500 },
            { companyId: "company-b", beforeQuote: 10000, quote: 9000 },
          ],
        }),
      ],
      [
        ...companies,
        { id: "company-b", name: "Bollnings AB", ceoName: "Bollen" },
      ],
    );
    expect(entry?.change).toMatchObject({
      companyName: "Bollnings AB",
      label: "\u221210,00\u00a0%",
      direction: "down",
      otherCompanies: 1,
    });
  });

  it("caps long event text for the marquee but keeps the full text", () => {
    const long = `${"MycketInformation. ".repeat(20)}Slut.`;
    const [entry] = buildTickerEntries(
      [news({ id: "long", revision: 2, reason: long })],
      companies,
    );
    expect(entry?.reason).toBe(long);
    expect(entry?.shortReason.length).toBeLessThanOrEqual(111);
    expect(entry?.shortReason.endsWith("…")).toBe(true);
  });

  it("keeps market state and activity results above routine news", () => {
    expect(
      selectedIds(
        [
          news({
            id: "dividend",
            revision: 9,
            kind: "dividend",
            reason: "Utdelare",
          }),
          news({
            id: "halt",
            revision: 8,
            kind: "status",
            reason: "Handeln är pausad",
          }),
          news({
            id: "optional",
            revision: 7,
            kind: "optional",
            reason: "Evenemang",
          }),
          news({
            id: "result",
            revision: 6,
            kind: "game",
            reason: "Resultat för Stjärnbanan",
          }),
        ],
        2,
      ),
    ).toEqual(["halt", "result"]);
  });

  it("redacts mission news to the public-safe generic reason", () => {
    const [entry] = buildTickerEntries(
      [
        news({
          id: "mission-leak",
          revision: 3,
          kind: "mission",
          reason: "Hemlig uppdragstext: köp Flinga AB",
        }),
      ],
      companies,
    );
    expect(entry?.reason).toBe("Ett hemligt uppdrag påverkade kursen.");
    expect(entry?.shortReason).toBe(entry?.reason);
  });

  it("formats readable times with a date for earlier days", () => {
    const now = new Date(2026, 11, 30, 21, 5);
    expect(formatNewsTime("2026-12-30T20:05:00", now)).toMatch(/^\d{2}:\d{2}$/);
    expect(formatNewsTime("2026-12-28T20:05:00", now)).toMatch(
      /^28\/12 \d{2}:\d{2}$/,
    );
    expect(formatNewsTime("intitydigt", now)).toBe("");
  });

  it("keeps only short plain events in the static single strip", () => {
    const [short] = buildTickerEntries(
      [news({ id: "short", reason: "Handeln är öppen." })],
      companies,
    );
    expect(tickerUsesStaticStrip(short!)).toBe(true);

    const [long] = buildTickerEntries(
      [news({ id: "long", reason: "MycketInformation. ".repeat(10) })],
      companies,
    );
    expect(tickerUsesStaticStrip(long!)).toBe(false);

    const [withChange] = buildTickerEntries(
      [
        news({
          id: "change",
          kind: "correction",
          reason: "Kort korrig",
          changes: [
            { companyId: "company-a", beforeQuote: 10000, quote: 11000 },
          ],
        }),
      ],
      companies,
    );
    expect(tickerUsesStaticStrip(withChange!)).toBe(false);
  });

  it("counts the rendered aggregation suffix in the marquee text length", () => {
    const single = buildTickerEntries(
      [news({ id: "m1", kind: "mission", reason: "GenRisk." })],
      companies,
    );
    const aggregated = buildTickerEntries(
      [
        news({ id: "m1", kind: "mission", reason: "GenRisk." }),
        news({ id: "m2", kind: "mission", reason: "GenRisk." }),
      ],
      companies,
    );
    expect(aggregated[0]!.count).toBe(2);
    expect(tickerGroupTextLength(aggregated)).toBe(
      tickerGroupTextLength(single) + "· 2 händelser".length,
    );
  });
});
