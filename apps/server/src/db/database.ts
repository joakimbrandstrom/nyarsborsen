import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrations } from "./schema.js";

/** Run synchronous database work on the single writer before committing. */
export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function migrate(db: DatabaseSync): void {
  const foreignKeysEnabled =
    db.prepare("PRAGMA foreign_keys").get()?.foreign_keys === 1;
  if (foreignKeysEnabled) db.exec("PRAGMA foreign_keys = OFF");
  try {
    transaction(db, () => {
      const currentVersion = db
        .prepare("PRAGMA user_version")
        .get()?.user_version;
      if (
        typeof currentVersion !== "number" ||
        currentVersion < 0 ||
        currentVersion > migrations.length
      ) {
        throw new Error(`Unsupported SQLite schema version ${currentVersion}`);
      }

      for (const [index, migration] of migrations.entries()) {
        if (migration.version !== index + 1) {
          throw new Error(
            "SQLite migrations must have consecutive versions starting at 1",
          );
        }
        if (migration.version > currentVersion) {
          db.exec(migration.sql);
          db.exec(`PRAGMA user_version = ${migration.version}`);
        }
      }
    });
    if (foreignKeysEnabled) {
      const violations = db.prepare("PRAGMA foreign_key_check").all();
      if (violations.length > 0) {
        throw new Error("SQLite foreign key check failed after migrations");
      }
    }
  } finally {
    if (foreignKeysEnabled) db.exec("PRAGMA foreign_keys = ON");
  }
}

export function openDatabase(path: string): DatabaseSync {
  const inMemory = path === ":memory:";
  if (!inMemory) mkdirSync(dirname(path), { recursive: true });

  const db = new DatabaseSync(path, {
    enableForeignKeyConstraints: true,
    timeout: 5000,
  });

  try {
    db.exec("PRAGMA recursive_triggers = ON");
    if (!inMemory)
      db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL");
    migrate(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
