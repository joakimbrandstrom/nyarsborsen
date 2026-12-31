import type { PlayerSnapshot } from "@nyarsborsen/shared/live";
import type { MissionState, PlayerMission } from "@nyarsborsen/shared/missions";
import { useRef, useState } from "react";
import "./player-missions.css";

type PlayerMissionAction = "assign" | "claim" | "swap" | "decline";

const statusDescriptions: Record<MissionState, string> = {
  assigned: "Pågående",
  claimed: "Väntar på värdens beslut",
  approved: "Godkänt",
  rejected: "Avvisat",
  exposed: "Avslöjat",
  declined: "Avstått",
  swapped: "Bytt",
};

const stateDetails: Partial<Record<MissionState, string>> = {
  claimed: "Anmälan är skickad. Värden granskar den.",
  approved:
    "Värden godkände uppdraget. Beslutet har räknats in i bolagets kurs.",
  rejected: "Värden avvisade uppdraget utan påföljd.",
  exposed:
    "Värden registrerade att uppdraget avslöjades. Beslutet har räknats in i bolagets kurs.",
  declined: "Du avstod från uppdraget utan påföljd.",
  swapped: "Du bytte uppdrag utan påföljd.",
};

type PlayerMissionsProps = {
  snapshot: PlayerSnapshot;
  enabled: boolean;
  request: <T>(path: string, payload: unknown) => Promise<T>;
  refresh: () => void;
};

export function PlayerMissionsPanel({
  snapshot,
  enabled,
  request,
  refresh,
}: PlayerMissionsProps) {
  const { missions, party, revealedMissions } = snapshot;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [waiting, setWaiting] = useState<{
    id: string;
    previousState?: MissionState;
  }>();
  const running = useRef(false);
  const active = missions.find(
    ({ state }) => state === "assigned" || state === "claimed",
  );
  const current = active ?? missions[0];
  const history = missions.filter(({ id }) => id !== current?.id);
  const closed = party.state === "closed" || party.state === "archived";
  const missionLimit = party.marketRules.maxMissionsPerPlayer;
  const missionLimitReached = missions.length >= missionLimit;
  const waitingForSnapshot =
    waiting !== undefined &&
    !missions.some(
      ({ id, state }) => id === waiting.id && state !== waiting.previousState,
    );
  const disabled = !enabled || busy || waitingForSnapshot;

  async function act(action: PlayerMissionAction) {
    if (closed || disabled || running.current) return;
    if (action !== "assign" && !active) return;

    running.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const path =
        active && action !== "assign"
          ? `missions/${encodeURIComponent(active.id)}/${action}`
          : "missions/assign";
      const result = await request<PlayerMission>(path, {});
      setWaiting({ id: result.id, previousState: active?.state });
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "Åtgärden kunde inte genomföras.",
      );
    } finally {
      running.current = false;
      setBusy(false);
      refresh();
    }
  }

  return (
    <div className="player-missions">
      <section
        className="player-panel"
        aria-labelledby="private-mission-heading"
      >
        <h2 id="private-mission-heading">Mitt hemliga uppdrag</h2>
        {!closed && (
          <>
            <p>
              Uppdrag är frivilliga. Du kan byta eller avstå utan påföljd medan
              uppdraget pågår.
            </p>
            <p>
              Du har fått {missions.length} av högst {missionLimit} hemliga
              uppdrag.
            </p>
          </>
        )}
        {current ? (
          <div className="player-mission-card">
            <p className="player-mission-state" role="status">
              {statusDescriptions[current.state]}
            </p>
            <p className="player-mission-content">{current.content}</p>
            {stateDetails[current.state] && (
              <p>{stateDetails[current.state]}</p>
            )}
            {current.revealed ? (
              <p>Värden har visat uppdraget för alla.</p>
            ) : (
              active && (
                <p>
                  Uppdragstexten syns för dig och värden tills värden väljer att
                  visa den för alla.
                </p>
              )
            )}
          </div>
        ) : (
          !closed &&
          (missionLimitReached ? (
            <p>Du har nått gränsen för antal hemliga uppdrag.</p>
          ) : (
            <p>Du kan välja att hämta ett uppdrag när det passar.</p>
          ))
        )}
        {closed ? (
          <p>Uppdragen är avslutade.</p>
        ) : (
          <div className="player-buttons player-mission-actions">
            {active ? (
              <>
                {active.state === "assigned" && (
                  <button
                    disabled={disabled}
                    type="button"
                    onClick={() => void act("claim")}
                  >
                    Anmäl som utfört
                  </button>
                )}
                <button
                  className="player-secondary"
                  disabled={disabled || missionLimitReached}
                  type="button"
                  onClick={() => void act("swap")}
                >
                  Byt uppdrag
                </button>
                <button
                  className="player-secondary"
                  disabled={disabled}
                  type="button"
                  onClick={() => void act("decline")}
                >
                  Avstå från uppdraget
                </button>
              </>
            ) : (
              <button
                disabled={disabled || missionLimitReached}
                type="button"
                onClick={() => void act("assign")}
              >
                Hämta ett uppdrag
              </button>
            )}
          </div>
        )}
        {(busy || waitingForSnapshot) && (
          <p role="status">Uppdaterar uppdraget…</p>
        )}
        {error && <p role="alert">{error}</p>}
        {history.length > 0 && (
          <details className="player-history">
            <summary>Mina tidigare uppdrag</summary>
            <ul className="player-mission-history">
              {history.map((mission) => (
                <li key={mission.id}>
                  <strong>{statusDescriptions[mission.state]}</strong> ·{" "}
                  {mission.content}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
      {revealedMissions.length > 0 && (
        <section
          className="player-panel"
          aria-labelledby="public-mission-heading"
        >
          <h2 id="public-mission-heading">Visade uppdrag</h2>
          <ul className="player-mission-history">
            {revealedMissions.map(({ companyId, content }, index) => {
              const company = party.companies.find(
                ({ id }) => id === companyId,
              );
              return (
                <li key={`${companyId}.${index}`}>
                  {company && (
                    <>
                      <strong>{company.name}</strong> ·{" "}
                    </>
                  )}
                  {content}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
