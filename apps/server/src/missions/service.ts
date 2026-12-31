import type {
  MissionDecision,
  PlayerMission,
} from "@nyarsborsen/shared/missions";
import { randomInt, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.js";
import { readPartySettings, resolveMissionCatalog } from "../content/store.js";
import { LobbyError } from "../lobby/errors.js";
import { applyQuoteEventInTransaction } from "../market/events.js";
import { withMarketErrors } from "../market/http-errors.js";
import { readMarketRules } from "../market/rules.js";

type MissionRecord = Omit<PlayerMission, "revealed"> & {
  participantId: string;
  templateId: string;
  revealed: 0 | 1;
};

type PlayerAction = "claim" | "decline" | "swap";
const missionFields = `id, participant_id AS participantId, template_id AS templateId,
  content, state, revealed, assigned_at AS assignedAt, claimed_at AS claimedAt,
  reviewed_at AS reviewedAt`;

function projectMission(record: MissionRecord): PlayerMission {
  return {
    id: record.id,
    content: record.content,
    state: record.state,
    revealed: record.revealed === 1,
    assignedAt: record.assignedAt,
    claimedAt: record.claimedAt,
    reviewedAt: record.reviewedAt,
  };
}

function requireMission(record: MissionRecord | undefined): MissionRecord {
  if (!record) {
    throw new LobbyError(404, "mission_not_found", "Uppdraget finns inte.");
  }
  return record;
}

function isActive(state: PlayerMission["state"]): boolean {
  return state === "assigned" || state === "claimed";
}

function invalidTransition() {
  return new LobbyError(
    409,
    "invalid_mission_state",
    "Uppdraget kan inte ändras från sitt nuvarande läge.",
  );
}

export function createMissions(db: DatabaseSync) {
  const party = db.prepare(
    "SELECT state, rules_json AS rules, settings_json AS settingsJson FROM parties WHERE id = ?",
  );
  const company = db.prepare(
    "SELECT id FROM companies WHERE party_id = ? AND owner_id = ?",
  );
  const playerMission = db.prepare(`
    SELECT ${missionFields} FROM missions WHERE party_id = ? AND participant_id = ? AND id = ?
  `);
  const hostMission = db.prepare(`
    SELECT ${missionFields} FROM missions WHERE party_id = ? AND id = ?
  `);
  const activeMission = db.prepare(`
    SELECT ${missionFields} FROM missions
    WHERE party_id = ? AND participant_id = ? AND state IN ('assigned', 'claimed')
  `);
  const missionCount = db.prepare(
    "SELECT COUNT(*) AS count FROM missions WHERE party_id = ? AND participant_id = ?",
  );
  const latestTemplate = db.prepare(`
    SELECT template_id AS templateId FROM missions
    WHERE party_id = ? AND participant_id = ? ORDER BY assigned_at DESC, rowid DESC LIMIT 1
  `);
  const insert = db.prepare(`
    INSERT INTO missions (party_id,id,participant_id,template_id,content,assigned_at)
    VALUES (?,?,?,?,?,?)
  `);
  const changePlayerState = db.prepare(`
    UPDATE missions SET state = ?, claimed_at = ? WHERE party_id = ? AND id = ?
  `);
  const changeReview = db.prepare(`
    UPDATE missions SET state = ?, reviewed_at = ? WHERE party_id = ? AND id = ?
  `);
  const markRevealed = db.prepare(
    "UPDATE missions SET revealed = 1 WHERE party_id = ? AND id = ?",
  );
  const advanceRevision = db.prepare(
    "UPDATE parties SET revision = revision + 1 WHERE id = ?",
  );

  function requireMutableParty(partyId: string) {
    const current = party.get(partyId) as
      { state: string; rules: string; settingsJson: string } | undefined;
    if (!current)
      throw new LobbyError(404, "party_not_found", "Sällskapet finns inte.");
    if (current.state === "closed" || current.state === "archived") {
      throw new LobbyError(
        409,
        "missions_closed",
        "Börsen är stängd för ändringar av uppdrag.",
      );
    }
    return current;
  }

  function catalogFor(settingsJson: string) {
    return resolveMissionCatalog(db, readPartySettings(settingsJson));
  }

  function assertMissionLimit(
    partyId: string,
    participantId: string,
    rulesJson: string,
  ) {
    const limit = readMarketRules(rulesJson).maxMissionsPerPlayer;
    const count = Number(missionCount.get(partyId, participantId)?.count ?? 0);
    if (count >= limit) {
      throw new LobbyError(
        409,
        "mission_limit_reached",
        "Du har redan fått max antal hemliga uppdrag.",
      );
    }
  }

  function assignNew(
    partyId: string,
    participantId: string,
    previousTemplateId: unknown,
    catalog: ReturnType<typeof catalogFor>,
  ) {
    const choices = catalog.filter(({ id }) => id !== previousTemplateId);
    const pool = choices.length > 0 ? choices : catalog;
    const template = pool[randomInt(pool.length)];
    if (!template) throw new Error("Missing mission template");
    const id = randomUUID();
    insert.run(
      partyId,
      id,
      participantId,
      template.id,
      template.content,
      new Date().toISOString(),
    );
    return requireMission(
      playerMission.get(partyId, participantId, id) as
        MissionRecord | undefined,
    );
  }

  return {
    assign(partyId: string, participantId: string): PlayerMission {
      return transaction(db, () => {
        const active = activeMission.get(partyId, participantId) as
          MissionRecord | undefined;
        if (active) return projectMission(active);

        const current = requireMutableParty(partyId);
        assertMissionLimit(partyId, participantId, current.rules);
        const previous = latestTemplate.get(partyId, participantId)?.templateId;
        const mission = assignNew(
          partyId,
          participantId,
          previous,
          catalogFor(current.settingsJson),
        );
        advanceRevision.run(partyId);
        return projectMission(mission);
      });
    },

    playerAction(
      partyId: string,
      participantId: string,
      missionId: string,
      action: PlayerAction,
    ): PlayerMission {
      const state = { claim: "claimed", decline: "declined", swap: "swapped" }[
        action
      ];

      return transaction(db, () => {
        const mission = requireMission(
          playerMission.get(partyId, participantId, missionId) as
            MissionRecord | undefined,
        );
        if (mission.state === state) return projectMission(mission);

        const current = requireMutableParty(partyId);
        if (!isActive(mission.state)) throw invalidTransition();
        if (action === "swap") {
          assertMissionLimit(partyId, participantId, current.rules);
        }
        changePlayerState.run(
          state,
          action === "claim" ? new Date().toISOString() : null,
          partyId,
          mission.id,
        );
        if (action === "swap") {
          assignNew(
            partyId,
            participantId,
            mission.templateId,
            catalogFor(current.settingsJson),
          );
        }
        advanceRevision.run(partyId);
        return projectMission(
          requireMission(
            playerMission.get(partyId, participantId, missionId) as
              MissionRecord | undefined,
          ),
        );
      });
    },

    review(
      partyId: string,
      missionId: string,
      decision: MissionDecision,
    ): PlayerMission {
      return withMarketErrors(() =>
        transaction(db, () => {
          const mission = requireMission(
            hostMission.get(partyId, missionId) as MissionRecord | undefined,
          );
          if (mission.state === decision) return projectMission(mission);

          const current = requireMutableParty(partyId);
          if (
            !isActive(mission.state) ||
            (decision !== "exposed" && mission.state !== "claimed")
          ) {
            throw invalidTransition();
          }

          let reviewedAt = new Date().toISOString();
          if (decision === "rejected") {
            advanceRevision.run(partyId);
          } else {
            const companyId = company.get(partyId, mission.participantId)?.id;
            if (typeof companyId !== "string") {
              throw new LobbyError(
                404,
                "company_not_found",
                "Spelarens bolag finns inte.",
              );
            }
            const impacts = readMarketRules(current.rules).impacts;
            const approved = decision === "approved";
            const event = applyQuoteEventInTransaction(db, partyId, {
              kind: "mission",
              sourceId: mission.id,
              idempotencyKey: `mission:${mission.id}`,
              reason: approved
                ? "Ett hemligt uppdrag godkändes."
                : "Ett hemligt uppdrag avslöjades.",
              changes: [
                {
                  companyId,
                  impactBps: approved
                    ? impacts.mission_approved
                    : impacts.mission_exposed,
                },
              ],
            });
            reviewedAt = event.createdAt;
          }

          changeReview.run(decision, reviewedAt, partyId, mission.id);
          return projectMission(
            requireMission(
              hostMission.get(partyId, missionId) as MissionRecord | undefined,
            ),
          );
        }),
      );
    },

    reveal(partyId: string, missionId: string): PlayerMission {
      return transaction(db, () => {
        const mission = requireMission(
          hostMission.get(partyId, missionId) as MissionRecord | undefined,
        );
        if (mission.revealed === 1) return projectMission(mission);

        requireMutableParty(partyId);
        if (mission.state !== "approved" && mission.state !== "exposed")
          throw invalidTransition();
        markRevealed.run(partyId, mission.id);
        advanceRevision.run(partyId);
        return projectMission({ ...mission, revealed: 1 });
      });
    },
  };
}
