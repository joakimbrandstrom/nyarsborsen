import { describe, expect, it } from "vitest";
import { leaderboardRankMovements, portfolioReturnBps } from "../src/live.js";

describe("portfolio returns", () => {
  it("calculates signed basis points from starting cash with half-away rounding", () => {
    expect(portfolioReturnBps("1000000", 1_000_000)).toBe("0");
    expect(portfolioReturnBps("1020000", 1_000_000)).toBe("200");
    expect(portfolioReturnBps("990000", 1_000_000)).toBe("-100");
    expect(portfolioReturnBps("1520000", 1_500_000)).toBe("133");
    expect(portfolioReturnBps("1480000", 1_500_000)).toBe("-133");
    expect(portfolioReturnBps("1000001", 1_000_000)).toBe("0");
    expect(portfolioReturnBps("20001", 20_000)).toBe("1");
    expect(portfolioReturnBps("19999", 20_000)).toBe("-1");
  });

  it("handles zero starting cash and arbitrary-precision values", () => {
    expect(portfolioReturnBps("0", 0)).toBeNull();
    expect(portfolioReturnBps("922337203685477580799", 1)).toBe(
      "9223372036854775807980000",
    );
    expect(() => portfolioReturnBps("1.5", 1_000_000)).toThrow(RangeError);
    expect(() => portfolioReturnBps("1000000", -1)).toThrow(RangeError);
  });
});

describe("leaderboard rank movement", () => {
  it("uses competition ranking with shared ties and explicit unchanged positions", () => {
    const baseline = [
      { companyId: "a", netValue: "1000000" },
      { companyId: "b", netValue: "1000000" },
      { companyId: "c", netValue: "900000" },
    ];
    const movements = leaderboardRankMovements(
      [
        { companyId: "c", netValue: "1100000" },
        { companyId: "a", netValue: "1000000" },
        { companyId: "b", netValue: "1000000" },
      ],
      baseline,
    );
    expect(movements.get("c")).toEqual({
      direction: "up",
      positions: 2,
      previousRank: 3,
    });
    expect(movements.get("a")).toEqual({
      direction: "down",
      positions: 1,
      previousRank: 1,
    });
    expect(movements.get("b")).toEqual({
      direction: "down",
      positions: 1,
      previousRank: 1,
    });
    const unchanged = leaderboardRankMovements(
      [
        { companyId: "a", netValue: "1000000" },
        { companyId: "b", netValue: "1000000" },
        { companyId: "c", netValue: "900000" },
      ],
      baseline,
    );
    expect([...unchanged.values()]).toEqual([
      { direction: "flat", positions: 0, previousRank: 1 },
      { direction: "flat", positions: 0, previousRank: 1 },
      { direction: "flat", positions: 0, previousRank: 3 },
    ]);
  });

  it("returns no movement without a valid matching baseline", () => {
    const current = [{ companyId: "a", netValue: "1000000" }];
    expect(leaderboardRankMovements(current, null).size).toBe(0);
    expect(
      leaderboardRankMovements(current, [{ companyId: "a", netValue: "bad" }])
        .size,
    ).toBe(0);
    expect(
      leaderboardRankMovements(current, [
        { companyId: "b", netValue: "1000000" },
      ]).size,
    ).toBe(0);
    expect(
      leaderboardRankMovements(current, [
        { companyId: "a", netValue: "1000000" },
        { companyId: "b", netValue: "1000000" },
      ]).size,
    ).toBe(0);
  });
});
