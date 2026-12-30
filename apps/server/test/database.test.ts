import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase, transaction } from "../src/db/database.js";
import { migrations } from "../src/db/schema.js";
import { readPartyMarketState } from "../src/market/market-state.js";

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

it("keeps legacy v10 activities inactive after migrating to v11", () => {
  const directory = mkdtempSync(join(tmpdir(), "nyarsborsen-v11-migration-"));
  const path = join(directory, "party.sqlite");
  const time = "2026-12-31T18:00:00.000Z";

  try {
    {
      using legacy = new DatabaseSync(path);
      legacy.exec("PRAGMA foreign_keys = ON; PRAGMA recursive_triggers = ON;");
      for (const migration of migrations.filter(
        ({ version }) => version <= 10,
      )) {
        legacy.exec(migration.sql);
        legacy.exec(`PRAGMA user_version = ${migration.version}`);
      }
      legacy.exec(`
        INSERT INTO parties (id, join_code, name, created_at, state)
        VALUES ('legacy-party', 'LEGACY', 'Frostbörsen', '${time}', 'open');
        INSERT INTO games (party_id, id, name, state, created_at, settled_at)
        VALUES
          ('legacy-party', 'announced-game', 'Väntande', 'announced', '${time}', NULL),
          ('legacy-party', 'settled-game', 'Avslutad', 'settled', '${time}', '${time}');
      `);
    }

    using migrated = openDatabase(path);
    expect(migrated.prepare("PRAGMA user_version").get()?.user_version).toBe(
      migrations.length,
    );
    expect(
      migrated
        .prepare(
          `SELECT id, started_at AS startedAt, closed_at AS closedAt,
             cancelled_at AS cancelledAt
           FROM games ORDER BY id`,
        )
        .all(),
    ).toEqual([
      {
        id: "announced-game",
        startedAt: null,
        closedAt: null,
        cancelledAt: null,
      },
      {
        id: "settled-game",
        startedAt: null,
        closedAt: null,
        cancelledAt: null,
      },
    ]);
    expect(readPartyMarketState(migrated, "legacy-party")).toMatchObject({
      state: "open",
      tradingOpen: true,
      activityHalt: false,
      activeActivity: null,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("preserves v6 ledger data and enforces dividend ledger invariants after the stacked migrations to v10", () => {
  const directory = mkdtempSync(join(tmpdir(), "nyarsborsen-migration-"));
  const path = join(directory, "party.sqlite");
  const time = "2026-12-31T18:00:00.000Z";

  try {
    {
      using legacy = new DatabaseSync(path);
      legacy.exec("PRAGMA foreign_keys = ON; PRAGMA recursive_triggers = ON;");
      for (const migration of migrations.filter(
        ({ version }) => version <= 7,
      )) {
        legacy.exec(migration.sql);
        legacy.exec(`PRAGMA user_version = ${migration.version}`);
      }
      legacy.exec(`
        INSERT INTO parties (id, join_code, name, created_at)
        VALUES ('legacy-party', 'LEGACY', 'Frostbörsen', '${time}');
        INSERT INTO participants (party_id, id, name, name_key, joined_at)
        VALUES ('legacy-party', 'buyer', 'Snöflingan', 'snöflingan', '${time}'),
          ('legacy-party', 'seller', 'Norrskenet', 'norrskenet', '${time}');
        INSERT INTO companies (
          party_id, id, owner_id, name, name_key, initial_quote, quote
        ) VALUES (
          'legacy-party', 'company', 'seller', 'Flinga AB', 'flinga ab', 10000, 10000
        );
        INSERT INTO trades (
          party_id, id, participant_id, company_id, side, quantity, quote,
          quote_revision, idempotency_key, created_at
        ) VALUES (
          'legacy-party', 'trade-1', 'buyer', 'company', 'buy', 2, 10000, 0,
          'legacy-buy', '${time}'
        );
        INSERT INTO cash_entries (
          party_id, participant_id, id, kind, delta, trade_id, created_at
        ) VALUES (
          'legacy-party', 'buyer', 'start-cash', 'starting_cash', 1000000,
          NULL, '${time}'
        ), (
          'legacy-party', 'buyer', 'trade-cash', 'trade', -20000,
          'trade-1', '${time}'
        );
      `);
    }

    using migrated = openDatabase(path);
    expect(migrated.prepare("PRAGMA user_version").get()?.user_version).toBe(
      migrations.length,
    );
    expect(
      migrated
        .prepare(
          `SELECT name FROM sqlite_schema
           WHERE type = 'table' AND name IN (
             'shareholder_meetings', 'shareholder_meeting_holders',
             'shareholder_meeting_votes'
           ) ORDER BY name`,
        )
        .all()
        .map(({ name }) => name),
    ).toEqual([
      "shareholder_meeting_holders",
      "shareholder_meeting_votes",
      "shareholder_meetings",
    ]);
    expect(
      migrated
        .prepare(
          `SELECT party_id AS partyId, participant_id AS participantId, id,
             kind, delta, trade_id AS tradeId, dividend_id AS dividendId
           FROM cash_entries ORDER BY id`,
        )
        .all(),
    ).toEqual([
      {
        partyId: "legacy-party",
        participantId: "buyer",
        id: "start-cash",
        kind: "starting_cash",
        delta: 1_000_000,
        tradeId: null,
        dividendId: null,
      },
      {
        partyId: "legacy-party",
        participantId: "buyer",
        id: "trade-cash",
        kind: "trade",
        delta: -20_000,
        tradeId: "trade-1",
        dividendId: null,
      },
    ]);

    migrated
      .prepare(
        `INSERT INTO dividends (
           party_id, id, company_id, amount_per_share, state, idempotency_key,
           reason, revision, created_at
         ) VALUES (?, 'dividend-1', 'company', 250, 'announced', 'legacy-dividend',
           'Virtuell utdelning från Flinga AB: 2,50 virtuella SEK per aktie.',
           1, ?)`,
      )
      .run("legacy-party", time);
    const insertEntry = migrated.prepare(
      `INSERT INTO cash_entries (
         party_id, participant_id, id, kind, delta, trade_id, dividend_id, created_at
       ) VALUES ('legacy-party', 'buyer', ?, ?, ?, NULL, ?, ?)`,
    );
    expect(() =>
      insertEntry.run("bad-zero", "dividend", 0, "dividend-1", time),
    ).toThrow(/CHECK/);
    expect(() =>
      insertEntry.run("bad-kind", "bonus", 100, "dividend-1", time),
    ).toThrow(/CHECK/);
    expect(() =>
      insertEntry.run("bad-trade", "dividend", 100, null, time),
    ).toThrow(/CHECK/);
    insertEntry.run("dividend-cash", "dividend", 500, "dividend-1", time);
    expect(() =>
      insertEntry.run("dividend-cash-2", "dividend", 500, "dividend-1", time),
    ).toThrow(/UNIQUE/);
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
