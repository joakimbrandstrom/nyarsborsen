export type MissionState =
  | "assigned"
  | "claimed"
  | "approved"
  | "rejected"
  | "exposed"
  | "declined"
  | "swapped";

export type MissionDecision = "approved" | "rejected" | "exposed";

export interface PlayerMission {
  id: string;
  content: string;
  state: MissionState;
  revealed: boolean;
  assignedAt: string;
  claimedAt: string | null;
  reviewedAt: string | null;
}

export interface HostMission extends PlayerMission {
  participantId: string;
  playerName: string;
  companyId: string;
  companyName: string;
}

export interface RevealedMission {
  companyId: string;
  content: string;
}

export interface PlayerMissions {
  missions: PlayerMission[];
  approvedMissionCount: number;
}
