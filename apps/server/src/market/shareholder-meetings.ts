import {
  isShareholderMeetingChallengeId,
  isShareholderMeetingChoice,
  shareholderMeetingChallenge,
  type HostShareholderMeeting,
  type PlayerShareholderMeeting,
  type PublicShareholderMeeting,
  type ShareholderMeetingChoice,
  type ShareholderMeetingOutcome,
  type ShareholderMeetingResult,
  type ShareholderMeetingState,
  type ShareholderMeetingVote,
  type ShareholderMeetingVoteReceipt,
} from "@nyarsborsen/shared";
import type { MarketNews } from "@nyarsborsen/shared/live";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.js";
import { LobbyError } from "../lobby/errors.js";
import { requireFields, requireName } from "../lobby/validation.js";
import { readMarketRules } from "./rules.js";
import { requireMarketKey } from "./status.js";

type PartyRow = {
  state: string;
  revision: number;
  rulesJson: string;
};

type MeetingRow = {
  id: string;
  companyId: string;
  companyName: string;
  ownerId: string;
  challengeTemplateId: string;
  title: string;
  description: string;
  state: ShareholderMeetingState;
  eligibleCount: number;
  revision: number;
  launchReason: string;
  launchKey: string;
  launchRequestJson: string;
  createdAt: string;
  finalizedAt: string | null;
  finalizedRevision: number | null;
  finalizeAction: "closed" | "cancelled" | "declined" | null;
  finalizeKey: string | null;
  finalizeRequestJson: string | null;
  finalizeReason: string | null;
  resultJson: string | null;
  outcomeNote: string | null;
  outcomeRevision: number | null;
  outcomeKey: string | null;
  outcomeRecordedAt: string | null;
};

const meetingSelect = `
  m.id, m.company_id AS companyId, c.name AS companyName,
  c.owner_id AS ownerId,
  m.challenge_template_id AS challengeTemplateId,
  m.title, m.description, m.state,
  (SELECT COUNT(*) FROM shareholder_meeting_holders h
    WHERE h.party_id = m.party_id AND h.meeting_id = m.id) AS eligibleCount,
  m.revision, m.launch_reason AS launchReason,
  m.launch_key AS launchKey, m.launch_request_json AS launchRequestJson,
  m.created_at AS createdAt,
  m.finalized_at AS finalizedAt, m.finalized_revision AS finalizedRevision,
  m.finalize_action AS finalizeAction, m.finalize_key AS finalizeKey,
  m.finalize_request_json AS finalizeRequestJson,
  m.finalize_reason AS finalizeReason,
  m.result_json AS resultJson,
  m.outcome_note AS outcomeNote, m.outcome_revision AS outcomeRevision,
  m.outcome_key AS outcomeKey, m.outcome_recorded_at AS outcomeRecordedAt
`;

const meetingFrom = `
  shareholder_meetings m
  JOIN companies c
    ON c.party_id = m.party_id AND c.id = m.company_id
`;

function parseResult(row: MeetingRow): ShareholderMeetingResult | null {
  if (row.state !== "closed" || !row.resultJson) return null;
  const parsed: unknown = JSON.parse(row.resultJson);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid stored shareholder meeting result");
  }
  const result = parsed as Record<string, unknown>;
  const keys = ["yes", "no", "abstain", "totalVotes", "eligibleCount"] as const;
  if (
    !keys.every(
      (key) =>
        typeof result[key] === "number" &&
        Number.isSafeInteger(result[key]) &&
        (result[key] as number) >= 0,
    ) ||
    typeof result.approved !== "boolean"
  ) {
    throw new Error("Invalid stored shareholder meeting result");
  }
  return {
    yes: result.yes as number,
    no: result.no as number,
    abstain: result.abstain as number,
    totalVotes: result.totalVotes as number,
    eligibleCount: result.eligibleCount as number,
    approved: result.approved,
  };
}

function parseOutcome(row: MeetingRow): ShareholderMeetingOutcome | null {
  if (
    row.outcomeNote === null ||
    row.outcomeRevision === null ||
    row.outcomeRecordedAt === null
  ) {
    return null;
  }
  return {
    note: row.outcomeNote,
    recordedAt: row.outcomeRecordedAt,
    revision: row.outcomeRevision,
  };
}

