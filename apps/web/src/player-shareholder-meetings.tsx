import {
  shareholderMeetingChoiceLabel,
  shareholderMeetingStateLabel,
  type PlayerShareholderMeeting,
  type ShareholderMeetingChoice,
} from "@nyarsborsen/shared";
import type { PlayerSnapshot } from "@nyarsborsen/shared/live";
import { useRef, useState } from "react";
import "./shareholder-meetings.css";

type PlayerMeetingRequest = <Result>(
  path: string,
  payload: unknown,
) => Promise<Result>;

function commandKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function MeetingResultText({
  meeting,
}: Readonly<{ meeting: PlayerShareholderMeeting }>) {
  if (meeting.state === "closed" && meeting.result) {
    return (
      <p className="shareholder-meeting-result">
        Resultat: {meeting.result.yes} ja · {meeting.result.no} nej ·{" "}
        {meeting.result.abstain} avstår · {meeting.result.totalVotes} av{" "}
        {meeting.result.eligibleCount} röstade.{" "}
        {meeting.result.approved
          ? "Utmaningen fick flest ja-röster."
          : "Utmaningen fick inte flest ja-röster."}
      </p>
    );
  }
  if (meeting.state === "declined") {
    return <p>Bolaget avböjde utmaningen utan påföljd.</p>;
  }
  if (meeting.state === "cancelled") {
    return <p>Stämman avbröts utan påföljd.</p>;
  }
  return null;
}

