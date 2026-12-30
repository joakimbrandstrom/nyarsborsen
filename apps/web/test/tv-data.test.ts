import type { MarketNews } from "@nyarsborsen/shared/live";
import { describe, expect, it } from "vitest";
import {
  buildTickerEntries,
  companyAwardWinners,
  companyCeoName,
  investorAwardNames,
  marketMovers,
  moveDirection,
  priceMove,
  rankStandings,
  sparkline,
  standingInvestorName,
  tickerDurationSeconds,
  tickerGroupRepeatCount,
  tickerGroupTextLength,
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

  it("renders a flat fallback and scales real price history inside the chart", () => {
    const points = [10000, 12000, 9000].map((quote, revision) => ({
      quote,
      revision,
      createdAt: "2026-12-31T23:00:00.000Z",
    }));
    expect(sparkline([], 10000, 100, 40)).toEqual([
      [3, 20],
      [97, 20],
    ]);
    const scaled = sparkline(points, 10000, 100, 40);
    expect(scaled.map(([x]) => x)).toEqual([3, 50, 97]);
    expect(scaled[0]?.[1]).toBeCloseTo(77 / 3);
    expect(scaled[1]?.[1]).toBe(3);
    expect(scaled[2]?.[1]).toBe(37);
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
