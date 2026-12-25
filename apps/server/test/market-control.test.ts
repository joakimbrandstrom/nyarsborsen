import { expect, it } from "vitest";
import { openDatabase } from "../src/db/database.js";
import {
  previewCorrection,
  settleCorrection,
} from "../src/market/corrections.js";
import { changeMarketStatus } from "../src/market/status.js";
import { fixtureCompanyId, fixtureParties, seedFixtures } from "./fixtures.js";

it("keeps status and corrections transactional, idempotent and visible in history", () => {
  using db = openDatabase(":memory:");
  seedFixtures(db);
  const { id } = fixtureParties.winter;
  const open = { state: "open", idempotencyKey: "first-open" };
  const halt = {
    state: "halted",
    idempotencyKey: "first-halt",
    reason: "Resultatkontroll",
  };
  const correction = {
    reason: "Rättad placering",
    changes: [{ companyId: fixtureCompanyId, impactBps: 1000 }],
    idempotencyKey: "adjustment",
  };
  expect(changeMarketStatus(db, id, open)).toMatchObject({
    state: "open",
    revision: 1,
  });
  expect(
    db.prepare("SELECT rules_json FROM parties WHERE id = ?").get(id)
      ?.rules_json,
  ).toContain('"initialQuote":10000');
  expect(() => previewCorrection(db, id, correction)).toThrow(/Pausa handeln/);
  const halted = changeMarketStatus(db, id, halt);
  expect(halted).toMatchObject({ state: "halted", revision: 2 });
  const preview = previewCorrection(db, id, correction);
  expect(preview.changes).toEqual([
    { companyId: fixtureCompanyId, beforeQuote: 10000, quote: 11000 },
  ]);
  expect(
    db
      .prepare("SELECT count(*) AS total FROM price_points WHERE party_id = ?")
      .get(id)?.total,
  ).toBe(1);

  const command = { ...correction, expectedRevision: preview.revision };
  const settled = settleCorrection(db, id, command);
  expect(settled).toMatchObject({
    kind: "correction",
    revision: 3,
    changes: preview.changes,
  });
  expect(
    changeMarketStatus(db, id, { ...open, idempotencyKey: "next-open" }),
  ).toMatchObject({ state: "open", revision: 4 });
  expect(changeMarketStatus(db, id, halt)).toEqual(halted);
  expect(settleCorrection(db, id, command)).toEqual(settled);
  expect(
    db.prepare("SELECT state, revision FROM parties WHERE id = ?").get(id),
  ).toMatchObject({ state: "open", revision: 4 });
  expect(
    db
      .prepare(
        "SELECT kind, reason FROM market_events WHERE party_id = ? ORDER BY revision",
      )
      .all(id),
  ).toEqual([
    { kind: "status", reason: "Handeln är öppen." },
    { kind: "status", reason: "Resultatkontroll" },
    { kind: "correction", reason: "Rättad placering" },
    { kind: "status", reason: "Handeln är öppen." },
  ]);
});
