import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../src/db/database.js";

export const fixtureTime = "2026-12-31T17:00:00.000Z";
export const fixtureParticipantId = "participant";
export const fixtureCompanyId = "company";

export const fixtureParties = {
  winter: {
    id: "fixture-winter",
    joinCode: "WINTER",
    name: "Vinterbörsen",
    participantName: "Snöflingan",
    companyName: "Snöflinga AB",
    sessionHash: "fixture-winter-session",
  },
  midnight: {
    id: "fixture-midnight",
    joinCode: "TWELVE",
    name: "Midnattsbörsen",
    participantName: "Gnistret",
    companyName: "Gnista AB",
    sessionHash: "fixture-midnight-session",
  },
} as const;

export function seedFixtures(db: DatabaseSync): void {
  const party = db.prepare(
    "INSERT INTO parties (id, join_code, name, created_at) VALUES (?, ?, ?, ?)",
  );
  const participant = db.prepare(
    "INSERT INTO participants (party_id, id, name, name_key, joined_at) VALUES (?, ?, ?, ?, ?)",
  );
  const company = db.prepare(`
    INSERT INTO companies (party_id, id, owner_id, name, name_key, initial_quote, quote)
    VALUES (?, ?, ?, ?, ?, 10000, 10000)
  `);
  const cash = db.prepare(`
    INSERT INTO cash_entries (party_id, participant_id, id, kind, delta, created_at)
    VALUES (?, ?, 'fixture-starting-cash', 'starting_cash', 1000000, ?)
  `);
  const price = db.prepare(`
    INSERT INTO price_points (party_id, company_id, revision, quote, created_at)
    VALUES (?, ?, 0, 10000, ?)
  `);
  const session = db.prepare(`
    INSERT INTO sessions (token_hash, party_id, role, participant_id, created_at)
    VALUES (?, ?, 'player', ?, ?)
  `);

  transaction(db, () => {
    for (const fixture of Object.values(fixtureParties)) {
      party.run(fixture.id, fixture.joinCode, fixture.name, fixtureTime);
      participant.run(
        fixture.id,
        fixtureParticipantId,
        fixture.participantName,
        fixture.participantName.toLowerCase(),
        fixtureTime,
      );
      company.run(
        fixture.id,
        fixtureCompanyId,
        fixtureParticipantId,
        fixture.companyName,
        fixture.companyName.toLowerCase(),
      );
      cash.run(fixture.id, fixtureParticipantId, fixtureTime);
      price.run(fixture.id, fixtureCompanyId, fixtureTime);
      session.run(
        fixture.sessionHash,
        fixture.id,
        fixtureParticipantId,
        fixtureTime,
      );
    }
  });
}
