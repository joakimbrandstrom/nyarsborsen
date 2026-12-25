import type {
  HostMission,
  PlayerMission,
  PlayerMissions,
  RevealedMission,
} from "@nyarsborsen/shared/missions";
import type { DatabaseSync } from "node:sqlite";

type MissionRow = Omit<PlayerMission, "revealed"> & { revealed: 0 | 1 };
type HostMissionRow = MissionRow &
  Pick<
    HostMission,
    "participantId" | "playerName" | "companyId" | "companyName"
  >;

const columns = `m.id, m.content, m.state, m.revealed, m.assigned_at AS assignedAt,
  m.claimed_at AS claimedAt, m.reviewed_at AS reviewedAt`;

function project<T extends MissionRow>(row: T) {
  return { ...row, revealed: row.revealed === 1 };
}

export function createMissionReader(db: DatabaseSync) {
  const playerMissions = db.prepare(`
    SELECT ${columns} FROM missions m
    WHERE m.party_id = ? AND m.participant_id = ?
    ORDER BY m.state IN ('assigned', 'claimed') DESC, m.assigned_at DESC, m.rowid DESC
    LIMIT 50
  `);
  const countApproved = db.prepare(`
    SELECT COUNT(*) AS count FROM missions
    WHERE party_id = ? AND participant_id = ? AND state = 'approved'
  `);
  const hostMissions = db.prepare(`
    SELECT ${columns}, m.participant_id AS participantId, p.name AS playerName,
      c.id AS companyId, c.name AS companyName
    FROM missions m
    JOIN participants p ON p.party_id = m.party_id AND p.id = m.participant_id
    JOIN companies c ON c.party_id = m.party_id AND c.owner_id = m.participant_id
    WHERE m.party_id = ?
    ORDER BY (CASE m.state WHEN 'claimed' THEN 0 WHEN 'assigned' THEN 1 ELSE 2 END),
      m.assigned_at DESC, m.rowid DESC
  `);
  const publicMissions = db.prepare(`
    SELECT c.id AS companyId, m.content
    FROM missions m
    JOIN companies c ON c.party_id = m.party_id AND c.owner_id = m.participant_id
    WHERE m.party_id = ? AND m.revealed = 1 AND m.state IN ('approved', 'exposed')
    ORDER BY m.reviewed_at DESC, m.rowid DESC
  `);

  return {
    player(partyId: string, participantId: string): PlayerMissions {
      return {
        missions: (
          playerMissions.all(partyId, participantId) as MissionRow[]
        ).map(project),
        approvedMissionCount: countApproved.get(partyId, participantId)
          ?.count as number,
      };
    },
    host(partyId: string): HostMission[] {
      return (hostMissions.all(partyId) as HostMissionRow[]).map(project);
    },
    revealed(partyId: string): RevealedMission[] {
      return publicMissions.all(partyId) as {
        companyId: string;
        content: string;
      }[];
    },
  };
}
