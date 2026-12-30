import { describe, expect, it } from "vitest";
import {
  forgetSavedSession,
  readSession,
  saveSession,
  savedSessions,
  sessionAfterStorageChange,
  type RoleSession,
} from "../src/session-store.js";

class MemoryStorage implements Storage {
  private entries = new Map<string, string>();

  constructor(initial: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(initial)) {
      this.entries.set(key, value);
    }
  }

  get length(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }

  key(index: number): string | null {
    return [...this.entries.keys()][index] ?? null;
  }

  getItem(key: string): string | null {
    return this.entries.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.entries.set(key, value);
  }

  removeItem(key: string): void {
    this.entries.delete(key);
  }
}

const sessionA: RoleSession = {
  partyId: "party-a",
  joinCode: "AAAAAA",
  token: "token-a",
};
const sessionB: RoleSession = {
  partyId: "party-b",
  joinCode: "BBBBBB",
  token: "token-b",
};
const keyA = "nyarsborsen.host.party-a";
const keyB = "nyarsborsen.host.party-b";
const lastKey = "nyarsborsen.host.last";
const legacyKey = "nyarsborsen.host";

describe("per-party session store", () => {
  it("stores every party under its own key", () => {
    const storage = new MemoryStorage();
    saveSession("host", sessionA, storage);
    saveSession("host", sessionB, storage);

    expect(JSON.parse(storage.getItem(keyA) ?? "null")).toEqual(sessionA);
    expect(JSON.parse(storage.getItem(keyB) ?? "null")).toEqual(sessionB);
    expect(readSession("host", "", "party-a", storage)).toEqual(sessionA);
    expect(readSession("host", "", "party-b", storage)).toEqual(sessionB);
    expect(
      savedSessions("host", storage).map((session) => session.partyId),
    ).toEqual(["party-a", "party-b"]);
    // A bare link restores the party saved last.
    expect(readSession("host", "", "", storage)).toEqual(sessionB);
  });

  it("returns null for a party or code that has no matching session", () => {
    const storage = new MemoryStorage();
    saveSession("host", sessionA, storage);

    expect(readSession("host", "", "party-b", storage)).toBeNull();
    expect(readSession("host", "CCCCCC", "", storage)).toBeNull();
    // The unrelated saved session survives both mismatches.
    expect(readSession("host", "", "party-a", storage)).toEqual(sessionA);
    expect(readSession("host", "AAAAAA", "", storage)).toEqual(sessionA);
  });

  it("removes only the given party and keeps other parties and roles", () => {
    const storage = new MemoryStorage({
      [legacyKey]: JSON.stringify(sessionA),
    });
    saveSession("host", sessionB, storage);
    saveSession("player", sessionA, storage);

    forgetSavedSession("host", "party-a", storage);

    expect(readSession("host", "", "party-a", storage)).toBeNull();
    expect(
      savedSessions("host", storage).map((session) => session.partyId),
    ).toEqual(["party-b"]);
    // The legacy entry belonged to the cleared party and is gone.
    expect(storage.getItem(legacyKey)).toBeNull();
    // The other party and the other role keep their sessions.
    expect(readSession("host", "", "party-b", storage)).toEqual(sessionB);
    expect(readSession("player", "", "party-a", storage)).toEqual(sessionA);
  });

  it("keeps roles isolated", () => {
    const storage = new MemoryStorage();
    saveSession("host", sessionA, storage);

    expect(readSession("player", "", "party-a", storage)).toBeNull();
    expect(readSession("player", "", "", storage)).toBeNull();
  });

  it("reopens a saved session when the last hint is stale", () => {
    const storage = new MemoryStorage();
    saveSession("host", sessionA, storage);
    saveSession("host", sessionB, storage);

    // A hint pointing at a party that no longer has a session must not
    // hide the remaining ones.
    storage.setItem(lastKey, "party-gone");
    expect(readSession("host", "", "", storage)).toEqual(sessionA);

    // A missing hint behaves the same, deterministically by party id.
    storage.removeItem(lastKey);
    expect(readSession("host", "", "", storage)).toEqual(sessionA);
  });

  it("keeps both tokens when a save interleaves with another party's save", () => {
    // A second tab saves party B while the first tab's save of party A is
    // mid-write. Independent keys mean neither write can erase the other.
    class RacingStorage extends MemoryStorage {
      private fired = false;

      override setItem(key: string, value: string): void {
        super.setItem(key, value);
        if (!this.fired && key === keyA) {
          this.fired = true;
          saveSession("host", sessionB, this);
        }
      }
    }

    const storage = new RacingStorage();
    saveSession("host", sessionA, storage);

    expect(readSession("host", "", "party-a", storage)).toEqual(sessionA);
    expect(readSession("host", "", "party-b", storage)).toEqual(sessionB);
  });

  it("keeps a party's save when a delete of another party interleaves", () => {
    // Party A is deleted while party B's save is mid-write. B must survive.
    class RacingStorage extends MemoryStorage {
      private fired = false;

      override setItem(key: string, value: string): void {
        super.setItem(key, value);
        if (!this.fired && key === keyB) {
          this.fired = true;
          forgetSavedSession("host", "party-a", this);
        }
      }
    }

    const storage = new RacingStorage();
    saveSession("host", sessionA, storage);
    saveSession("host", sessionB, storage);

    expect(readSession("host", "", "party-b", storage)).toEqual(sessionB);
    expect(readSession("host", "", "party-a", storage)).toBeNull();
  });

  it("keeps another party's save when it interleaves with a delete", () => {
    // Party B is saved while party A's delete is mid-operation. B must
    // survive and A must stay deleted.
    class RacingStorage extends MemoryStorage {
      private fired = false;

      override removeItem(key: string): void {
        super.removeItem(key);
        if (!this.fired && key === keyA) {
          this.fired = true;
          saveSession("host", sessionB, this);
        }
      }
    }

    const storage = new RacingStorage();
    saveSession("host", sessionA, storage);
    saveSession("host", sessionB, storage);
    forgetSavedSession("host", "party-a", storage);

    expect(readSession("host", "", "party-a", storage)).toBeNull();
    expect(readSession("host", "", "party-b", storage)).toEqual(sessionB);
  });
});