function projectPublic(row: MeetingRow): PublicShareholderMeeting {
  if (!isShareholderMeetingChallengeId(row.challengeTemplateId)) {
    throw new Error("Invalid stored shareholder meeting challenge template");
  }
  return {
    id: row.id,
    companyId: row.companyId,
    companyName: row.companyName,
    challengeTemplateId: row.challengeTemplateId,
    title: row.title,
    description: row.description,
    state: row.state,
    eligibleCount: row.eligibleCount,
    createdAt: row.createdAt,
    finalizedAt: row.finalizedAt,
    finalizedRevision: row.finalizedRevision,
    finalizeReason: row.finalizeReason,
    revision: row.revision,
    result: parseResult(row),
  };
}

export function createShareholderMeetingReader(db: DatabaseSync) {
  const meetingRows = db.prepare(`
    SELECT ${meetingSelect} FROM ${meetingFrom}
    WHERE m.party_id = ?
    ORDER BY (m.state = 'open') DESC, m.revision DESC, m.id DESC
    LIMIT 100
  `);
  const meetingById = db.prepare(`
    SELECT ${meetingSelect} FROM ${meetingFrom}
    WHERE m.party_id = ? AND m.id = ?
  `);
  const meetingNewsRows = db.prepare(`
    SELECT ${meetingSelect} FROM ${meetingFrom}
    WHERE m.party_id = ?
    ORDER BY (m.state = 'open') DESC, m.revision DESC, m.id DESC
    LIMIT 50
  `);
  const hostHolders = db.prepare(`
    SELECT h.meeting_id AS meetingId, h.participant_id AS participantId,
      p.name AS participantName, h.quantity
    FROM shareholder_meeting_holders h
    JOIN participants p
      ON p.party_id = h.party_id AND p.id = h.participant_id
    WHERE h.party_id = ?
    ORDER BY p.joined_at, p.id
  `);
  const hostHoldersForMeeting = db.prepare(`
    SELECT h.meeting_id AS meetingId, h.participant_id AS participantId,
      p.name AS participantName, h.quantity
    FROM shareholder_meeting_holders h
    JOIN participants p
      ON p.party_id = h.party_id AND p.id = h.participant_id
    WHERE h.party_id = ? AND h.meeting_id = ?
    ORDER BY p.joined_at, p.id
  `);
  const hostVoteCounts = db.prepare(`
    SELECT meeting_id AS meetingId, COUNT(*) AS count
    FROM shareholder_meeting_votes
    WHERE party_id = ?
    GROUP BY meeting_id
  `);
  const hostVoteCount = db.prepare(`
    SELECT COUNT(*) AS count
    FROM shareholder_meeting_votes
    WHERE party_id = ? AND meeting_id = ?
  `);
  const playerEligible = db.prepare(`
    SELECT meeting_id AS meetingId
    FROM shareholder_meeting_holders
    WHERE party_id = ? AND participant_id = ?
  `);
  const playerEligibleForMeeting = db.prepare(`
    SELECT 1
    FROM shareholder_meeting_holders
    WHERE party_id = ? AND meeting_id = ? AND participant_id = ?
  `);
  const playerVotes = db.prepare(`
    SELECT meeting_id AS meetingId, choice, created_at AS createdAt, revision
    FROM shareholder_meeting_votes
    WHERE party_id = ? AND participant_id = ?
  `);
  const playerVoteForMeeting = db.prepare(`
    SELECT choice, created_at AS createdAt, revision
    FROM shareholder_meeting_votes
    WHERE party_id = ? AND meeting_id = ? AND participant_id = ?
  `);

  type HolderRow = {
    meetingId: string;
    participantId: string;
    participantName: string;
    quantity: number;
  };
  type VoteRow = {
    meetingId: string;
    choice: string;
    createdAt: string;
    revision: number;
  };

  function projectHost(
    row: MeetingRow,
    holders: readonly HolderRow[],
    votesCast: number,
  ): HostShareholderMeeting {
    return {
      ...projectPublic(row),
      launchReason: row.launchReason,
      eligibleVoters: holders
        .filter((holder) => holder.meetingId === row.id)
        .map(({ participantId, participantName, quantity }) => ({
          participantId,
          participantName,
          quantity,
        })),
      votesCast,
      finalizeAction: row.finalizeAction,
      outcome: parseOutcome(row),
    };
  }

  function projectPlayer(
    row: MeetingRow,
    participantId: string,
    eligible: boolean,
    vote: ShareholderMeetingVote | null,
  ): PlayerShareholderMeeting {
    return {
      ...projectPublic(row),
      eligible,
      isOwner: row.ownerId === participantId,
      ownVote: vote,
    };
  }

  function parsePlayerVote(row: {
    choice: string;
    createdAt: string;
    revision: number;
  }): ShareholderMeetingVote {
    if (!isShareholderMeetingChoice(row.choice)) {
      throw new Error("Invalid stored shareholder meeting vote");
    }
    return {
      choice: row.choice,
      createdAt: row.createdAt,
      revision: row.revision,
    };
  }

  function hostOne(partyId: string, meetingId: string): HostShareholderMeeting {
    const row = meetingById.get(partyId, meetingId) as MeetingRow | undefined;
    if (!row) {
      throw new LobbyError(
        404,
        "meeting_missing",
        "Aktieägarstämman finns inte.",
      );
    }
    const holders = hostHoldersForMeeting.all(
      partyId,
      meetingId,
    ) as HolderRow[];
    const voteCount = (
      hostVoteCount.get(partyId, meetingId) as { count: number } | undefined
    )?.count;
    return projectHost(row, holders, voteCount ?? 0);
  }

  function playerOne(
    partyId: string,
    participantId: string,
    meetingId: string,
  ): PlayerShareholderMeeting {
    const row = meetingById.get(partyId, meetingId) as MeetingRow | undefined;
    if (!row) {
      throw new LobbyError(
        404,
        "meeting_missing",
        "Aktieägarstämman finns inte.",
      );
    }
    const eligible = Boolean(
      playerEligibleForMeeting.get(partyId, meetingId, participantId),
    );
    const voteRow = playerVoteForMeeting.get(
      partyId,
      meetingId,
      participantId,
    ) as { choice: string; createdAt: string; revision: number } | undefined;
    return projectPlayer(
      row,
      participantId,
      eligible,
      voteRow ? parsePlayerVote(voteRow) : null,
    );
  }

  return {
    public(partyId: string): PublicShareholderMeeting[] {
      return (meetingRows.all(partyId) as MeetingRow[]).map(projectPublic);
    },

    host(partyId: string): HostShareholderMeeting[] {
      const rows = meetingRows.all(partyId) as MeetingRow[];
      const holders = hostHolders.all(partyId) as HolderRow[];
      const counts = new Map(
        (
          hostVoteCounts.all(partyId) as {
            meetingId: string;
            count: number;
          }[]
        ).map(({ meetingId, count }) => [meetingId, count]),
      );
      return rows.map((row) =>
        projectHost(row, holders, counts.get(row.id) ?? 0),
      );
    },

    hostOne,

    player(partyId: string, participantId: string): PlayerShareholderMeeting[] {
      const rows = meetingRows.all(partyId) as MeetingRow[];
      const eligible = new Set(
        (
          playerEligible.all(partyId, participantId) as {
            meetingId: string;
          }[]
        ).map(({ meetingId }) => meetingId),
      );
      const votes = new Map(
        (playerVotes.all(partyId, participantId) as VoteRow[]).map((vote) => [
          vote.meetingId,
          parsePlayerVote(vote),
        ]),
      );
      return rows.map((row) =>
        projectPlayer(
          row,
          participantId,
          eligible.has(row.id),
          votes.get(row.id) ?? null,
        ),
      );
    },

    playerOne,

    news(partyId: string): MarketNews[] {
      const items: MarketNews[] = [];
      for (const row of meetingNewsRows.all(partyId) as MeetingRow[]) {
        items.push({
          id: `meeting-launch:${row.id}`,
          revision: row.revision,
          kind: "shareholder_meeting",
          reason: row.launchReason,
          createdAt: row.createdAt,
          changes: [],
        });
        if (
          row.finalizedAt !== null &&
          row.finalizedRevision !== null &&
          row.finalizeReason !== null
        ) {
          items.push({
            id: `meeting-final:${row.id}`,
            revision: row.finalizedRevision,
            kind: "shareholder_meeting",
            reason: row.finalizeReason,
            createdAt: row.finalizedAt,
            changes: [],
          });
        }
      }
      return items;
    },
  };
}

