export interface TvPreferences {
  sound: boolean;
  motion: boolean;
}

export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const TV_PREFERENCES_KEY = "nyarsborsen.tv.preferences";

export const DEFAULT_TV_PREFERENCES: TvPreferences = {
  sound: false,
  motion: true,
};

// Sound is opt-in so a TV browser never starts making noise on its own.
// Motion follows the operating system's reduced-motion preference until the
// party explicitly chooses otherwise. Both preferences stay on the TV device
// and need no party schema or server state.
export function parseTvPreferences(
  raw: string | null,
  systemReducedMotion = false,
): TvPreferences {
  const fallback: TvPreferences = {
    sound: DEFAULT_TV_PREFERENCES.sound,
    motion: systemReducedMotion ? false : DEFAULT_TV_PREFERENCES.motion,
  };
  if (!raw || !raw.trim()) return fallback;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fallback;
  }
  if (!parsed || typeof parsed !== "object") return fallback;
  const record = parsed as Record<string, unknown>;
  return {
    sound: typeof record.sound === "boolean" ? record.sound : fallback.sound,
    motion:
      typeof record.motion === "boolean" ? record.motion : fallback.motion,
  };
}

function resolveStorage(storage?: PreferenceStorage): PreferenceStorage | null {
  if (storage) return storage;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readTvPreferences(
  storage?: PreferenceStorage,
  systemReducedMotion = false,
): TvPreferences {
  const resolved = resolveStorage(storage);
  if (!resolved) return parseTvPreferences(null, systemReducedMotion);
  try {
    return parseTvPreferences(
      resolved.getItem(TV_PREFERENCES_KEY),
      systemReducedMotion,
    );
  } catch {
    return parseTvPreferences(null, systemReducedMotion);
  }
}

export function readStoredTvMotion(
  storage?: PreferenceStorage,
): boolean | undefined {
  const resolved = resolveStorage(storage);
  if (!resolved) return undefined;
  try {
    const raw = resolved.getItem(TV_PREFERENCES_KEY);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return undefined;
    const motion = (parsed as Record<string, unknown>).motion;
    return typeof motion === "boolean" ? motion : undefined;
  } catch {
    return undefined;
  }
}

export function writeTvPreferences(
  storage: PreferenceStorage | undefined,
  preferences: TvPreferences,
): boolean {
  const resolved = resolveStorage(storage);
  if (!resolved) return false;
  try {
    resolved.setItem(TV_PREFERENCES_KEY, JSON.stringify(preferences));
    return true;
  } catch {
    return false;
  }
}

// Persist only the control the party changed. In particular, toggling sound
// must not freeze the operating system's current motion default into storage.
export function writeTvPreference(
  storage: PreferenceStorage | undefined,
  key: keyof TvPreferences,
  value: boolean,
): boolean {
  const resolved = resolveStorage(storage);
  if (!resolved) return false;
  try {
    let existing: Record<string, unknown> = {};
    const raw = resolved.getItem(TV_PREFERENCES_KEY);
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          existing = parsed as Record<string, unknown>;
        }
      } catch {
        // Replace corrupt storage with just the preference being changed.
      }
    }
    resolved.setItem(
      TV_PREFERENCES_KEY,
      JSON.stringify({ ...existing, [key]: value }),
    );
    return true;
  } catch {
    return false;
  }
}

export function toggleTvPreference(
  preferences: TvPreferences,
  key: keyof TvPreferences,
): TvPreferences {
  return { ...preferences, [key]: !preferences[key] };
}

export function tvPreferenceLabels(preferences: TvPreferences): {
  sound: string;
  motion: string;
} {
  return {
    sound: preferences.sound ? "Ljud på" : "Ljud av",
    motion: preferences.motion ? "Rörelse på" : "Rörelse av",
  };
}
