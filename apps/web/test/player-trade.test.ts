import { describe, expect, it } from "vitest";
import {
  formatVirtualMoney,
  matchesTradeQuote,
  newTradeKey,
  previewTrade,
} from "../src/player-trade.js";

const company = {
  id: "fixture-company",
  name: "Frost AB",
  ceoName: "Snöflingan",
  quote: 12_345,
  quoteRevision: 7,
  initialQuote: 10_000,
};

describe("player trade preview", () => {
  it("uses the current quote and revision with exact currency formatting", () => {
    const prepared = previewTrade(company, "buy", "2", 30_000, 0);
    expect(prepared).toEqual({
      companyId: company.id,
      expectedQuote: 12_345,
      expectedQuoteRevision: 7,
      quantity: 2,
      side: "buy",
    });
    const request = { ...prepared, idempotencyKey: newTradeKey() };
    expect(request.idempotencyKey).toMatch(/^[a-f0-9]{32}$/);
    expect(matchesTradeQuote(request, company)).toBe(true);
    expect(matchesTradeQuote(request, { ...company, quoteRevision: 8 })).toBe(
      false,
    );
    expect(formatVirtualMoney(24_690).replaceAll(/\s/gu, " ")).toBe(
      "246,90 virtuella SEK",
    );
    expect(
      formatVirtualMoney("900719925474099312").replaceAll(/\s/gu, " "),
    ).toBe("9 007 199 254 740 993,12 virtuella SEK");
  });

  it.each(["", "0", "1.5", "1e2", "-1", "9007199254740992"])(
    "rejects a quantity outside positive whole shares (%s)",
    (value) => {
      expect(() => previewTrade(company, "buy", value, 30_000, 0)).toThrow(
        /hela aktier/,
      );
    },
  );

  it("rejects amounts the player cannot pay or does not own", () => {
    expect(() => previewTrade(company, "buy", "2", 24_689, 0)).toThrow(
      /virtuella pengar/,
    );
    expect(() => previewTrade(company, "sell", "2", 0, 1)).toThrow(
      /som du äger/,
    );
    expect(previewTrade(company, "sell", "2", 0, 2).quantity).toBe(2);
  });
});