describe("migration of the older storage formats", () => {
  it("restores a legacy session for bare, matching and coded links", () => {
    const storage = new MemoryStorage({
      [legacyKey]: JSON.stringify(sessionA),
    });

    expect(readSession("host", "", "", storage)).toEqual(sessionA);
    expect(readSession("host", "", "party-a", storage)).toEqual(sessionA);
    expect(readSession("host", "AAAAAA", "", storage)).toEqual(sessionA);
    expect(readSession("host", "", "party-b", storage)).toBeNull();
  });

  it("keeps the legacy session as a read fallback until the party is saved again", () => {
    const storage = new MemoryStorage({
      [legacyKey]: JSON.stringify(sessionA),
    });

    expect(readSession("host", "", "party-a", storage)).toEqual(sessionA);
    // The legacy key is never migrated away by a read; it stays a fallback.
    expect(storage.getItem(legacyKey)).not.toBeNull();
    expect(
      savedSessions("host", storage).map((session) => session.partyId),
    ).toEqual(["party-a"]);

    // Saving the same party writes its own key and drops the redundant copy.
    saveSession("host", sessionA, storage);
    expect(storage.getItem(legacyKey)).toBeNull();
    expect(readSession("host", "", "party-a", storage)).toEqual(sessionA);
  });

  it("keeps a legacy session reachable when another party is requested", () => {
    const storage = new MemoryStorage({
      [legacyKey]: JSON.stringify(sessionA),
    });

    expect(readSession("host", "", "party-b", storage)).toBeNull();
    // The legacy session is never lost: it is still restorable afterwards.
    expect(readSession("host", "", "party-a", storage)).toEqual(sessionA);
  });

  it("ignores malformed legacy data", () => {
    const storage = new MemoryStorage({
      [legacyKey]: "{not json",
    });
    expect(readSession("host", "", "", storage)).toBeNull();
  });

  it("prefers a valid session at the destination over the legacy fallback", () => {
    const newerA: RoleSession = {
      partyId: "party-a",
      joinCode: "AAAAAA",
      token: "token-newer",
    };
    const storage = new MemoryStorage({
      [legacyKey]: JSON.stringify(sessionA),
      [keyA]: JSON.stringify(newerA),
    });

    expect(readSession("host", "", "party-a", storage)).toEqual(newerA);
    // The shadowed legacy copy stays until the party is explicitly cleared.
    expect(storage.getItem(legacyKey)).not.toBeNull();
    forgetSavedSession("host", "party-a", storage);
    expect(storage.getItem(legacyKey)).toBeNull();
    expect(readSession("host", "", "party-a", storage)).toBeNull();
  });

  it("falls back to the legacy session when the destination is corrupt", () => {
    const storage = new MemoryStorage({
      [legacyKey]: JSON.stringify(sessionA),
      [keyA]: "{corrupt",
    });

    expect(readSession("host", "", "party-a", storage)).toEqual(sessionA);
    // No write happens, so the legacy token is never at risk.
    expect(storage.getItem(legacyKey)).not.toBeNull();
  });

  it("falls back to the legacy session when the destination holds another party", () => {
    const storage = new MemoryStorage({
      [legacyKey]: JSON.stringify(sessionA),
      [keyA]: JSON.stringify(sessionB),
    });

    expect(readSession("host", "", "party-a", storage)).toEqual(sessionA);
    expect(readSession("host", "", "party-b", storage)).toBeNull();
    expect(storage.getItem(legacyKey)).not.toBeNull();
  });

  it("never overwrites a newer same-party session saved during a legacy read", () => {
    const newerA: RoleSession = {
      partyId: "party-a",
      joinCode: "AAAAAA",
      token: "token-newer",
    };
    // Another tab saves a newer session for the legacy party while a read
    // checks the destination key. A check-then-write migration would write
    // the stale legacy session over it; the read-fallback design never
    // writes during a read, so the newer session survives.
    class RacingStorage extends MemoryStorage {
      private fired = false;

      constructor() {
        super({ [legacyKey]: JSON.stringify(sessionA) });
      }

      override getItem(key: string): string | null {
        const value = super.getItem(key);
        if (!this.fired && key === keyA) {
          this.fired = true;
          saveSession("host", newerA, this);
        }
        return value;
      }
    }

    const storage = new RacingStorage();
    readSession("host", "", "party-a", storage);

    expect(readSession("host", "", "party-a", storage)).toEqual(newerA);
  });

  it("uses the per-party keys when the legacy entry is corrupt", () => {
    const storage = new MemoryStorage({
      [legacyKey]: "not json",
    });
    saveSession("host", sessionA, storage);

    expect(readSession("host", "", "party-a", storage)).toEqual(sessionA);
    expect(readSession("host", "", "", storage)).toEqual(sessionA);
  });

  it("still uses the per-party store when only a legacy entry is corrupt", () => {
    const storage = new MemoryStorage();
    saveSession("host", sessionA, storage);
    storage.setItem(legacyKey, "not json");

    expect(readSession("host", "", "", storage)).toEqual(sessionA);
    expect(readSession("host", "", "party-a", storage)).toEqual(sessionA);
  });
});

