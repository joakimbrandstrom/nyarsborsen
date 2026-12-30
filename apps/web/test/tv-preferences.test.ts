import { describe, expect, it } from "vitest";
import {
  parseTvPreferences,
  readStoredTvMotion,
  readTvPreferences,
  toggleTvPreference,
  TV_PREFERENCES_KEY,
  tvPreferenceLabels,
  writeTvPreference,
  writeTvPreferences,
  type PreferenceStorage,
} from "../src/tv-preferences.js";

class MemoryStorage implements PreferenceStorage {
  readonly entries = new Map<string, string>();

  getItem(key: string): string | null {
    return this.entries.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.entries.set(key, value);
  }
}

const unavailableStorage: PreferenceStorage = {
  getItem() {
    throw new Error("storage blocked");
  },
  setItem() {
    throw new Error("storage blocked");
  },
};

describe("TV presentation preferences", () => {
  it("defaults sound off and follows the system reduced-motion setting", () => {
    expect(parseTvPreferences(null)).toEqual({ sound: false, motion: true });
    expect(parseTvPreferences(null, true)).toEqual({
      sound: false,
      motion: false,
    });
    expect(readTvPreferences(new MemoryStorage())).toEqual({
      sound: false,
      motion: true,
    });
    expect(readTvPreferences(new MemoryStorage(), true)).toEqual({
      sound: false,
      motion: false,
    });
  });

  it("ignores corrupt values and keeps valid partial preferences", () => {
    expect(parseTvPreferences("{")).toEqual({ sound: false, motion: true });
    expect(parseTvPreferences("null")).toEqual({ sound: false, motion: true });
    expect(parseTvPreferences(JSON.stringify("sound"))).toEqual({
      sound: false,
      motion: true,
    });
    expect(parseTvPreferences('{"sound":true,"motion":"yes"}')).toEqual({
      sound: true,
      motion: true,
    });
    expect(parseTvPreferences('{"motion":false}', true)).toEqual({
      sound: false,
      motion: false,
    });
    expect(parseTvPreferences('{"sound":true}', true)).toEqual({
      sound: true,
      motion: false,
    });
  });

  it("persists an explicit TV choice on the device across reads", () => {
    const storage = new MemoryStorage();
    const preferences = { sound: true, motion: false };
    expect(writeTvPreferences(storage, preferences)).toBe(true);
    expect(storage.getItem(TV_PREFERENCES_KEY)).toBe(
      JSON.stringify(preferences),
    );
    expect(readTvPreferences(storage)).toEqual(preferences);
    // An explicit choice on the TV wins over the operating system default.
    expect(readTvPreferences(storage, true)).toEqual(preferences);
    expect(readStoredTvMotion(storage)).toBe(false);
  });

  it("reads a stored motion choice separately from sound", () => {
    const storage = new MemoryStorage();
    expect(readStoredTvMotion(storage)).toBeUndefined();
    storage.setItem(TV_PREFERENCES_KEY, '{"sound":true}');
    expect(readStoredTvMotion(storage)).toBeUndefined();
    storage.setItem(TV_PREFERENCES_KEY, '{"motion":true}');
    expect(readStoredTvMotion(storage)).toBe(true);
    storage.setItem(TV_PREFERENCES_KEY, "not json");
    expect(readStoredTvMotion(storage)).toBeUndefined();
  });

  it("persists only the toggled key so sound does not freeze the OS motion default", () => {
    const storage = new MemoryStorage();
    const toggledSound = toggleTvPreference(
      { sound: false, motion: true },
      "sound",
    );
    expect(writeTvPreference(storage, "sound", toggledSound.sound)).toBe(true);
    expect(storage.getItem(TV_PREFERENCES_KEY)).toBe('{"sound":true}');
    expect(readStoredTvMotion(storage)).toBeUndefined();
    expect(readTvPreferences(storage, true)).toEqual({
      sound: true,
      motion: false,
    });

    expect(writeTvPreference(storage, "motion", false)).toBe(true);
    expect(storage.getItem(TV_PREFERENCES_KEY)).toBe(
      '{"sound":true,"motion":false}',
    );
    // Changing sound again preserves the explicit motion choice.
    expect(writeTvPreference(storage, "sound", false)).toBe(true);
    expect(readStoredTvMotion(storage)).toBe(false);
    expect(readTvPreferences(storage, false)).toEqual({
      sound: false,
      motion: false,
    });

    storage.setItem(TV_PREFERENCES_KEY, "corrupt");
    expect(writeTvPreference(storage, "motion", true)).toBe(true);
    expect(storage.getItem(TV_PREFERENCES_KEY)).toBe('{"motion":true}');
  });

  it("stays usable when local storage is blocked", () => {
    expect(readTvPreferences(unavailableStorage, true)).toEqual({
      sound: false,
      motion: false,
    });
    expect(readStoredTvMotion(unavailableStorage)).toBeUndefined();
    expect(
      writeTvPreferences(unavailableStorage, { sound: true, motion: false }),
    ).toBe(false);
    expect(writeTvPreference(unavailableStorage, "sound", true)).toBe(false);
  });

  it("toggles a single preference and labels controls in Swedish", () => {
    const initial = { sound: false, motion: true };
    const sound = toggleTvPreference(initial, "sound");
    expect(sound).toEqual({ sound: true, motion: true });
    expect(initial).toEqual({ sound: false, motion: true });
    const motion = toggleTvPreference(sound, "motion");
    expect(motion).toEqual({ sound: true, motion: false });

    expect(tvPreferenceLabels(initial)).toEqual({
      sound: "Ljud av",
      motion: "Rörelse på",
    });
    expect(tvPreferenceLabels(motion)).toEqual({
      sound: "Ljud på",
      motion: "Rörelse av",
    });
  });
});
