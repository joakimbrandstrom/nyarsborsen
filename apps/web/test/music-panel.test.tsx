import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  MUSIC_JOIN_LABEL,
  MUSIC_QR_ALT,
  musicPanelModel,
} from "../src/music-panel-data.js";
import { MusicPanel } from "../src/music-panel.js";

const invitationUrl =
  "https://open.spotify.com/socialsession/0123456789abcdef?si=fixture";
const replacementUrl =
  "https://open.spotify.com/socialsession/fedcba9876543210";

describe("Spotify Jam TV panel", () => {
  it("builds labeled QR props distinct from the Nyårsbörsen join QR", () => {
    expect(musicPanelModel("party/one", null)).toBeNull();
    expect(musicPanelModel("party/one", { invitationUrl: " " })).toBeNull();
    const model = musicPanelModel("party/one", { invitationUrl });
    expect(model).toEqual({
      title: MUSIC_JOIN_LABEL,
      qrSrc: `/api/parties/party%2Fone/music-qr?u=${encodeURIComponent(invitationUrl)}`,
      qrAlt: MUSIC_QR_ALT,
      invitationUrl,
    });
    expect(
      musicPanelModel("party/one", { invitationUrl: replacementUrl })?.qrSrc,
    ).not.toBe(model?.qrSrc);
  });

  it("renders a scannable QR image labeled for joining Spotify Jam", () => {
    const html = renderToStaticMarkup(
      createElement(MusicPanel, {
        partyId: "party/one",
        music: { invitationUrl },
      }),
    );
    expect(html).toContain("Gå med i Spotify Jam");
    expect(html).toContain(
      `src="/api/parties/party%2Fone/music-qr?u=${encodeURIComponent(invitationUrl)}"`,
    );
    expect(html).toContain(`alt="${MUSIC_QR_ALT}"`);
    expect(html).toContain('width="240"');
    expect(html).toContain('height="240"');
    expect(html).toContain("tv-music-panel");
    expect(html).not.toContain("join-qr");
    expect(html).not.toContain("Gå med i börsen");
  });

  it("renders nothing when the host has not enabled a Jam invitation", () => {
    expect(
      renderToStaticMarkup(
        createElement(MusicPanel, { partyId: "party-one", music: null }),
      ),
    ).toBe("");
    expect(
      renderToStaticMarkup(
        createElement(MusicPanel, {
          partyId: "party-one",
          music: { invitationUrl: "" },
        }),
      ),
    ).toBe("");
  });
});
