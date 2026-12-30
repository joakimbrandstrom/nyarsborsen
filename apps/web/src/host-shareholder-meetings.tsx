import {
  SHAREHOLDER_MEETING_CHALLENGE_TEMPLATES,
  shareholderMeetingStateLabel,
  type HostShareholderMeeting,
} from "@nyarsborsen/shared";
import type { HostSnapshot } from "@nyarsborsen/shared/live";
import { useRef, useState, type FormEvent } from "react";
import { formString } from "./form-value.js";
import "./shareholder-meetings.css";

type HostRequest = <Result>(path: string, payload: unknown) => Promise<Result>;

function commandKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

interface HostMeetingProps {
  snapshot: HostSnapshot;
  enabled: boolean;
  request: HostRequest;
  refresh: () => void;
}

function HostMeetingCard({
  meeting,
  snapshot,
  enabled,
  request,
  refresh,
}: Readonly<HostMeetingProps & { meeting: HostShareholderMeeting }>) {
  const { party } = snapshot;
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const [pendingFinal, setPendingFinal] = useState<{
    action: "close" | "cancel";
    expectedRevision: number;
    key: string;
  }>();
  const [outcomeKey, setOutcomeKey] = useState<string>();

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

  function confirmFinalize(selection: NonNullable<typeof pendingFinal>) {
    void runAction(
      async () => {
        await request(
          `shareholder-meetings/${meeting.id}/${selection.action}`,
          {
            expectedRevision: selection.expectedRevision,
            idempotencyKey: selection.key,
          },
        );
        setPendingFinal(undefined);
      },
      selection.action === "close"
        ? "Röstningen avslutades och resultatet är offentligt."
        : "Stämman avbröts utan kursändring.",
    );
  }

  function recordOutcome(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const note = String(new FormData(event.currentTarget).get("note") ?? "");
    const key = outcomeKey ?? commandKey();
    setOutcomeKey(key);
    void runAction(async () => {
      await request(`shareholder-meetings/${meeting.id}/outcome`, {
        note,
        idempotencyKey: key,
      });
      setOutcomeKey(undefined);
    }, "Utfallet registrerades separat utan kursändring.");
  }

  const staleFinal =
    pendingFinal && pendingFinal.expectedRevision !== party.revision;
  const mutableParty = party.state !== "archived";

  return (
    <li className="shareholder-meeting-card">
      <div className="shareholder-meeting-heading">
        <div>
          <strong>{meeting.title}</strong>
          <span className="optional-event-kind">
            {shareholderMeetingStateLabel(meeting.state)}
          </span>
        </div>
      </div>
      <p className="shareholder-meeting-meta">
        {meeting.companyName} · {meeting.eligibleCount} berättigad
        {meeting.eligibleCount === 1 ? "" : "e"} · {meeting.votesCast} röster ·
        en röst per aktieägare
      </p>
      <p>{meeting.description}</p>
      <details>
        <summary>Berättigade aktieägare vid starten</summary>
        <ul className="host-records">
          {meeting.eligibleVoters.map((voter) => (
            <li key={voter.participantId}>
              {voter.participantName} · {voter.quantity} aktier
            </li>
          ))}
        </ul>
        <p>
          Enskilda röster visas aldrig, varken för värden eller spelare. Endast
          sammanräkningen visas efter avslutad röstning.
        </p>
      </details>

      {meeting.state === "open" && (
        <div className="lobby-actions">
          <button
            type="button"
            disabled={
              !enabled || busy || !mutableParty || Boolean(pendingFinal)
            }
            onClick={() =>
              setPendingFinal({
                action: "close",
                expectedRevision: party.revision,
                key: commandKey(),
              })
            }
          >
            Avsluta och visa resultat
          </button>
          <button
            type="button"
            disabled={
              !enabled || busy || !mutableParty || Boolean(pendingFinal)
            }
            onClick={() =>
              setPendingFinal({
                action: "cancel",
                expectedRevision: party.revision,
                key: commandKey(),
              })
            }
          >
            Avbryt stämma
          </button>
        </div>
      )}

      {pendingFinal && (
        <div className="host-confirm">
          <p>
            {pendingFinal.action === "close"
              ? "Röstningen avslutas och endast den sammanräknade röstfördelningen blir offentlig. Inga kurser ändras."
              : "Stämman avbryts utan att några röster eller kurser offentliggörs."}
          </p>
          {staleFinal && (
            <output>
              Börsläget har ändrats. Avbryt och öppna bekräftelsen igen.
            </output>
          )}
          <div className="lobby-actions">
            <button
              type="button"
              disabled={!enabled || busy || staleFinal}
              onClick={() => confirmFinalize(pendingFinal)}
            >
              {pendingFinal.action === "close"
                ? "Bekräfta avslut"
                : "Bekräfta avbrott"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setPendingFinal(undefined)}
            >
              Avbryt
            </button>
          </div>
        </div>
      )}

      {meeting.state === "closed" && meeting.result && (
        <div className="shareholder-meeting-result">
          <p>
            Ja: {meeting.result.yes} · Nej: {meeting.result.no} · Avstår:{" "}
            {meeting.result.abstain}
          </p>
          <p>
            {meeting.result.totalVotes} av {meeting.result.eligibleCount}{" "}
            röstade.{" "}
            {meeting.result.approved
              ? "Utmaningen fick flest ja-röster."
              : "Utmaningen fick inte flest ja-röster."}
          </p>
        </div>
      )}

      {meeting.finalizeReason && meeting.state !== "open" && (
        <p>{meeting.finalizeReason}</p>
      )}

      {meeting.state === "closed" && (
        <div>
          <p>
            Röster ändrar aldrig kurser eller skapar marknadshändelser.
            Registrera eventuellt faktiskt utfall separat; kursjusteringar görs
            med vanliga resultat eller rättelser.
          </p>
          {meeting.outcome ? (
            <p>
              Registrerat utfall: {meeting.outcome.note} ·{" "}
              {new Intl.DateTimeFormat("sv-SE", {
                hour: "2-digit",
                minute: "2-digit",
              }).format(new Date(meeting.outcome.recordedAt))}
            </p>
          ) : (
            <form className="lobby-form" onSubmit={recordOutcome}>
              <label>
                Faktiskt utfall (frivilligt, utan kursändring){" "}
                <input name="note" maxLength={240} required />
              </label>
              <button
                type="submit"
                disabled={!enabled || busy || !mutableParty}
              >
                Registrera utfall
              </button>
            </form>
          )}
        </div>
      )}

      {feedback &&
        (feedback.error ? (
          <p role="alert">{feedback.text}</p>
        ) : (
          <output>{feedback.text}</output>
        ))}
    </li>
  );
}

