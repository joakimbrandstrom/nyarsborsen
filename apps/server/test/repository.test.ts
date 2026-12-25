import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/database.js";
import { createRepository } from "../src/db/repository.js";
import {
  fixtureCompanyId,
  fixtureParticipantId,
  fixtureParties,
  fixtureTime,
  seedFixtures,
} from "./fixtures.js";

describe("party repository", () => {
  let db: ReturnType<typeof openDatabase>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    seedFixtures(db);
  });

  afterEach(() => {
    db.close();
  });

  it("finds parties and resolves overlapping IDs within their own party", () => {
    const repository = createRepository(db);

    for (const party of Object.values(fixtureParties)) {
      const scoped = repository.forParty(party.id);
      expect(repository.findPartyByJoinCode(party.joinCode)).toEqual(
        scoped.getParty(),
      );
      expect(scoped.getParty()).toMatchObject({
        id: party.id,
        name: party.name,
        state: "lobby",
        rosterLocked: false,
      });
      const participant = {
        id: fixtureParticipantId,
        name: party.participantName,
        joinedAt: fixtureTime,
      };
      const company = {
        id: fixtureCompanyId,
        ownerId: fixtureParticipantId,
        name: party.companyName,
        initialQuote: 10_000,
        quote: 10_000,
        quoteRevision: 0,
      };
      expect(scoped.getParticipant(fixtureParticipantId)).toEqual(participant);
      expect(scoped.getCompany(fixtureCompanyId)).toEqual(company);
      expect(scoped.listParticipants()).toEqual([participant]);
      expect(scoped.listCompanies()).toEqual([company]);
    }

    expect(repository.findPartyByJoinCode("unknown")).toBeUndefined();
    const absent = repository.forParty("missing-party");
    expect(absent.getParty()).toBeUndefined();
    expect(absent.getCompany(fixtureCompanyId)).toBeUndefined();
    expect(absent.getParticipant(fixtureParticipantId)).toBeUndefined();
    expect(absent.listCompanies()).toEqual([]);
    expect(absent.listParticipants()).toEqual([]);
  });

  it("returns only sessions in the requested party without their token hashes", () => {
    const repository = createRepository(db);
    const { winter, midnight } = fixtureParties;
    const scoped = repository.forParty(winter.id);

    expect(scoped.getSession(winter.sessionHash)).toEqual({
      partyId: winter.id,
      role: "player",
      participantId: fixtureParticipantId,
      createdAt: fixtureTime,
    });
    expect(scoped.getSession(midnight.sessionHash)).toBeUndefined();
  });
});
