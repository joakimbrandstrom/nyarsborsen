import type { HostSnapshot } from "@nyarsborsen/shared/live";
import type {
  HostMission,
  MissionDecision,
  MissionState,
  PlayerMission,
} from "@nyarsborsen/shared/missions";
import { useRef, useState } from "react";
import "./host-missions.css";

interface HostMissionsProps {
  snapshot: HostSnapshot;
  enabled: boolean;
  request: <Result>(path: string, payload: unknown) => Promise<Result>;
  refresh: () => void;
}

type ReviewAction = MissionDecision | "reveal";
type MarketState = HostSnapshot["party"]["state"];
type Pending = { missionId: string; action: ReviewAction };

const actionLabels: Record<ReviewAction, string> = {
  approved: "Godkänn",
  rejected: "Avslå",
  exposed: "Registrera avslöjande",
  reveal: "Publicera uppdragstexten",
};

const confirmationLabels: Record<ReviewAction, string> = {
  approved: "Bekräfta godkännande",
  rejected: "Bekräfta avslag",
  exposed: "Bekräfta avslöjande",
  reveal: "Bekräfta publicering",
};

const reviewedLabels: Partial<Record<MissionState, string>> = {
  approved: "Godkänt",
  rejected: "Avslaget",
  exposed: "Avslöjat",
};

const percentage = new Intl.NumberFormat("sv-SE", {
  maximumFractionDigits: 2,
  signDisplay: "exceptZero",
});

function canAct(
  mission: HostMission,
  action: ReviewAction,
  state: MarketState,
) {
  if (state === "closed" || state === "archived") return false;
  const tradingStarted = state === "open" || state === "halted";
  switch (action) {
    case "approved":
      return tradingStarted && mission.state === "claimed";
    case "rejected":
      return mission.state === "claimed";
    case "exposed":
      return (
        tradingStarted &&
        (mission.state === "assigned" || mission.state === "claimed")
      );
    case "reveal":
      return (
        !mission.revealed &&
        (mission.state === "approved" || mission.state === "exposed")
      );
  }
}

function describeAction(action: ReviewAction, party: HostSnapshot["party"]) {
  switch (action) {
    case "approved":
      return `Godkänn uppdraget och tillämpa kursändringen ${percentage.format(party.marketRules.impacts.mission_approved / 100)} %.`;
    case "exposed":
      return `Registrera att uppdraget avslöjats och tillämpa kursändringen ${percentage.format(party.marketRules.impacts.mission_exposed / 100)} %. Uppdragstexten förblir privat.`;
    case "rejected":
      return "Avslå uppdraget. Kursen påverkas inte.";
    case "reveal":
      return "Uppdragets text blir synlig för alla i sällskapet, även på börstavlan.";
  }
}

export function HostMissions({
  snapshot,
  enabled,
  request,
  refresh,
}: HostMissionsProps) {
  const { missions, party } = snapshot;
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending>();
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const queued = missions.filter(({ state }) => state === "claimed");
  const assigned = missions.filter(({ state }) => state === "assigned");
  const reviewed = missions.filter(
    ({ state }) =>
      state === "approved" || state === "rejected" || state === "exposed",
  );
  const pendingMission =
    pending && missions.find(({ id }) => id === pending.missionId);
  const validPending =
    pending &&
    pendingMission &&
    canAct(pendingMission, pending.action, party.state)
      ? pending
      : undefined;

  function stage(mission: HostMission, action: ReviewAction) {
    setFeedback(undefined);
    setPending({ missionId: mission.id, action });
  }

  async function confirm(selection: Pending) {
    if (!enabled || running.current) return;
    running.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      const path = `host/missions/${encodeURIComponent(selection.missionId)}`;
      if (selection.action === "reveal") {
        await request<PlayerMission>(`${path}/reveal`, {});
      } else {
        await request<PlayerMission>(`${path}/review`, {
          decision: selection.action,
        });
      }
      setPending(undefined);
      setFeedback({
        text:
          selection.action === "reveal"
            ? "Uppdragstexten har publicerats."
            : "Uppdragets beslut har registrerats.",
        error: false,
      });
      refresh();
    } catch (error) {
      setFeedback({
        text:
          error instanceof Error
            ? error.message
            : "Beslutet gick inte att spara.",
        error: true,
      });
      refresh();
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function renderMission(
    mission: HostMission,
    actions: readonly ReviewAction[],
  ) {
    const confirmation =
      validPending?.missionId === mission.id ? validPending : undefined;
    const available = actions.filter((action) =>
      canAct(mission, action, party.state),
    );
    const reviewedLabel = reviewedLabels[mission.state];
    return (
      <li key={mission.id} className="host-mission-card">
        <h3>{mission.companyName}</h3>
        <p>{mission.playerName}</p>
        <p>{mission.content}</p>
        {reviewedLabel && (
          <p>
            {reviewedLabel}
            {mission.revealed && " · Uppdragstext publicerad"}
          </p>
        )}
        {confirmation ? (
          <div className="host-confirm">
            <p>{describeAction(confirmation.action, party)}</p>
            <div className="lobby-actions">
              <button
                type="button"
                disabled={!enabled || busy}
                onClick={() => void confirm(confirmation)}
              >
                {confirmationLabels[confirmation.action]}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setPending(undefined)}
              >
                Avbryt
              </button>
            </div>
          </div>
        ) : (
          available.length > 0 && (
            <div className="lobby-actions">
              {available.map((action) => (
                <button
                  type="button"
                  key={action}
                  disabled={!enabled || busy || Boolean(validPending)}
                  onClick={() => stage(mission, action)}
                >
                  {actionLabels[action]}
                </button>
              ))}
            </div>
          )
        )}
      </li>
    );
  }

  return (
    <section
      className="lobby-panel host-missions"
      aria-labelledby="host-missions-heading"
    >
      <h2 id="host-missions-heading">Hemliga uppdrag</h2>
      {!enabled && <p>Väntar på anslutning för att kunna ändra uppdrag.</p>}
      {(party.state === "closed" || party.state === "archived") && (
        <p>Börsen är stängd för ändringar av uppdrag.</p>
      )}
      {party.state === "lobby" && queued.length > 0 && (
        <p>
          Godkännande och avslöjande kan registreras när handeln har öppnat.
        </p>
      )}
      <h3>Att granska</h3>
      {queued.length > 0 ? (
        <ul className="host-mission-list">
          {queued.map((mission) =>
            renderMission(mission, ["approved", "rejected", "exposed"]),
          )}
        </ul>
      ) : (
        <p>Inga inskickade uppdrag väntar på granskning.</p>
      )}
      {assigned.length > 0 && (
        <details>
          <summary>Pågående uppdrag ({assigned.length})</summary>
          <ul className="host-mission-list">
            {assigned.map((mission) => renderMission(mission, ["exposed"]))}
          </ul>
        </details>
      )}
      {reviewed.length > 0 && (
        <details>
          <summary>Tidigare beslut ({reviewed.length})</summary>
          <ul className="host-mission-list">
            {reviewed.map((mission) => renderMission(mission, ["reveal"]))}
          </ul>
        </details>
      )}
      {feedback && (
        <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>
      )}
    </section>
  );
}
