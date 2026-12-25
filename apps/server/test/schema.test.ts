import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/database.js";

const time = "2026-12-31T18:00:00.000Z";
let db: ReturnType<typeof openDatabase>;

beforeEach(() => {
  db = openDatabase(":memory:");
  const party = db.prepare(
    "INSERT INTO parties (id, join_code, name, created_at) VALUES (?, ?, ?, ?)",
  );
  party.run("one", "ONE", "Frost", time);
  party.run("two", "TWO", "Snö", time);
  const player = db.prepare(
    "INSERT INTO participants (party_id, id, name, name_key, joined_at) VALUES (?, ?, ?, ?, ?)",
  );
  player.run("one", "a", "Spelare A", "spelare a", time);
  player.run("two", "b", "Spelare A", "spelare a", time);
  db.prepare(
    "INSERT INTO companies (party_id, id, owner_id, name, name_key, initial_quote, quote) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run("two", "b", "b", "Snö AB", "snö ab", 10000, 10000);
});

afterEach(() => db.close());

describe("SQLite domain constraints", () => {
  it("scopes names and all relationships by party", () => {
    expect(() =>
      db
        .prepare(
          "INSERT INTO participants (party_id, id, name, name_key, joined_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run("one", "b", "Spelare A", "spelare a", time),
    ).toThrow(/UNIQUE/);
    expect(() =>
      db
        .prepare(
          "INSERT INTO holdings (party_id, participant_id, company_id, quantity) VALUES (?, ?, ?, ?)",
        )
        .run("one", "a", "b", 1),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      db
        .prepare(
          "INSERT INTO sessions (token_hash, party_id, role, participant_id, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run("token-a", "one", "player", "b", time),
    ).toThrow(/FOREIGN KEY/);
  });

  it("rejects fractional and invalid quantities and invalid role ownership", () => {
    const holding = db.prepare(
      "INSERT INTO holdings (party_id, participant_id, company_id, quantity) VALUES (?, ?, ?, ?)",
    );
    expect(() => holding.run("two", "b", "b", 0.1)).toThrow(/INTEGER/);
    expect(() => holding.run("two", "b", "b", -1)).toThrow(/CHECK/);
    expect(() =>
      db
        .prepare(
          "INSERT INTO sessions (token_hash, party_id, role, participant_id, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run("token-b", "two", "host", "b", time),
    ).toThrow(/CHECK/);
  });

  it("enforces permanent market closure and valid transitions", () => {
    const setState = db.prepare(
      "UPDATE parties SET state = ?, closed_at = ? WHERE id = 'one'",
    );
    expect(() => setState.run("halted", null)).toThrow(/illegal/);
    setState.run("open", null);
    setState.run("halted", null);
    setState.run("open", null);
    expect(() => setState.run("closed", null)).toThrow(/CHECK/);
    setState.run("closed", time);
    expect(() => setState.run("open", null)).toThrow(/illegal/);
    setState.run("archived", time);
    expect(
      db.prepare("SELECT state FROM parties WHERE id = 'one'").get(),
    ).toMatchObject({
      state: "archived",
    });
  });
});
