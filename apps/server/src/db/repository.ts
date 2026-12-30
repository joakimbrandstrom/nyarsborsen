import type { DatabaseSync } from "node:sqlite";

export type PartyState = "lobby" | "open" | "halted" | "closed" | "archived";

export type PartyRecord = {
  id: string;
  joinCode: string;
  name: string;
  state: PartyState;
  rosterLocked: boolean;
  rulesJson: string;
  settingsJson: string;
  templateId: string | null;
  templateVersion: number | null;
  publicBaseUrl: string | null;
  revision: number;
  createdAt: string;
  closedAt: string | null;
};

export type ParticipantRecord = {
  id: string;
  name: string;
  joinedAt: string;
};

export type CompanyRecord = {
  id: string;
  ownerId: string;
  name: string;
  initialQuote: number;
  quote: number;
  quoteRevision: number;
};

export type SessionRecord = {
  partyId: string;
  createdAt: string;
} & (
  | { role: "player"; participantId: string }
  | { role: "host" | "tv"; participantId: null }
);

export interface PartyRepository {
  getParty(): PartyRecord | undefined;
  getParticipant(id: string): ParticipantRecord | undefined;
  getCompany(id: string): CompanyRecord | undefined;
  listParticipants(): ParticipantRecord[];
  listCompanies(): CompanyRecord[];
  getSession(tokenHash: string): SessionRecord | undefined;
}

export interface Repository {
  findPartyByJoinCode(joinCode: string): PartyRecord | undefined;
  forParty(partyId: string): PartyRepository;
}

type PartyRow = Omit<PartyRecord, "rosterLocked"> & { rosterLocked: 0 | 1 };

function toPartyRecord(row: PartyRow | undefined): PartyRecord | undefined {
  return row && { ...row, rosterLocked: row.rosterLocked === 1 };
}

export function createRepository(db: DatabaseSync): Repository {
  const partyFields = `
    id, join_code AS joinCode, name, state, roster_locked AS rosterLocked,
    rules_json AS rulesJson, settings_json AS settingsJson,
    template_id AS templateId, template_version AS templateVersion,
    public_base_url AS publicBaseUrl, revision,
    created_at AS createdAt, closed_at AS closedAt
  `;
  const participantFields = "id, name, joined_at AS joinedAt";
  const companyFields = `
    id, owner_id AS ownerId, name, initial_quote AS initialQuote, quote,
    quote_revision AS quoteRevision
  `;

  const partyByCode = db.prepare(
    `SELECT ${partyFields} FROM parties WHERE join_code = ?`,
  );
  const partyById = db.prepare(
    `SELECT ${partyFields} FROM parties WHERE id = ?`,
  );
  const participantById = db.prepare(
    `SELECT ${participantFields} FROM participants WHERE party_id = ? AND id = ?`,
  );
  const companyById = db.prepare(
    `SELECT ${companyFields} FROM companies WHERE party_id = ? AND id = ?`,
  );
  const participantList = db.prepare(
    `SELECT ${participantFields} FROM participants WHERE party_id = ? ORDER BY joined_at, rowid`,
  );
  const companyList = db.prepare(
    `SELECT ${companyFields} FROM companies WHERE party_id = ? ORDER BY name_key, id`,
  );
  const sessionByHash = db.prepare(`
    SELECT party_id AS partyId, role, participant_id AS participantId, created_at AS createdAt
    FROM sessions
    WHERE party_id = ? AND token_hash = ?
  `);

  return {
    findPartyByJoinCode(joinCode) {
      return toPartyRecord(partyByCode.get(joinCode) as PartyRow | undefined);
    },
    forParty(partyId) {
      return {
        getParty() {
          return toPartyRecord(partyById.get(partyId) as PartyRow | undefined);
        },
        getParticipant(id) {
          return participantById.get(partyId, id) as
            ParticipantRecord | undefined;
        },
        getCompany(id) {
          return companyById.get(partyId, id) as CompanyRecord | undefined;
        },
        listParticipants() {
          return participantList.all(partyId) as ParticipantRecord[];
        },
        listCompanies() {
          return companyList.all(partyId) as CompanyRecord[];
        },
        getSession(tokenHash) {
          return sessionByHash.get(partyId, tokenHash) as
            SessionRecord | undefined;
        },
      };
    },
  };
}