describe("blocked storage", () => {
  class BrokenStorage extends MemoryStorage {
    override getItem(): string | null {
      throw new Error("storage blocked");
    }
    override setItem(): void {
      throw new Error("storage blocked");
    }
    override removeItem(): void {
      throw new Error("storage blocked");
    }
  }

  it("reads as no session and writes without throwing", () => {
    const storage = new BrokenStorage();
    expect(() => saveSession("host", sessionA, storage)).not.toThrow();
    expect(readSession("host", "", "party-a", storage)).toBeNull();
    expect(readSession("host", "", "", storage)).toBeNull();
    expect(savedSessions("host", storage)).toEqual([]);
    expect(() => forgetSavedSession("host", "party-a", storage)).not.toThrow();
  });

  it("treats a throwing localStorage property as no storage", () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "localStorage",
    );
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("storage blocked for this site");
      },
    });
    try {
      expect(readSession("host")).toBeNull();
      expect(savedSessions("host")).toEqual([]);
      expect(() => saveSession("host", sessionA)).not.toThrow();
      expect(() => forgetSavedSession("host", "party-a")).not.toThrow();
    } finally {
      if (descriptor) {
        Object.defineProperty(globalThis, "localStorage", descriptor);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  });
});

describe("site-wide session removal events", () => {
  const event = (
    key: string | null,
    newValue: string | null,
    oldValue: string | null,
  ) => ({ key, newValue, oldValue });

  it("clears the active session when another tab removes its key", () => {
    const storage = new MemoryStorage();
    saveSession("host", sessionA, storage);
    storage.removeItem(keyA);
    expect(
      sessionAfterStorageChange(
        "host",
        sessionA,
        event(keyA, null, "{}"),
        storage,
      ),
    ).toBeNull();

    const otherStorage = new MemoryStorage();
    saveSession("host", sessionB, otherStorage);
    expect(
      sessionAfterStorageChange(
        "host",
        sessionA,
        event(keyB, null, "{}"),
        otherStorage,
      ),
    ).toBeUndefined();
  });

  it("clears a matching legacy fallback and all site data", () => {
    const storage = new MemoryStorage({
      [legacyKey]: JSON.stringify(sessionA),
      [keyB]: JSON.stringify(sessionB),
    });
    storage.removeItem(legacyKey);
    expect(
      sessionAfterStorageChange(
        "host",
        sessionA,
        event(legacyKey, null, JSON.stringify(sessionA)),
        storage,
      ),
    ).toBeNull();

    const otherStorage = new MemoryStorage({
      [legacyKey]: JSON.stringify(sessionB),
    });
    expect(
      sessionAfterStorageChange(
        "host",
        sessionA,
        event(legacyKey, null, JSON.stringify(sessionB)),
        otherStorage,
      ),
    ).toBeUndefined();

    const cleared = new MemoryStorage({
      [keyA]: JSON.stringify(sessionA),
    });
    cleared.clear();
    expect(
      sessionAfterStorageChange(
        "host",
        sessionA,
        event(null, null, null),
        cleared,
      ),
    ).toBeNull();
  });

  it("adopts a newer same-party save instead of clearing the tab", () => {
    const storage = new MemoryStorage({
      [legacyKey]: JSON.stringify(sessionA),
    });
    saveSession("host", sessionA, storage);
    expect(storage.getItem(legacyKey)).toBeNull();
    expect(
      sessionAfterStorageChange(
        "host",
        sessionA,
        event(legacyKey, null, JSON.stringify(sessionA)),
        storage,
      ),
    ).toEqual(sessionA);

    const newerA = { ...sessionA, token: "token-newer" };
    saveSession("host", newerA, storage);
    expect(
      sessionAfterStorageChange(
        "host",
        sessionA,
        event(legacyKey, null, JSON.stringify(sessionA)),
        storage,
      ),
    ).toEqual(newerA);
    expect(
      sessionAfterStorageChange(
        "host",
        sessionA,
        event(keyA, JSON.stringify(newerA), JSON.stringify(sessionA)),
        storage,
      ),
    ).toEqual(newerA);

    storage.removeItem(keyA);
    saveSession("host", newerA, storage);
    expect(
      sessionAfterStorageChange(
        "host",
        sessionA,
        event(keyA, null, JSON.stringify(sessionA)),
        storage,
      ),
    ).toEqual(newerA);

    const clearedWhileSaved = new MemoryStorage({
      [keyA]: JSON.stringify(sessionA),
    });
    expect(
      sessionAfterStorageChange(
        "host",
        sessionA,
        event(null, null, null),
        clearedWhileSaved,
      ),
    ).toEqual(sessionA);
  });

  it("ignores saves and updates to another value", () => {
    expect(
      sessionAfterStorageChange(
        "host",
        sessionA,
        event(keyA, "{}", null),
        new MemoryStorage(),
      ),
    ).toBeUndefined();
    expect(
      sessionAfterStorageChange(
        "host",
        sessionA,
        event(legacyKey, "{}", null),
        new MemoryStorage(),
      ),
    ).toBeUndefined();
  });
});
