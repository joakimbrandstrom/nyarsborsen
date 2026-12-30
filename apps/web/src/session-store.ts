export type Role = "host" | "player";
export type RoleSession = {
  partyId: string;
  joinCode: string;
  token: string;
};

// Each party gets its own storage key ("nyarsborsen.<role>.<partyId>"), so
// saving or clearing one party never reads or rewrites another party's
// token: concurrent tabs and delete/save interleavings cannot erase
// unrelated sessions. "nyarsborsen.<role>.last" only records which party was
// saved last for bare links; it is a hint, never the token of record, and a
// stale or missing hint falls back to another saved session.
//
// The released single-session format "nyarsborsen.<role>" is kept as a
// separate read fallback: it is never rewritten or migrated into the
// per-party key, because localStorage lacks atomic compare-and-set and a
// check-then-write migration could overwrite a newer same-party session
// from another tab. The fallback is removed only when the same party is
// saved again or explicitly cleared. A corrupt or unwritable store is
// treated as empty so the other formats and the rest of the store stay
// usable.
const rolePrefix = (role: Role) => `nyarsborsen.${role}.`;
const partyKey = (role: Role, partyId: string) =>
  `${rolePrefix(role)}${partyId}`;
const lastKey = (role: Role) => `${rolePrefix(role)}last`;
const legacyKey = (role: Role) => `nyarsborsen.${role}`;

// Resolving the default storage happens inside a guard: accessing the
// localStorage property itself throws in some browsers when storage is
// blocked for the site.
function resolveStorage(storage?: Storage): Storage | null {
  if (storage) return storage;
  try {
    return localStorage;
  } catch {
    return null;
  }
}

function isSession(value: unknown): value is RoleSession {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as RoleSession).partyId === "string" &&
    typeof (value as RoleSession).joinCode === "string" &&
    typeof (value as RoleSession).token === "string" &&
    (value as RoleSession).partyId.length > 0
  );
}

function parseSession(
  raw: string | null,
  partyId?: string,
): RoleSession | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isSession(parsed)) return null;
    if (partyId !== undefined && parsed.partyId !== partyId) return null;
    return parsed;
  } catch {
    // Corrupt JSON is treated as empty, never as a fatal storage error.
    return null;
  }
}

function readPartySession(
  role: Role,
  storage: Storage,
  partyId: string,
): RoleSession | null {
  let raw: string | null;
  try {
    raw = storage.getItem(partyKey(role, partyId));
  } catch {
    return null;
  }
  return parseSession(raw, partyId);
}

function readLegacy(role: Role, storage: Storage): RoleSession | null {
  let raw: string | null;
  try {
    raw = storage.getItem(legacyKey(role));
  } catch {
    return null;
  }
  return parseSession(raw);
}

function listPartyIds(role: Role, storage: Storage): string[] {
  const prefix = rolePrefix(role);
  const ids: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (!key?.startsWith(prefix)) continue;
    const partyId = key.slice(prefix.length);
    // "last" holds a bare party id, not a session; parseSession would
    // reject it anyway, the name is skipped explicitly for clarity.
    if (!partyId || partyId === "last") continue;
    ids.push(partyId);
  }
  return ids;
}

function readAllPartySessions(role: Role, storage: Storage): RoleSession[] {
  const sessions: RoleSession[] = [];
  for (const partyId of listPartyIds(role, storage)) {
    const session = readPartySession(role, storage, partyId);
    if (session) sessions.push(session);
  }
  return sessions;
}

/**
 * Drops a corrupt legacy entry so it stops shadowing nothing. A valid legacy
 * session is never rewritten or removed here: localStorage has no atomic
 * compare-and-set, so a check-then-write migration could overwrite a newer
 * same-party session written by another tab. Instead the legacy key stays a
 * separate read fallback that concurrent saves can never clobber; it is
 * removed only when the same party is saved again or explicitly cleared.
 */
function discardCorruptLegacy(role: Role, storage: Storage): void {
  try {
    const raw = storage.getItem(legacyKey(role));
    if (raw && !parseSession(raw)) storage.removeItem(legacyKey(role));
  } catch {
    // Blocked storage: nothing to clean up.
  }
}

function matches(session: RoleSession, code: string, partyId: string): boolean {
  return (
    (!code || session.joinCode === code) &&
    (!partyId || session.partyId === partyId)
  );
}

/**
 * Resolves a storage change from another tab for the active session.
 * Returns undefined when the event is unrelated. A candidate removal
 * re-reads the store: null means the party has no saved session and should
 * be cleared; a session means another tab saved or replaced it. A write to
 * this party's own key is also returned so the caller can adopt a newer
 * token or join code.
 */