export function HostShareholderMeetings({
  snapshot,
  enabled,
  request,
  refresh,
}: Readonly<HostMeetingProps>) {
  const { party, shareholderMeetings } = snapshot;
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  if (!party.marketRules.optionalEvents.general_meeting) return null;
  const open = shareholderMeetings.filter(({ state }) => state === "open");
  const history = shareholderMeetings
    .filter(({ state }) => state !== "open")
    .slice(0, 10);
  const activeMarket = party.state === "open" || party.state === "halted";
  const mutableParty = party.state !== "archived";

  async function launch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!enabled || running.current) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const companyId = formString(form, "companyId");
    const challengeTemplateId = formString(form, "challengeTemplateId");
    running.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      await request("shareholder-meetings/launch", {
        companyId,
        challengeTemplateId,
        idempotencyKey: commandKey(),
      });
      formElement.reset();
      setFeedback({ text: "Aktieägarstämman startade.", error: false });
      refresh();
    } catch (error) {
      setFeedback({
        text:
          error instanceof Error
            ? error.message
            : "Aktieägarstämman kunde inte startas.",
        error: true,
      });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <section
      className="lobby-panel host-control-panel shareholder-meetings"
      aria-labelledby="host-shareholder-meetings-heading"
    >
      <h2 id="host-shareholder-meetings-heading">Aktieägarstämmor</h2>
      <p>
        Starta en frivillig, alkoholfri utmaning för ett bolag. Minst två
        aktieägare med positiva innehav i bolaget vid starten krävs; var och en
        får en röst. Bolagets ägare kan avböja utan påföljd. Enskilda röster är
        privata och sammanräkningen visas först när röstningen avslutas.
        Röstning ändrar aldrig kurser eller skapar marknadshändelser.
      </p>
      {!activeMarket && (
        <p>
          Nya aktieägarstämmor kan bara startas när börsen är öppen eller
          pausad. Pågående stämmor kan fortfarande avslutas eller avbrytas.
        </p>
      )}
      {!mutableParty && <p>Arkiverade sällskap kan inte ändras.</p>}
      {activeMarket && (
        <form className="lobby-form" onSubmit={launch}>
          <label>
            Bolag
            <select name="companyId" required defaultValue="">
              <option value="">Välj bolag</option>
              {party.companies.map((company) => (
                <option key={company.id} value={company.id}>
                  {company.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Säker utmaningsmall
            <select name="challengeTemplateId" required defaultValue="">
              <option value="">Välj utmaning</option>
              {SHAREHOLDER_MEETING_CHALLENGE_TEMPLATES.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.title}
                </option>
              ))}
            </select>
          </label>
          <p className="host-hint">
            Alla mallar är frivilliga och fungerar med alkoholfria drycker. Inga
            röster eller individuella val publiceras.
          </p>
          <button type="submit" disabled={!enabled || busy}>
            Starta aktieägarstämma
          </button>
        </form>
      )}
      {feedback && (
        <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>
      )}
      {open.length > 0 && (
        <ul className="shareholder-meetings">
          {open.map((meeting) => (
            <HostMeetingCard
              key={meeting.id}
              meeting={meeting}
              snapshot={snapshot}
              enabled={enabled}
              request={request}
              refresh={refresh}
            />
          ))}
        </ul>
      )}
      {history.length > 0 && (
        <details>
          <summary>Tidigare aktieägarstämmor ({history.length})</summary>
          <ul className="shareholder-meetings">
            {history.map((meeting) => (
              <HostMeetingCard
                key={meeting.id}
                meeting={meeting}
                snapshot={snapshot}
                enabled={enabled}
                request={request}
                refresh={refresh}
              />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
