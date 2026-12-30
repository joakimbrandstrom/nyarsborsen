import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const readSource = (relativePath: string) =>
  readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");

// Regression markers for the removed TV Spotify Jam panel (issue #83). Only
// specific reintroduction signals are matched so unrelated copy stays free.
const TV_MUSIC_REINTRODUCED = /MusicPanel|music-qr|tv-music/;

describe("TV dashboard has no Spotify Jam panel (issue #83)", () => {
  it("keeps the TV view free of music panel code and reserved styles", () => {
    const tvSource = readSource("../src/tv.tsx");
    const tvStyles = readSource("../src/tv.css");
    expect(tvSource).not.toMatch(TV_MUSIC_REINTRODUCED);
    expect(tvStyles).not.toMatch(TV_MUSIC_REINTRODUCED);
  });

  it("still exposes the Jam join link in the player view", () => {
    const lobbySource = readSource("../src/lobby.tsx");
    expect(lobbySource).toContain("player-music-panel");
    expect(lobbySource).toContain("music-join-link");
    expect(lobbySource).toContain("playerMusic.invitationUrl");
  });
});