function PlayerMeetingCard({
  meeting,
  enabled,
  request,
  refresh,
}: Readonly<{
  meeting: PlayerShareholderMeeting;
  enabled: boolean;
  request: PlayerMeetingRequest;
  refresh: () => void;
}>) {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const [pendingVote, setPendingVote] = useState<{
    choice: ShareholderMeetingChoice;
    key: string;
  }>();
  const [localVote, setLocalVote] = useState<ShareholderMeetingChoice>();
  const [confirmDecline, setConfirmDecline] = useState(false);
  const [declineKey, setDeclineKey] = useState<string>();

  async function runAction(action: () => Promise<void>, success: string) {
    if (!enabled || running.current) return;
    running.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      await action();
      setFeedback({ text: success, error: false });
      refresh();
    } catch (error) {
      setFeedback({
        text:
          error instanceof Error
            ? error.message
            : "Åtgärden kunde inte genomföras.",
        error: true,
      });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function submitVote(choice: ShareholderMeetingChoice) {
    if (meeting.state !== "open" || !meeting.eligible) return;
    const key = pendingVote?.key ?? commandKey();
    if (!pendingVote) setPendingVote({ choice, key });
    void runAction(async () => {
      await request(`shareholder-meetings/${meeting.id}/vote`, {
        choice,
        idempotencyKey: key,
      });
      setLocalVote(choice);
      setPendingVote(undefined);
    }, "Din röst är registrerad och privat.");
  }

  function submitDecline() {
    const key = declineKey ?? commandKey();
    setDeclineKey(key);
    void runAction(async () => {
      await request(`shareholder-meetings/${meeting.id}/decline`, {
        idempotencyKey: key,
      });
      setConfirmDecline(false);
      setDeclineKey(undefined);
    }, "Bolaget avböjde utmaningen utan påföljd.");
  }

  const ownChoice = meeting.ownVote?.choice ?? localVote;
  const canVote =
    meeting.state === "open" &&
    meeting.eligible &&
    !meeting.isOwner &&
    !ownChoice;

  return (
    <li className="player-meeting-card">
      <div className="shareholder-meeting-heading">
        <strong>{meeting.title}</strong>
        <span className="optional-event-kind">
          {shareholderMeetingStateLabel(meeting.state)}
        </span>
      </div>
      <p className="shareholder-meeting-meta">{meeting.companyName}</p>
      <p>{meeting.description}</p>
      <p>
        {meeting.eligibleCount} berättigad
        {meeting.eligibleCount === 1 ? "" : "e"} aktieägare vid starten. En röst
        per berättigad aktieägare.
      </p>
      {meeting.state === "open" && meeting.isOwner && (
        <p>
          Ditt bolag är målet för utmaningen. Du kan avböja utan påföljd och
          utan att röster offentliggörs.
        </p>
      )}
      {meeting.state === "open" && meeting.eligible && !meeting.isOwner && (
        <p>
          Din röst är privat. Endast sammanräkningen visas efter att värden
          avslutat röstningen.
        </p>
      )}
      {meeting.state === "open" && !meeting.eligible && !meeting.isOwner && (
        <p>Endast berättigade aktieägare i bolaget kan rösta.</p>
      )}

      {meeting.state === "open" && meeting.isOwner && (
        <div className="player-meeting-actions">
          {!confirmDecline ? (
            <button
              type="button"
              disabled={!enabled || busy}
              onClick={() => setConfirmDecline(true)}
            >
              Avböj utan påföljd
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={!enabled || busy}
                onClick={submitDecline}
              >
                Bekräfta avböjande
              </button>
              <button
                type="button"
                className="player-secondary"
                disabled={busy}
                onClick={() => {
                  setConfirmDecline(false);
                  setDeclineKey(undefined);
                }}
              >
                Avbryt
              </button>
            </>
          )}
        </div>
      )}

      {meeting.state === "open" && meeting.eligible && !meeting.isOwner && (
        <>
          {ownChoice ? (
            <p>Din röst: {shareholderMeetingChoiceLabel(ownChoice)} (privat)</p>
          ) : pendingVote && feedback?.error ? (
            <div className="shareholder-meeting-choices">
              <button
                type="button"
                disabled={!enabled || busy}
                onClick={() => submitVote(pendingVote.choice)}
              >
                Försök igen med samma röst (
                {shareholderMeetingChoiceLabel(pendingVote.choice)})
              </button>
              <button
                type="button"
                className="player-secondary"
                disabled={busy}
                onClick={() => {
                  setPendingVote(undefined);
                  setFeedback(undefined);
                  refresh();
                }}
              >
                Avbryt
              </button>
            </div>
          ) : (
            <div className="shareholder-meeting-choices">
              {(["yes", "no", "abstain"] as const).map((choice) => (
                <button
                  key={choice}
                  type="button"
                  disabled={
                    !enabled || busy || !canVote || Boolean(pendingVote)
                  }
                  onClick={() => submitVote(choice)}
                >
                  {shareholderMeetingChoiceLabel(choice)}
                </button>
              ))}
            </div>
          )}
        </>
      )}

      <MeetingResultText meeting={meeting} />
      {meeting.state !== "open" && meeting.finalizeReason && (
        <p>{meeting.finalizeReason}</p>
      )}
      {meeting.state !== "open" && ownChoice && (
        <p>Din röst: {shareholderMeetingChoiceLabel(ownChoice)} (privat)</p>
      )}
      {feedback && (
        <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>
      )}
    </li>
  );
}

export function PlayerShareholderMeetings({
  snapshot,
  enabled,
  request,
  refresh,
}: Readonly<{
  snapshot: PlayerSnapshot;
  enabled: boolean;
  request: PlayerMeetingRequest;
  refresh: () => void;
}>) {
  const { party, shareholderMeetings } = snapshot;
  if (
    !party.marketRules.optionalEvents.general_meeting ||
    shareholderMeetings.length === 0
  ) {
    return null;
  }
  const visible = shareholderMeetings;
  return (
    <section
      className="lobby-panel player-meeting-panel player-shareholder-meetings"
      aria-labelledby="player-shareholder-meetings-heading"
    >
      <h2 id="player-shareholder-meetings-heading">Aktieägarstämmor</h2>
      <p>
        Frivilliga och alkoholfria utmaningar. Röstningen ändrar aldrig kurser;
        värden registrerar eventuella faktiska utfall separat.
      </p>
      <ul className="shareholder-meetings">
        {visible.map((meeting) => (
          <PlayerMeetingCard
            key={meeting.id}
            meeting={meeting}
            enabled={enabled}
            request={request}
            refresh={refresh}
          />
        ))}
      </ul>
    </section>
  );
}