function invalidMeeting(message = "Aktieägarstämman är ogiltig."): never {
  throw new LobbyError(400, "invalid_general_meeting", message);
}

function requireCompanyId(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 128 ||
    /[\p{Cc}\p{Bidi_Control}]/u.test(value)
  ) {
    throw new LobbyError(
      400,
      "invalid_general_meeting",
      "Välj ett bolag för aktieägarstämman.",
    );
  }
  return value;
}

function requireChallengeTemplateId(value: unknown) {
  if (!isShareholderMeetingChallengeId(value)) {
    return invalidMeeting("Välj en giltig utmaningsmall.");
  }
  return value;
}

function requireChoice(value: unknown): ShareholderMeetingChoice {
  if (!isShareholderMeetingChoice(value)) {
    throw new LobbyError(400, "invalid_choice", "Välj Ja, Nej eller Avstår.");
  }
  return value;
}

function optionalRevision(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new LobbyError(
      400,
      "invalid_revision",
      "Börsläget är ogiltigt. Försök igen.",
    );
  }
  return value;
}

function optionalReason(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" && value.trim() === "") return undefined;
  return requireName(value, 240, "Anledningen");
}

function clip(value: string, limit: number): string {
  const normalized = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  return [...normalized].slice(0, limit).join("");
}

