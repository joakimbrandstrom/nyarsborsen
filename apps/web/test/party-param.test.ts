import { expect, it } from "vitest";
import { partyParamFrom } from "../src/party-param.js";

it("trims the party query parameter and treats blank values as absent", () => {
  expect(partyParamFrom("?party=%20party-1%20&code=ABCDEF")).toBe("party-1");
  expect(partyParamFrom("?party=%20%20")).toBe("");
  expect(partyParamFrom("")).toBe("");
});
