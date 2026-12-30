import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase, transaction } from "../src/db/database.js";
import { migrations } from "../src/db/schema.js";

it("migrates a new file, persists changes, and safely reopens the current schema", () => {
  const directory = mkdtempSync(join(tmpdir(), "nyarsborsen-db-"));
  const path = join(directory, "nested", "party.sqlite");

  try {
    {
      using first = openDatabase(path);
      expect(first.prepare("PRAGMA user_version").get()?.user_version).toBe(
        migrations.length,
      );
      expect(first.prepare("PRAGMA foreign_keys").get()?.foreign_keys).toBe(1);
      expect(first.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe(
        "wal",
      );
      expect(first.prepare("PRAGMA busy_timeout").get()?.timeout).toBe(5000);
      first.exec(
        "CREATE TABLE reopen_probe (value INTEGER NOT NULL); INSERT INTO reopen_probe VALUES (42)",
      );
    }
    using second = openDatabase(path);
    expect(second.prepare("PRAGMA user_version").get()?.user_version).toBe(
      migrations.length,
    );
    expect(second.prepare("SELECT value FROM reopen_probe").get()?.value).toBe(
      42,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("rejects a database written by a newer application version", () => {
  const directory = mkdtempSync(join(tmpdir(), "nyarsborsen-db-"));
  const path = join(directory, "party.sqlite");
  const nextVersion = migrations.length + 1;

  try {
    {
      using db = new DatabaseSync(path);
      db.exec(`PRAGMA user_version = ${nextVersion}`);
    }
    expect(() => openDatabase(path)).toThrow(
      `Unsupported SQLite schema version ${nextVersion}`,
    );
    using unchanged = new DatabaseSync(path);
    expect(unchanged.prepare("PRAGMA user_version").get()?.user_version).toBe(
      nextVersion,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("keeps the previous schema version when any migration statement fails", () => {
  const directory = mkdtempSync(join(tmpdir(), "nyarsborsen-db-"));
  const path = join(directory, "party.sqlite");

  try {
    {
      using db = new DatabaseSync(path);
      db.exec("CREATE TABLE price_points (probe INTEGER)");
    }
    expect(() => openDatabase(path)).toThrow(
      /table price_points already exists/,
    );
    using db = new DatabaseSync(path);
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(0);
    expect(
      db.prepare("SELECT name FROM sqlite_schema WHERE name = 'parties'").get(),
    ).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("rolls back failed writes and lets the next transaction commit", () => {
  using db = openDatabase(":memory:");
  db.exec("CREATE TABLE transaction_probe (value INTEGER PRIMARY KEY)");
  const insert = db.prepare("INSERT INTO transaction_probe VALUES (?)");

  expect(() =>
    transaction(db, () => {
      insert.run(1);
      insert.run(1);
    }),
  ).toThrow(/UNIQUE constraint failed/);

  expect(db.prepare("SELECT value FROM transaction_probe").all()).toEqual([]);
  transaction(db, () => insert.run(2));
  expect(db.prepare("SELECT value FROM transaction_probe").all()).toEqual([
    { value: 2 },
  ]);
});

it("closes its database with the server", async () => {
  const db = openDatabase(":memory:");
  const app = createApp(undefined, db);
  expect(app.db).toBe(db);
  await app.close();
  expect(db.isOpen).toBe(false);
});

it("preserves existing market events and prices when migrating to optional events", () => {
  const directory = mkdtempSync(join(tmpdir(), "nyarsborsen-db-"));
  const path = join(directory, "legacy.sqlite");
  const time = "2026-12-31T18:00:00.000Z";

  try {
    {
      const legacy = new DatabaseSync(path, {
        enableForeignKeyConstraints: true,
      });
      for (const migration of migrations) {
        if (migration.version > 6) break;
        legacy.exec(migration.sql);
      }
      legacy.exec("PRAGMA user_version = 6");
      legacy
        .prepare(
          "INSERT INTO parties (id, join_code, name, state, roster_locked, rules_json, revision, created_at) VALUES (?, ?, ?, 'open', 1, '{}', 1, ?)",
        )
        .run("legacy-party", "LEGACY", "Frostbörsen", time);
      legacy
        .prepare(
          "INSERT INTO participants (party_id, id, name, name_key, joined_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run("legacy-party", "p1", "Snöflingan", "snöflingan", time);
      legacy
        .prepare(
          "INSERT INTO companies (party_id, id, owner_id, name, name_key, initial_quote, quote, quote_revision) VALUES (?, ?, ?, ?, ?, 10000, 12000, 1)",
        )
        .run("legacy-party", "c1", "p1", "Flinga AB", "flinga ab");
      legacy
        .prepare(
          "INSERT INTO price_points (party_id, company_id, revision, quote, created_at) VALUES (?, ?, 0, 10000, ?)",
        )
        .run("legacy-party", "c1", time);
      legacy
        .prepare(
          "INSERT INTO market_events (party_id, id, revision, kind, reason, idempotency_key, created_at) VALUES (?, ?, 1, 'correction', ?, ?, ?)",
        )
        .run(
          "legacy-party",
          "event-1",
          "Äldre rättelse",
          "legacy-correction",
          time,
        );
      legacy
        .prepare(
          "INSERT INTO price_points (party_id, company_id, revision, event_id, before_quote, quote, created_at) VALUES (?, ?, 1, ?, 10000, 12000, ?)",
        )
        .run("legacy-party", "c1", "event-1", time);
      legacy.close();
    }

    {
      using db = openDatabase(path);
      expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(
        migrations.length,
      );
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(db.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe(
        "ok",
      );
      expect(
        db
          .prepare(
            "SELECT kind, reason, request_json AS requestJson FROM market_events WHERE party_id = ? AND id = ?",
          )
          .get("legacy-party", "event-1"),
      ).toEqual({
        kind: "correction",
        reason: "Äldre rättelse",
        requestJson: null,
      });
      expect(
        db
          .prepare(
            "SELECT quote FROM price_points WHERE party_id = ? AND company_id = ? AND revision = 1",
          )
          .get("legacy-party", "c1")?.quote,
      ).toBe(12000);
      const triggerNames = db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = 'market_events' ORDER BY name",
        )
        .all()
        .map(({ name }) => name);
      expect(triggerNames).toEqual([
        "market_events_immutable",
        "market_events_preserved",
      ]);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