type CompanyRow = { id: string; name: string; ownerId: string };
type EligibleRow = {
  participantId: string;
  participantName: string;
  quantity: number;
};

export function createShareholderMeetings(db: DatabaseSync) {
  const reader = createShareholderMeetingReader(db);
  const partyById = db.prepare(`
    SELECT state, revision, rules_json AS rulesJson
    FROM parties WHERE id = ?
  `);
  const meetingById = db.prepare(`
    SELECT ${meetingSelect} FROM ${meetingFrom}
    WHERE m.party_id = ? AND m.id = ?
  `);
  const companyById = db.prepare(`
    SELECT id, name, owner_id AS ownerId
    FROM companies WHERE party_id = ? AND id = ?
  `);
  const eligibleHolders = db.prepare(`
    SELECT holding.participant_id AS participantId,
      participant.name AS participantName,
      holding.quantity
    FROM holdings AS holding
    JOIN participants AS participant
      ON participant.party_id = holding.party_id
      AND participant.id = holding.participant_id
    WHERE holding.party_id = ?
      AND holding.company_id = ?
      AND holding.quantity > 0
      AND holding.participant_id != ?
    ORDER BY participant.joined_at, participant.id
  `);
  const meetingByLaunchKey = db.prepare(`
    SELECT id, company_id AS companyId,
      challenge_template_id AS challengeTemplateId
    FROM shareholder_meetings
    WHERE party_id = ? AND launch_key = ?
  `);
  const existingVote = db.prepare(`
    SELECT choice, vote_key AS voteKey, request_json AS requestJson,
      revision, created_at AS createdAt
    FROM shareholder_meeting_votes
    WHERE party_id = ? AND meeting_id = ? AND participant_id = ?
  `);
  const eligibleVoter = db.prepare(`
    SELECT 1 FROM shareholder_meeting_holders
    WHERE party_id = ? AND meeting_id = ? AND participant_id = ?
  `);
  const voteCounts = db.prepare(`
    SELECT choice, COUNT(*) AS count
    FROM shareholder_meeting_votes
    WHERE party_id = ? AND meeting_id = ?
    GROUP BY choice
  `);

  function getParty(partyId: string): PartyRow {
    const party = partyById.get(partyId) as PartyRow | undefined;
    if (!party) {
      throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");
    }
    return party;
  }

  function getMeetingRow(partyId: string, meetingId: string): MeetingRow {
    const meeting = meetingById.get(partyId, meetingId) as
      MeetingRow | undefined;
    if (!meeting) {
      throw new LobbyError(
        404,
        "meeting_missing",
        "Aktieägarstämman finns inte.",
      );
    }
    return meeting;
  }

  function requireEnabled(party: PartyRow): void {
    if (!readMarketRules(party.rulesJson).optionalEvents.general_meeting) {
      throw new LobbyError(
        409,
        "general_meeting_disabled",
        "Aktieägarstämmor är avstängda för sällskapet.",
      );
    }
  }

  function requireActiveMarket(party: PartyRow): void {
    if (party.state === "closed" || party.state === "archived") {
      throw new LobbyError(
        409,
        "market_closed",
        "Börsen är stängd för aktieägarstämmor.",
      );
    }
    if (party.state !== "open" && party.state !== "halted") {
      throw new LobbyError(
        409,
        "market_inactive",
        "Börsen måste vara igång för aktieägarstämmor.",
      );
    }
  }

  return {
    list(partyId: string): HostShareholderMeeting[] {
      getParty(partyId);
      return reader.host(partyId);
    },

    launch(partyId: string, input: unknown): HostShareholderMeeting {
      const body = requireFields(input);
      const companyId = requireCompanyId(body.companyId);
      const challengeTemplateId = requireChallengeTemplateId(
        body.challengeTemplateId ?? body.templateId,
      );
      const key = requireMarketKey(body.idempotencyKey);
      const expectedRevision = optionalRevision(body.expectedRevision);
      const requestJson = JSON.stringify({ companyId, challengeTemplateId });

      return transaction(db, () => {
        const previous = meetingByLaunchKey.get(partyId, key) as
          | {
              id: string;
              companyId: string;
              challengeTemplateId: string;
            }
          | undefined;
        if (previous) {
          if (
            previous.companyId !== companyId ||
            previous.challengeTemplateId !== challengeTemplateId
          ) {
            throw new LobbyError(
              409,
              "request_conflict",
              "Bekräftelsekoden har redan använts för en annan stämma.",
            );
          }
          return reader.hostOne(partyId, previous.id);
        }

        const party = getParty(partyId);
        requireEnabled(party);
        requireActiveMarket(party);
        if (
          typeof expectedRevision === "number" &&
          party.revision !== expectedRevision
        ) {
          throw new LobbyError(
            409,
            "revision_conflict",
            "Börsläget har ändrats. Försök igen.",
          );
        }
        const company = companyById.get(partyId, companyId) as
          CompanyRow | undefined;
        if (!company) {
          throw new LobbyError(404, "company_missing", "Bolaget finns inte.");
        }
        const holders = eligibleHolders.all(
          partyId,
          companyId,
          company.ownerId,
        ) as EligibleRow[];
        if (holders.length < 2) {
          throw new LobbyError(
            409,
            "no_eligible_holders",
            "Minst två berättigade aktieägare med positiva innehav i bolaget krävs för en aktieägarstämma.",
          );
        }
        const template = shareholderMeetingChallenge(challengeTemplateId);
        const id = randomUUID();
        const revision = party.revision + 1;
        const createdAt = new Date().toISOString();
        const launchReason = clip(
          `Aktieägarstämma för ${company.name} har öppnats: ${template.title}.`,
          240,
        );
        db.prepare(
          `INSERT INTO shareholder_meetings (
             party_id, id, company_id, challenge_template_id, title, description,
             state, revision, launch_key, launch_request_json, launch_reason,
             created_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)`,
        ).run(
          partyId,
          id,
          companyId,
          challengeTemplateId,
          template.title,
          template.description,
          revision,
          key,
          requestJson,
          launchReason,
          createdAt,
        );
        const insertHolder = db.prepare(
          `INSERT INTO shareholder_meeting_holders (
             party_id, meeting_id, participant_id, quantity
           ) VALUES (?, ?, ?, ?)`,
        );
        for (const holder of holders) {
          insertHolder.run(partyId, id, holder.participantId, holder.quantity);
        }
        db.prepare("UPDATE parties SET revision = ? WHERE id = ?").run(
          revision,
          partyId,
        );
        return reader.hostOne(partyId, id);
      });
    },

    vote(
      partyId: string,
      meetingId: string,
      participantId: string,
      input: unknown,
    ): ShareholderMeetingVoteReceipt {
      const body = requireFields(input);
      const choice = requireChoice(body.choice);
      const key = requireMarketKey(body.idempotencyKey);
      const requestJson = JSON.stringify({ choice });

      return transaction(db, () => {
        const party = getParty(partyId);
        const meeting = getMeetingRow(partyId, meetingId);
        const previous = existingVote.get(partyId, meetingId, participantId) as
          | {
              choice: string;
              voteKey: string;
              requestJson: string;
              revision: number;
              createdAt: string;
            }
          | undefined;
        if (previous) {
          if (previous.voteKey !== key) {
            throw new LobbyError(
              409,
              "duplicate_vote",
              "Du har redan röstat i den här omröstningen.",
            );
          }
          if (previous.requestJson !== requestJson) {
            throw new LobbyError(
              409,
              "request_conflict",
              "Bekräftelsekoden har redan använts för en annan röst.",
            );
          }
          if (!isShareholderMeetingChoice(previous.choice)) {
            throw new Error("Invalid stored shareholder meeting vote");
          }
          return {
            meetingId,
            choice: previous.choice,
            revision: previous.revision,
            createdAt: previous.createdAt,
          };
        }

        requireEnabled(party);
        requireActiveMarket(party);
        if (meeting.state !== "open") {
          throw new LobbyError(
            409,
            "meeting_not_open",
            "Röstningen är inte öppen.",
          );
        }
        if (
          meeting.ownerId === participantId ||
          !eligibleVoter.get(partyId, meetingId, participantId)
        ) {
          throw new LobbyError(
            403,
            "not_eligible",
            "Endast berättigade aktieägare kan rösta.",
          );
        }
        const revision = party.revision + 1;
        const createdAt = new Date().toISOString();
        db.prepare(
          `INSERT INTO shareholder_meeting_votes (
             party_id, meeting_id, participant_id, choice, vote_key,
             request_json, revision, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          partyId,
          meetingId,
          participantId,
          choice,
          key,
          requestJson,
          revision,
          createdAt,
        );
        db.prepare("UPDATE parties SET revision = ? WHERE id = ?").run(
          revision,
          partyId,
        );
        return { meetingId, choice, revision, createdAt };
      });
    },

    decline(
      partyId: string,
      meetingId: string,
      participantId: string,
      input: unknown,
    ): PlayerShareholderMeeting {
      const body = requireFields(input);
      const key = requireMarketKey(body.idempotencyKey);
      const expectedRevision = optionalRevision(body.expectedRevision);
      const requestJson = JSON.stringify({ action: "declined" });

      return transaction(db, () => {
        const party = getParty(partyId);
        const meeting = getMeetingRow(partyId, meetingId);
        if (meeting.state !== "open") {
          if (meeting.finalizeKey === key) {
            if (
              meeting.finalizeAction !== "declined" ||
              meeting.finalizeRequestJson !== requestJson
            ) {
              throw new LobbyError(
                409,
                "request_conflict",
                "Bekräftelsekoden har redan använts.",
              );
            }
            return reader.playerOne(partyId, participantId, meetingId);
          }
          throw new LobbyError(
            409,
            "meeting_not_open",
            "Röstningen är inte öppen.",
          );
        }

        requireEnabled(party);
        requireActiveMarket(party);
        if (meeting.ownerId !== participantId) {
          throw new LobbyError(
            403,
            "not_owner",
            "Endast bolagets ägare kan avböja utmaningen.",
          );
        }
        if (
          typeof expectedRevision === "number" &&
          party.revision !== expectedRevision
        ) {
          throw new LobbyError(
            409,
            "revision_conflict",
            "Börsläget har ändrats. Försök igen.",
          );
        }
        const revision = party.revision + 1;
        const finalizedAt = new Date().toISOString();
        const reason = clip(
          `${meeting.companyName} avböjde utmaningen utan påföljd.`,
          240,
        );
        const result = db
          .prepare(
            `UPDATE shareholder_meetings SET
               state = 'declined', finalized_at = ?, finalized_revision = ?,
               finalize_action = 'declined', finalize_reason = ?,
               finalize_key = ?, finalize_request_json = ?
             WHERE party_id = ? AND id = ? AND state = 'open'`,
          )
          .run(
            finalizedAt,
            revision,
            reason,
            key,
            requestJson,
            partyId,
            meetingId,
          );
        if (result.changes !== 1) {
          throw new LobbyError(
            409,
            "meeting_not_open",
            "Röstningen är inte öppen.",
          );
        }
        db.prepare("UPDATE parties SET revision = ? WHERE id = ?").run(
          revision,
          partyId,
        );
        return reader.playerOne(partyId, participantId, meetingId);
      });
    },

    close(
      partyId: string,
      meetingId: string,
      input: unknown,
    ): HostShareholderMeeting {
      const body = requireFields(input);
      const key = requireMarketKey(body.idempotencyKey);
      const requestedReason = optionalReason(body.reason);
      const expectedRevision = optionalRevision(body.expectedRevision);
      const requestJson = JSON.stringify({
        action: "closed",
        reason: requestedReason ?? null,
      });

      return transaction(db, () => {
        const party = getParty(partyId);
        const meeting = getMeetingRow(partyId, meetingId);
        if (meeting.state !== "open") {
          if (meeting.finalizeKey === key) {
            if (
              meeting.finalizeAction !== "closed" ||
              meeting.finalizeRequestJson !== requestJson
            ) {
              throw new LobbyError(
                409,
                "request_conflict",
                "Bekräftelsekoden har redan använts.",
              );
            }
            return reader.hostOne(partyId, meetingId);
          }
          if (meeting.state === "closed") {
            throw new LobbyError(
              409,
              "meeting_already_closed",
              "Omröstningen är redan avslutad.",
            );
          }
          throw new LobbyError(
            409,
            "meeting_not_open",
            "Omröstningen är inte öppen.",
          );
        }

        requireEnabled(party);
        if (party.state === "archived") {
          throw new LobbyError(
            409,
            "party_archived",
            "Arkiverade sällskap kan inte ändras.",
          );
        }
        if (
          typeof expectedRevision === "number" &&
          party.revision !== expectedRevision
        ) {
          throw new LobbyError(
            409,
            "revision_conflict",
            "Börsläget har ändrats. Försök igen.",
          );
        }
        let yes = 0;
        let no = 0;
        let abstain = 0;
        for (const row of voteCounts.all(partyId, meetingId) as {
          choice: string;
          count: number;
        }[]) {
          if (row.choice === "yes") yes = row.count;
          else if (row.choice === "no") no = row.count;
          else if (row.choice === "abstain") abstain = row.count;
        }
        const result: ShareholderMeetingResult = {
          yes,
          no,
          abstain,
          totalVotes: yes + no + abstain,
          eligibleCount: meeting.eligibleCount,
          approved: yes > no,
        };
        const revision = party.revision + 1;
        const finalizedAt = new Date().toISOString();
        const reason =
          requestedReason ??
          clip(
            `Röstningen i ${meeting.companyName} är avslutad: ${yes} ja, ${no} nej, ${abstain} avstår.`,
            240,
          );
        const updated = db
          .prepare(
            `UPDATE shareholder_meetings SET
               state = 'closed', finalized_at = ?, finalized_revision = ?,
               finalize_action = 'closed', finalize_reason = ?,
               finalize_key = ?, finalize_request_json = ?, result_json = ?
             WHERE party_id = ? AND id = ? AND state = 'open'`,
          )
          .run(
            finalizedAt,
            revision,
            reason,
            key,
            requestJson,
            JSON.stringify(result),
            partyId,
            meetingId,
          );
        if (updated.changes !== 1) {
          throw new LobbyError(
            409,
            "meeting_not_open",
            "Omröstningen är inte öppen.",
          );
        }
        db.prepare("UPDATE parties SET revision = ? WHERE id = ?").run(
          revision,
          partyId,
        );
        return reader.hostOne(partyId, meetingId);
      });
    },

    cancel(
      partyId: string,
      meetingId: string,
      input: unknown,
    ): HostShareholderMeeting {
      const body = requireFields(input);
      const key = requireMarketKey(body.idempotencyKey);
      const requestedReason = optionalReason(body.reason);
      const expectedRevision = optionalRevision(body.expectedRevision);
      const requestJson = JSON.stringify({
        action: "cancelled",
        reason: requestedReason ?? null,
      });

      return transaction(db, () => {
        const party = getParty(partyId);
        const meeting = getMeetingRow(partyId, meetingId);
        if (meeting.state !== "open") {
          if (meeting.finalizeKey === key) {
            if (
              meeting.finalizeAction !== "cancelled" ||
              meeting.finalizeRequestJson !== requestJson
            ) {
              throw new LobbyError(
                409,
                "request_conflict",
                "Bekräftelsekoden har redan använts.",
              );
            }
            return reader.hostOne(partyId, meetingId);
          }
          if (meeting.state === "closed") {
            throw new LobbyError(
              409,
              "meeting_already_closed",
              "Omröstningen är redan avslutad.",
            );
          }
          throw new LobbyError(
            409,
            "meeting_not_open",
            "Omröstningen är inte öppen.",
          );
        }

        requireEnabled(party);
        if (party.state === "archived") {
          throw new LobbyError(
            409,
            "party_archived",
            "Arkiverade sällskap kan inte ändras.",
          );
        }
        if (
          typeof expectedRevision === "number" &&
          party.revision !== expectedRevision
        ) {
          throw new LobbyError(
            409,
            "revision_conflict",
            "Börsläget har ändrats. Försök igen.",
          );
        }
        const revision = party.revision + 1;
        const finalizedAt = new Date().toISOString();
        const reason =
          requestedReason ??
          clip(`Aktieägarstämman för ${meeting.companyName} avbröts.`, 240);
        const updated = db
          .prepare(
            `UPDATE shareholder_meetings SET
               state = 'cancelled', finalized_at = ?, finalized_revision = ?,
               finalize_action = 'cancelled', finalize_reason = ?,
               finalize_key = ?, finalize_request_json = ?
             WHERE party_id = ? AND id = ? AND state = 'open'`,
          )
          .run(
            finalizedAt,
            revision,
            reason,
            key,
            requestJson,
            partyId,
            meetingId,
          );
        if (updated.changes !== 1) {
          throw new LobbyError(
            409,
            "meeting_not_open",
            "Omröstningen är inte öppen.",
          );
        }
        db.prepare("UPDATE parties SET revision = ? WHERE id = ?").run(
          revision,
          partyId,
        );
        return reader.hostOne(partyId, meetingId);
      });
    },

    recordOutcome(
      partyId: string,
      meetingId: string,
      input: unknown,
    ): HostShareholderMeeting {
      const body = requireFields(input);
      const key = requireMarketKey(body.idempotencyKey);
      const rawNote = body.note ?? body.outcome;
      if (rawNote === undefined) {
        throw new LobbyError(
          400,
          "invalid_outcome",
          "Ange ett giltigt utfall för stämman.",
        );
      }
      const note = requireName(rawNote, 240, "Utfallet");
      const expectedRevision = optionalRevision(body.expectedRevision);

      return transaction(db, () => {
        const party = getParty(partyId);
        const meeting = getMeetingRow(partyId, meetingId);
        if (meeting.outcomeNote !== null) {
          if (meeting.outcomeKey !== key) {
            throw new LobbyError(
              409,
              "outcome_already_recorded",
              "Utfallet är redan registrerat.",
            );
          }
          if (meeting.outcomeNote !== note) {
            throw new LobbyError(
              409,
              "request_conflict",
              "Bekräftelsekoden har redan använts för ett annat utfall.",
            );
          }
          return reader.hostOne(partyId, meetingId);
        }

        requireEnabled(party);
        if (meeting.state !== "closed") {
          throw new LobbyError(
            409,
            "meeting_not_closed",
            "Avsluta röstningen innan du registrerar utfall.",
          );
        }
        if (party.state === "archived") {
          throw new LobbyError(
            409,
            "party_archived",
            "Arkiverade sällskap kan inte ändras.",
          );
        }
        if (
          typeof expectedRevision === "number" &&
          party.revision !== expectedRevision
        ) {
          throw new LobbyError(
            409,
            "revision_conflict",
            "Börsläget har ändrats. Försök igen.",
          );
        }
        const revision = party.revision + 1;
        const recordedAt = new Date().toISOString();
        const updated = db
          .prepare(
            `UPDATE shareholder_meetings SET
               outcome_note = ?, outcome_revision = ?, outcome_key = ?,
               outcome_recorded_at = ?
             WHERE party_id = ? AND id = ? AND state = 'closed'
               AND outcome_note IS NULL`,
          )
          .run(note, revision, key, recordedAt, partyId, meetingId);
        if (updated.changes !== 1) {
          throw new LobbyError(
            409,
            "meeting_not_closed",
            "Avsluta röstningen innan du registrerar utfall.",
          );
        }
        db.prepare("UPDATE parties SET revision = ? WHERE id = ?").run(
          revision,
          partyId,
        );
        return reader.hostOne(partyId, meetingId);
      });
    },
  };
}
