export const SHAREHOLDER_MEETING_CHALLENGE_TEMPLATES = Object.freeze([
  Object.freeze({
    id: "allsang",
    title: "Frivillig allsång",
    description:
      "Bolaget bjuder in till en kort frivillig allsång. Alla kan delta med valfri dryck – alkoholfritt fungerar lika bra.",
  }),
  Object.freeze({
    id: "fragasport",
    title: "Frivillig frågesport",
    description:
      "Bolaget ordnar en kort frivillig frågesport i lag. Ingen behöver svara och det fungerar alkoholfritt.",
  }),
  Object.freeze({
    id: "sallskapsspel",
    title: "Frivilligt sällskapsspel",
    description:
      "Bolaget föreslår ett kort, ofarligt sällskapsspel. Deltagandet är helt frivilligt och alkoholfritt.",
  }),
  Object.freeze({
    id: "nyarslofte",
    title: "Påhittat nyårslöfte",
    description:
      "Bolaget presenterar ett ofarligt, påhittat nyårslöfte för sällskapet. Frivilligt, utan tvång och utan alkohol.",
  }),
] as const);

export type ShareholderMeetingChallengeTemplate =
  (typeof SHAREHOLDER_MEETING_CHALLENGE_TEMPLATES)[number];
export type ShareholderMeetingChallengeId =
  ShareholderMeetingChallengeTemplate["id"];

export const SHAREHOLDER_MEETING_CHALLENGE_IDS =
  SHAREHOLDER_MEETING_CHALLENGE_TEMPLATES.map(({ id }) => id);

export function isShareholderMeetingChallengeId(
  value: unknown,
): value is ShareholderMeetingChallengeId {
  return (
    typeof value === "string" &&
    SHAREHOLDER_MEETING_CHALLENGE_TEMPLATES.some(
      (template) => template.id === value,
    )
  );
}

export function shareholderMeetingChallenge(
  id: ShareholderMeetingChallengeId,
): ShareholderMeetingChallengeTemplate {
  const template = SHAREHOLDER_MEETING_CHALLENGE_TEMPLATES.find(
    (entry) => entry.id === id,
  );
  if (!template) {
    throw new RangeError("Invalid shareholder meeting challenge template");
  }
  return template;
}

export const SHAREHOLDER_MEETING_STATES = [
  "open",
  "closed",
  "cancelled",
  "declined",
] as const;

export type ShareholderMeetingState =
  (typeof SHAREHOLDER_MEETING_STATES)[number];

export const SHAREHOLDER_MEETING_CHOICES = ["yes", "no", "abstain"] as const;

export type ShareholderMeetingChoice =
  (typeof SHAREHOLDER_MEETING_CHOICES)[number];

export function isShareholderMeetingChoice(
  value: unknown,
): value is ShareholderMeetingChoice {
  return (
    typeof value === "string" &&
    (SHAREHOLDER_MEETING_CHOICES as readonly string[]).includes(value)
  );
}

export function shareholderMeetingChoiceLabel(
  choice: ShareholderMeetingChoice,
): string {
  switch (choice) {
    case "yes":
      return "Ja";
    case "no":
      return "Nej";
    case "abstain":
      return "Avstår";
  }
}

export function shareholderMeetingStateLabel(
  state: ShareholderMeetingState,
): string {
  switch (state) {
    case "open":
      return "Röstning pågår";
    case "closed":
      return "Avslutad";
    case "cancelled":
      return "Avbruten";
    case "declined":
      return "Avböjd utan påföljd";
  }
}

export interface ShareholderMeetingResult {
  yes: number;
  no: number;
  abstain: number;
  totalVotes: number;
  eligibleCount: number;
  /** True only when yes votes strictly outnumber no votes. */
  approved: boolean;
}

export interface PublicShareholderMeeting {
  id: string;
  companyId: string;
  companyName: string;
  challengeTemplateId: ShareholderMeetingChallengeId;
  title: string;
  description: string;
  state: ShareholderMeetingState;
  eligibleCount: number;
  createdAt: string;
  finalizedAt: string | null;
  finalizedRevision: number | null;
  finalizeReason: string | null;
  revision: number;
  /** Aggregate result only after the host closes the vote. */
  result: ShareholderMeetingResult | null;
}

export interface ShareholderMeetingVote {
  choice: ShareholderMeetingChoice;
  createdAt: string;
  revision: number;
}

export interface PlayerShareholderMeeting extends PublicShareholderMeeting {
  eligible: boolean;
  isOwner: boolean;
  /** Only this participant's own private choice. */
  ownVote: ShareholderMeetingVote | null;
}

export interface HostShareholderMeetingEligibleVoter {
  participantId: string;
  participantName: string;
  quantity: number;
}

export interface ShareholderMeetingOutcome {
  note: string;
  recordedAt: string;
  revision: number;
}

export interface HostShareholderMeeting extends PublicShareholderMeeting {
  launchReason: string;
  eligibleVoters: HostShareholderMeetingEligibleVoter[];
  /** Turnout count only; individual choices are never exposed to the host. */
  votesCast: number;
  finalizeAction: "closed" | "cancelled" | "declined" | null;
  outcome: ShareholderMeetingOutcome | null;
}

export interface ShareholderMeetingVoteReceipt {
  meetingId: string;
  choice: ShareholderMeetingChoice;
  revision: number;
  createdAt: string;
}
