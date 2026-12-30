import type { MissionPackVersion } from "@nyarsborsen/shared";
import { describe, expect, it } from "vitest";
import {
  missionPackKey,
  settingsPackChoices,
  toggleSettingsPackSelection,
} from "../src/content-selection.js";

const packs: MissionPackVersion[] = [
  {
    packId: "klassisk",
    version: 1,
    name: "Klassisk",
    missions: [{ id: "applause", content: "Applådera." }],
  },
  {
    packId: "klassisk",
    version: 2,
    name: "Klassisk",
    missions: [{ id: "applause", content: "Applådera varmt." }],
  },
  {
    packId: "vinter",
    version: 1,
    name: "Vinter",
    missions: [{ id: "snö", content: "Berätta om snö." }],
  },
];

describe("party mission-pack selection", () => {
  it("shows the latest pack version plus an older selected version", () => {
    expect(
      settingsPackChoices(packs, ["klassisk@1"]).map(missionPackKey),
    ).toEqual(["klassisk@2", "klassisk@1", "vinter@1"]);
  });

  it("replaces another version of the same pack when toggled on", () => {
    expect(
      toggleSettingsPackSelection(
        ["klassisk@1", "vinter@1"],
        packs,
        "klassisk@2",
        true,
      ),
    ).toEqual(["vinter@1", "klassisk@2"]);
    expect(
      toggleSettingsPackSelection(
        ["klassisk@1", "vinter@1"],
        packs,
        "klassisk@1",
        false,
      ),
    ).toEqual(["vinter@1"]);
  });
});
