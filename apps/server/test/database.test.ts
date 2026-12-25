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