export function sessionAfterStorageChange(
  role: Role,
  session: RoleSession,
  event: Pick<StorageEvent, "key" | "newValue" | "oldValue">,
  storage?: Storage,
): RoleSession | null | undefined {
  if (event.key === null) {
    return event.newValue === null
      ? readSession(role, "", session.partyId, storage)
      : undefined;
  }
  if (event.key === partyKey(role, session.partyId)) {
    if (event.newValue !== null) {
      return parseSession(event.newValue, session.partyId) ?? undefined;
    }
    return readSession(role, "", session.partyId, storage);
  }
  if (event.key !== legacyKey(role)) return undefined;
  if (event.newValue !== null) {
    const saved = parseSession(event.newValue);
    return saved?.partyId === session.partyId ? saved : undefined;
  }
  if (parseSession(event.oldValue)?.partyId !== session.partyId) {
    return undefined;
  }
  return readSession(role, "", session.partyId, storage);
}

function readSavedSessions(role: Role, store: Storage): RoleSession[] {
  try {
    return readAllPartySessions(role, store);
  } catch {
    return [];
  }
}

function readPartyOrLegacy(
  role: Role,
  store: Storage,
  code: string,
  partyId: string,
): RoleSession | null {
  const saved = readPartySession(role, store, partyId);
  if (saved && matches(saved, code, partyId)) return saved;
  const legacy = readLegacy(role, store);
  return legacy && matches(legacy, code, partyId) ? legacy : null;
}

function findByCode(
  role: Role,
  store: Storage,
  code: string,
  sessions: RoleSession[],
): RoleSession | null {
  for (const session of sessions) {
    if (matches(session, code, "")) return session;
  }
  const legacy = readLegacy(role, store);
  return legacy && matches(legacy, code, "") ? legacy : null;
}

function readLastSaved(role: Role, store: Storage): RoleSession | null {
  try {
    const last = store.getItem(lastKey(role));
    return last ? readPartySession(role, store, last) : null;
  } catch {
    return null;
  }
}

function firstByPartyId(sessions: RoleSession[]): RoleSession | null {
  return (
    [...sessions].sort((a, b) => a.partyId.localeCompare(b.partyId))[0] ?? null
  );
}

/**
 * Restores a saved session. A party parameter restores only that party from
 * its own key; a code parameter only a matching join code; with neither, the
 * party saved last is restored. A stale or missing last hint falls back to
 * the first remaining saved party, then the legacy session. Blocked or
 * unreadable storage yields null instead of throwing.
 */
export function readSession(
  role: Role,
  code = "",
  partyId = "",
  storage?: Storage,
): RoleSession | null {
  const store = resolveStorage(storage);
  if (!store) return null;
  discardCorruptLegacy(role, store);

  if (partyId) return readPartyOrLegacy(role, store, code, partyId);

  const sessions = readSavedSessions(role, store);
  if (code) return findByCode(role, store, code, sessions);

  // A stale or missing last hint still reopens a saved party deterministically.
  return (
    readLastSaved(role, store) ??
    firstByPartyId(sessions) ??
    readLegacy(role, store)
  );
}

/**
 * Lists the saved sessions for the role, legacy fallback included. Each
 * party is read from its own key, so an unrelated corrupt key is skipped.
 */
export function savedSessions(role: Role, storage?: Storage): RoleSession[] {
  const store = resolveStorage(storage);
  if (!store) return [];
  try {
    const sessions = readAllPartySessions(role, store);
    const legacy = readLegacy(role, store);
    if (legacy && !sessions.some((item) => item.partyId === legacy.partyId)) {
      sessions.push(legacy);
    }
    return sessions;
  } catch {
    return [];
  }
}

/**
 * Persists a session under its own party key. The write touches no other
 * party's key, so concurrent saves from different tabs cannot erase each
 * other. The last-saved pointer is updated afterwards; it is only a hint.
 */
export function saveSession(
  role: Role,
  session: RoleSession,
  storage?: Storage,
): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(partyKey(role, session.partyId), JSON.stringify(session));
    store.setItem(lastKey(role), session.partyId);
    try {
      const legacy = readLegacy(role, store);
      if (legacy?.partyId === session.partyId) {
        store.removeItem(legacyKey(role));
      }
    } catch {
      // A stale legacy copy is harmless next to the fresh per-party key.
    }
  } catch {
    // The session still works until the user reloads.
  }
}

/**
 * Removes only the given party's own key. Every other party key is left
 * untouched, so a delete racing a save of another party cannot erase it. The
 * last-saved hint moves to a remaining party when it pointed at the removed
 * one.
 */
export function forgetSavedSession(
  role: Role,
  partyId: string,
  storage?: Storage,
): void {
  if (!partyId) return;
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.removeItem(partyKey(role, partyId));
    try {
      if (store.getItem(lastKey(role)) === partyId) {
        const remaining = listPartyIds(role, store)
          .filter((id) => id !== partyId)
          .sort((a, b) => a.localeCompare(b));
        const next = remaining[0];
        if (next) store.setItem(lastKey(role), next);
        else store.removeItem(lastKey(role));
      }
    } catch {
      // A stale hint falls back to enumeration on read.
    }
    try {
      const legacy = readLegacy(role, store);
      if (legacy?.partyId === partyId) {
        store.removeItem(legacyKey(role));
      }
    } catch {
      // The other parties remain reachable through their own keys.
    }
  } catch {
    // Blocked storage persists nothing, so there is nothing to clear.
  }
}
