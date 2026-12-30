import { describe, expect, it } from "vitest";
import {
  DEFAULT_MISSION_PACK,
  DEFAULT_MARKET_RULES,
  validateMissionPackExport,
  validateMissionPackInput,
  validatePartySettings,
  validateTemplateExport,
  validateTemplateInput,
} from "../src/index.js";

const validPack = {
  packId: "klassisk",
  version: 1,
  name: "Klassisk nyårspack",
  missions: [
    {
      id: "applause",
      content:
        "Föreslå en applåd för någon som gjort något omtänksamt i kväll.",
    },
  ],
};

const validPackDraft = {
  packId: validPack.packId,
  name: validPack.name,
  missions: validPack.missions,
};

const validTemplate = {
  templateId: "vinterklassiker",
  version: 1,
  name: "Vinterklassikern",
  description: "En trygg grund för kvällens börs.",
  marketRules: DEFAULT_MARKET_RULES,
  settings: { missionPacks: [{ packId: "klassisk", version: 1 }] },
  missionPacks: [validPack],
};

const validTemplateDraft = {
  templateId: validTemplate.templateId,
  name: validTemplate.name,
  description: validTemplate.description,
  marketRules: validTemplate.marketRules,
  settings: validTemplate.settings,
  missionPacks: validTemplate.missionPacks,
};

describe("reusable content validation", () => {
  it("normalizes a valid mission pack and rejects missing fields", () => {
    expect(validateMissionPackInput(validPackDraft)).toEqual({
      packId: "klassisk",
      name: "Klassisk nyårspack",
      missions: validPack.missions,
    });
    expect(() =>
      validateMissionPackInput({ ...validPackDraft, extra: true }),
    ).toThrow(RangeError);
    expect(() =>
      validateMissionPackExport({ ...validPack, version: 0 }),
    ).toThrow(RangeError);
  });

  it("rejects mission states, private participant fields and malformed missions", () => {
    for (const badMission of [
      { ...validPack.missions[0], state: "approved" },
      { ...validPack.missions[0], participantId: "participant" },
      { ...validPack.missions[0], id: "Not A Slug" },
      { ...validPack.missions[0], content: " " },
      { ...validPack.missions[0], content: "x".repeat(501) },
      { ...validPack.missions[0], content: "Rad\nbrytning" },
    ]) {
      expect(() =>
        validateMissionPackInput({ ...validPackDraft, missions: [badMission] }),
      ).toThrow(RangeError);
    }
    expect(() =>
      validateMissionPackInput({ ...validPackDraft, missions: [] }),
    ).toThrow(RangeError);
    expect(() =>
      validateMissionPackInput({
        ...validPackDraft,
        missions: [validPack.missions[0], validPack.missions[0]],
      }),
    ).toThrow(RangeError);
    expect(() =>
      validateMissionPackInput({
        ...validPackDraft,
        missions: undefined,
      }),
    ).toThrow(RangeError);
  });

  it("preserves optional event and dividend settings in templates", () => {
    const marketRules = {
      ...DEFAULT_MARKET_RULES,
      dividendsEnabled: true,
      optionalEvents: {
        insider: true,
        press_conference: true,
        duel: false,
        alliance: true,
        general_meeting: true,
      },
    };
    expect(
      validateTemplateInput({ ...validTemplateDraft, marketRules }).marketRules,
    ).toEqual(marketRules);
  });

  it("keeps legacy template rules with four optional event keys compatible", () => {
    const marketRules = {
      ...DEFAULT_MARKET_RULES,
      optionalEvents: {
        insider: true,
        press_conference: false,
        duel: true,
        alliance: false,
      },
    };
    expect(
      validateTemplateInput({ ...validTemplateDraft, marketRules }).marketRules
        .optionalEvents,
    ).toEqual({
      insider: true,
      press_conference: false,
      duel: true,
      alliance: false,
      general_meeting: false,
    });
    expect(
      validateTemplateExport({ ...validTemplate, marketRules }).marketRules
        .optionalEvents.general_meeting,
    ).toBe(false);
  });

  it("rejects invalid event bounds and mismatched template content", () => {
    const invalidRules = [
      { ...DEFAULT_MARKET_RULES, floor: DEFAULT_MARKET_RULES.initialQuote + 1 },
      { ...DEFAULT_MARKET_RULES, minImpactBps: 100 },
      { ...DEFAULT_MARKET_RULES, maxImpactBps: -1 },
      { ...DEFAULT_MARKET_RULES, maxImpactBps: 10_001 },
      { ...DEFAULT_MARKET_RULES, dividendsEnabled: 1 },
      { ...DEFAULT_MARKET_RULES, optionalEvents: true },
      {
        ...DEFAULT_MARKET_RULES,
        optionalEvents: {
          insider: true,
          press_conference: true,
          duel: true,
        },
      },
      {
        ...DEFAULT_MARKET_RULES,
        maxImpactBps: 2_000,
        impacts: { ...DEFAULT_MARKET_RULES.impacts, first: 2_001 },
      },
      { ...DEFAULT_MARKET_RULES, extra: true },
    ];
    for (const marketRules of invalidRules) {
      expect(() =>
        validateTemplateInput({ ...validTemplateDraft, marketRules }),
      ).toThrow(RangeError);
    }
    expect(() =>
      validateTemplateInput({
        ...validTemplate,
        settings: { missionPacks: [{ packId: "klassisk", version: 2 }] },
      }),
    ).toThrow(RangeError);
    expect(() =>
      validateTemplateInput({
        ...validTemplate,
        missionPacks: [
          {
            ...validPack,
            missions: [
              validPack.missions[0],
              { id: "state", content: "x", state: "assigned" },
            ],
          },
        ],
      }),
    ).toThrow(RangeError);
    expect(() =>
      validateTemplateInput({ ...validTemplateDraft, partyId: "party" }),
    ).toThrow(RangeError);
  });

  it("accepts settings only with existing pack references and validates exports", () => {
    expect(validatePartySettings(validTemplate.settings)).toEqual(
      validTemplate.settings,
    );
    expect(() => validatePartySettings({ missionPacks: [] })).toThrow(
      RangeError,
    );
    expect(() =>
      validatePartySettings({
        missionPacks: [
          { packId: "klassisk", version: 1 },
          { packId: "klassisk", version: 2 },
        ],
      }),
    ).toThrow(RangeError);
    expect(validateTemplateExport(validTemplate)).toEqual(validTemplate);
    expect(() =>
      validateTemplateExport({ ...validTemplate, version: undefined }),
    ).toThrow(RangeError);
    expect(validateMissionPackExport(DEFAULT_MISSION_PACK)).toEqual(
      DEFAULT_MISSION_PACK,
    );
  });
});
