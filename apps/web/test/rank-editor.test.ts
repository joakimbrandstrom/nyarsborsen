import { DEFAULT_MARKET_RULES, validateMarketRules } from "@nyarsborsen/shared";
import { describe, expect, it } from "vitest";
import {
  unplaceParticipant,
  buildGameOutcomes,
  createRankEditorState,
  describeEditorImpact,
  hasMissingLastPlaceChoice,
  moveParticipantRank,
  parseCustomImpactBps,
  placeParticipantNext,
  rankOutcomesForCount,
  setParticipantCustom,
  setParticipantLastPlace,
  setParticipantLastPlaceChoice,
  setParticipantOutcome,
} from "../src/rank-editor.js";

const companies = [
  { id: "flinga" },
  { id: "polaris" },
  { id: "gnista" },
  { id: "isprismorna" },
];

const penaltyRules = validateMarketRules({
  ...DEFAULT_MARKET_RULES,
  lastPlacePenalty: true,
});

describe("ranked activity results editor state", () => {
  it("supports partial rankings, shared positions and explicit unranked participants without inferring last place", () => {
    let state = createRankEditorState();
    state = setParticipantOutcome(state, "flinga", "first");
    state = setParticipantOutcome(state, "polaris", "first");
    state = setParticipantOutcome(state, "gnista", "third");

    expect(buildGameOutcomes(companies, state, DEFAULT_MARKET_RULES)).toEqual([
      { companyId: "flinga", outcome: "first" },
      { companyId: "polaris", outcome: "first" },
      { companyId: "gnista", outcome: "third" },
    ]);

    state = placeParticipantNext(state, "isprismorna", companies.length);
    expect(state.outcomes.isprismorna).toBe("second");
    expect(rankOutcomesForCount(3)).toEqual(["first", "second", "third"]);
    expect(rankOutcomesForCount(12)).toHaveLength(10);
  });

  it("moves and removes ranked participants while keeping explicit last-place choices separate", () => {
    let state = createRankEditorState();
    state = setParticipantOutcome(state, "flinga", "first");
    state = setParticipantLastPlace(state, "flinga", true);
    state = setParticipantLastPlaceChoice(state, "flinga", "penalty");
    expect(hasMissingLastPlaceChoice(companies, state, penaltyRules)).toBe(
      false,
    );

    state = moveParticipantRank(state, "flinga", 1, companies.length);
    expect(state.outcomes.flinga).toBe("second");
    expect(state.lastPlace.flinga).toBe(true);
    expect(state.lastPlaceChoices.flinga).toBe("penalty");
    expect(buildGameOutcomes(companies, state, penaltyRules)[0]).toEqual({
      companyId: "flinga",
      outcome: "second",
      lastPlace: true,
      lastPlaceChoice: "penalty",
    });

    state = setParticipantOutcome(state, "flinga", "custom");
    expect(state.lastPlace.flinga).toBe(false);
    expect(state.lastPlaceChoices.flinga).toBe("");
    state = setParticipantCustom(state, "flinga", "12,5");
    expect(buildGameOutcomes(companies, state, penaltyRules)).toEqual([
      { companyId: "flinga", outcome: "custom", impactBps: 1_250 },
    ]);

    state = unplaceParticipant(state, "flinga");
    expect(state.outcomes.flinga).toBe("");
  });

  it("requires an explicit last-place impact choice and validates custom percentages", () => {
    let state = createRankEditorState();
    state = setParticipantOutcome(state, "flinga", "third");
    state = setParticipantLastPlace(state, "flinga", true);
    expect(hasMissingLastPlaceChoice(companies, state, penaltyRules)).toBe(
      true,
    );
    expect(buildGameOutcomes(companies, state, penaltyRules)[0]).toMatchObject({
      outcome: "third",
      lastPlace: true,
    });
    state = setParticipantLastPlace(state, "flinga", false);
    expect(state.lastPlaceChoices.flinga).toBe("");
    expect(hasMissingLastPlaceChoice(companies, state, penaltyRules)).toBe(
      false,
    );

    expect(parseCustomImpactBps("12.5", DEFAULT_MARKET_RULES)).toBe(1_250);
    expect(parseCustomImpactBps("-10,25", DEFAULT_MARKET_RULES)).toBe(-1_025);
    expect(parseCustomImpactBps("50.01", DEFAULT_MARKET_RULES)).toBeNull();
    expect(parseCustomImpactBps("", DEFAULT_MARKET_RULES)).toBeNull();
    expect(parseCustomImpactBps("abc", DEFAULT_MARKET_RULES)).toBeNull();

    state = setParticipantOutcome(state, "flinga", "custom");
    expect(() =>
      buildGameOutcomes(companies, state, DEFAULT_MARKET_RULES),
    ).toThrow("Ange en giltig egen ändring i procent.");
  });

  it("resets explicit last-place flags and choices when a participant is unplaced", () => {
    let state = createRankEditorState();
    state = setParticipantOutcome(state, "flinga", "fourth");
    state = setParticipantLastPlace(state, "flinga", true);
    state = setParticipantLastPlaceChoice(state, "flinga", "penalty");
    expect(state.lastPlace.flinga).toBe(true);
    expect(state.lastPlaceChoices.flinga).toBe("penalty");

    state = unplaceParticipant(state, "flinga");
    expect(state.outcomes.flinga).toBe("");
    expect(state.lastPlace.flinga).toBe(false);
    expect(state.lastPlaceChoices.flinga).toBe("");
    expect(hasMissingLastPlaceChoice(companies, state, penaltyRules)).toBe(
      false,
    );
    expect(buildGameOutcomes(companies, state, penaltyRules)).toEqual([]);
  });

  it("clamps rank moves to the roster size and describes configured versus scaled impacts inline", () => {
    let state = createRankEditorState();
    state = setParticipantOutcome(state, "flinga", "third");
    state = moveParticipantRank(state, "flinga", 1, 3);
    expect(state.outcomes.flinga).toBe("third");
    state = moveParticipantRank(state, "flinga", -1, 3);
    expect(state.outcomes.flinga).toBe("second");

    state = setParticipantOutcome(state, "polaris", "second");
    const cappedDown = moveParticipantRank(state, "polaris", 1, 2);
    expect(cappedDown.outcomes.polaris).toBe("second");
    expect(cappedDown).toBe(state);
    state = setParticipantOutcome(state, "flinga", "first");
    const cappedUp = moveParticipantRank(state, "flinga", -1, 2);
    expect(cappedUp.outcomes.flinga).toBe("first");
    expect(cappedUp).toBe(state);

    expect(
      describeEditorImpact("first", false, "", DEFAULT_MARKET_RULES, "normal"),
    ).toBe("Förstaplats · +20,00 % → +10,00 %");
    expect(
      describeEditorImpact("third", true, "penalty", penaltyRules, "normal"),
    ).toBe("Tredjeplats · Sistaplatsavdrag valt · −10,00 % → −5,00 %");
    expect(
      describeEditorImpact("third", true, "rank", penaltyRules, "easy"),
    ).toBe("Tredjeplats · Placeringens kursverkan vald · +8,00 % → +2,00 %");
    expect(
      describeEditorImpact("custom", false, "", penaltyRules, "easy"),
    ).toBe("Egen ändring – exakt procent, påverkas inte av svårighetsgraden");
    expect(
      describeEditorImpact("", false, "", DEFAULT_MARKET_RULES, "normal"),
    ).toBe("Ej placerad – ingen kursändring");
  });
});
