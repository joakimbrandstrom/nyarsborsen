import { describe, expect, it } from "vitest";
import {
  isShareholderMeetingChallengeId,
  isShareholderMeetingChoice,
  SHAREHOLDER_MEETING_CHALLENGE_IDS,
  SHAREHOLDER_MEETING_CHALLENGE_TEMPLATES,
  shareholderMeetingChallenge,
  shareholderMeetingChoiceLabel,
  shareholderMeetingStateLabel,
} from "../src/index.js";

describe("shareholder meeting templates and labels", () => {
  it("exposes only unique, safe, voluntary and alcohol-free challenge templates", () => {
    expect(new Set(SHAREHOLDER_MEETING_CHALLENGE_IDS).size).toBe(
      SHAREHOLDER_MEETING_CHALLENGE_IDS.length,
    );
    for (const template of SHAREHOLDER_MEETING_CHALLENGE_TEMPLATES) {
      expect(template.title.length).toBeGreaterThan(3);
      expect(template.description.length).toBeGreaterThan(20);
      expect(template.description.toLowerCase()).toMatch(/frivill/);
      expect(template.description.toLowerCase()).toMatch(/alkohol/);
      expect(template.description.toLowerCase()).not.toMatch(
        /måste dricka|kräver alkohol/,
      );
    }
    expect(SHAREHOLDER_MEETING_CHALLENGE_TEMPLATES.map((t) => t.id)).toEqual([
      "allsang",
      "fragasport",
      "sallskapsspel",
      "nyarslofte",
    ]);
    expect(shareholderMeetingChallenge("allsang").id).toBe("allsang");
    expect(isShareholderMeetingChallengeId("allsang")).toBe(true);
    expect(isShareholderMeetingChallengeId("unknown")).toBe(false);
    expect(() => shareholderMeetingChallenge("unknown" as "allsang")).toThrow(
      RangeError,
    );
  });

  it("uses Swedish labels for choices and meeting states", () => {
    expect(shareholderMeetingChoiceLabel("yes")).toBe("Ja");
    expect(shareholderMeetingChoiceLabel("no")).toBe("Nej");
    expect(shareholderMeetingChoiceLabel("abstain")).toBe("Avstår");
    expect(shareholderMeetingStateLabel("open")).toBe("Röstning pågår");
    expect(shareholderMeetingStateLabel("closed")).toBe("Avslutad");
    expect(shareholderMeetingStateLabel("cancelled")).toBe("Avbruten");
    expect(shareholderMeetingStateLabel("declined")).toBe(
      "Avböjd utan påföljd",
    );
    expect(isShareholderMeetingChoice("yes")).toBe(true);
    expect(isShareholderMeetingChoice("maybe")).toBe(false);
  });
});
