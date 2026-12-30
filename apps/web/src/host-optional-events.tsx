import {
  ACTIVITY_CATEGORIES,
  OPTIONAL_EVENT_TEMPLATES,
  OPTIONAL_EVENT_TYPES,
  type HostOptionalEvent,
  type OptionalEventPreview,
  type OptionalEventType,
} from "@nyarsborsen/shared";
import type { HostSnapshot } from "@nyarsborsen/shared/live";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  formatCountdown,
  optionalEventStateLabel,
  optionalEventTypeLabel,
  remainingSeconds,
} from "./optional-event-utils.js";
import { formString } from "./form-value.js";
import "./host-optional-events.css";

type HostRequest = <Result>(path: string, payload: unknown) => Promise<Result>;

type Outcome = {
  companyId: string;
  outcome: "duel" | "custom";
  impactBps?: number;
};

const units = new Intl.NumberFormat("sv-SE", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const percent = new Intl.NumberFormat("sv-SE", {
  maximumFractionDigits: 2,
  signDisplay: "exceptZero",
});

function commandKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

interface OptionalEventProps {
  snapshot: HostSnapshot;
  enabled: boolean;
  request: HostRequest;
  refresh: () => void;
}

function OptionalEventCard({
  event,
  snapshot,
  enabled,
  request,
  refresh,
}: Readonly<OptionalEventProps & { event: HostOptionalEvent }>) {
  const { party } = snapshot;
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const [pendingFinal, setPendingFinal] = useState<{
    action: "cancel" | "skip";
    expectedRevision: number;
    idempotencyKey: string;
  }>();
  const [pendingSettle, setPendingSettle] = useState<{
    expectedRevision: number;
    idempotencyKey: string;
  }>();
  const [selections, setSelections] = useState<
    Record<string, "duel" | "custom" | "">
  >({});
  const [pendingPreview, setPendingPreview] = useState<{
    outcomes: Outcome[];
    preview: OptionalEventPreview;
    idempotencyKey: string;
  }>();
  const now = useNow(event.type === "press_conference");
  const closed = party.state === "closed" || party.state === "archived";
  const companyName = (companyId: string) =>
    party.companies.find(({ id }) => id === companyId)?.name ?? "Bolag";
  const companyIds =
    event.type === "press_conference"
      ? event.companyId
        ? [event.companyId]
        : []
      : event.companyIds;
  const isScored = event.type === "duel" || event.type === "alliance";
  const seconds =
    event.type === "press_conference"
      ? remainingSeconds(event.endsAt, now)
      : null;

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
      refresh();
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function stageOutcomePreview(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    const form = new FormData(submitEvent.currentTarget);
    const outcomes: Outcome[] = companyIds.flatMap((companyId): Outcome[] => {
      const choice = selections[companyId];
      if (!choice) return [];
      if (choice === "duel") return [{ companyId, outcome: "duel" as const }];
      return [
        {
          companyId,
          outcome: "custom" as const,
          impactBps: Math.round(Number(form.get(companyId)) * 100),
        },
      ];
    });
    if (outcomes.length === 0) {
      setFeedback({
        text: "Välj minst ett resultat för evenemanget.",
        error: true,
      });
      return;
    }
    void runAction(async () => {
      const preview = await request<OptionalEventPreview>(
        `optional-events/${event.id}/preview`,
        { outcomes },
      );
      setPendingPreview({
        outcomes,
        preview,
        idempotencyKey: commandKey(),
      });
    }, "Resultatet förhandsgranskades.");
  }

  function confirmFinalize(selection: NonNullable<typeof pendingFinal>) {
    void runAction(
      async () => {
        await request(
          `optional-events/${event.id}/${selection.action === "cancel" ? "cancel" : "skip"}`,
          {
            expectedRevision: selection.expectedRevision,
            idempotencyKey: selection.idempotencyKey,
          },
        );
        setPendingFinal(undefined);
      },
      selection.action === "cancel"
        ? "Evenemanget avbröts."
        : "Evenemanget hoppades över.",
    );
  }

  function confirmSettle(selection: NonNullable<typeof pendingSettle>) {
    void runAction(async () => {
      await request(`optional-events/${event.id}/settle`, {
        expectedRevision: selection.expectedRevision,
        idempotencyKey: selection.idempotencyKey,
      });
      setPendingSettle(undefined);
    }, "Evenemanget avslutades.");
  }

  function confirmPreviewSettle(selection: NonNullable<typeof pendingPreview>) {
    void runAction(async () => {
      await request(`optional-events/${event.id}/settle`, {
        outcomes: selection.outcomes,
        expectedRevision: selection.preview.revision,
        idempotencyKey: selection.idempotencyKey,
      });
      setPendingPreview(undefined);
      setSelections({});
    }, "Resultatet fastställdes.");
  }

  const staleFinal =
    pendingFinal && pendingFinal.expectedRevision !== party.revision;
  const staleSettle =
    pendingSettle && pendingSettle.expectedRevision !== party.revision;

  return (
    <li className="optional-event-card host-optional-card">
      <div className="host-optional-heading">
        <div>
          <strong>{event.title}</strong>
          <span className="optional-event-kind">
            {optionalEventTypeLabel(event.type)}
          </span>
        </div>
        {seconds !== null && (
          <span
            className="host-optional-timer"
            role="timer"
            aria-label="Tid kvar för presskonferensen"
          >
            {formatCountdown(seconds)}
          </span>
        )}
      </div>
      {event.type === "insider" && (
        <p>
          Mottagare: {event.participantName ?? "spelare"} · Kategori:{" "}
          {event.category
            ? ACTIVITY_CATEGORIES.find(({ id }) => id === event.category)?.label
            : "okänd"}
        </p>
      )}
      {companyIds.length > 0 && (
        <p className="optional-event-companies">
          {companyIds.map(companyName).join(" · ")}
        </p>
      )}
      <p>{event.description}</p>
      {event.type === "press_conference" && seconds === 0 && (
        <p>Tiden är ute. Avsluta eller hoppa över evenemanget.</p>
      )}

      {isScored && (
        <form
          className="lobby-form host-optional-outcomes"
          onSubmit={stageOutcomePreview}
        >
          <fieldset
            disabled={
              !enabled ||
              busy ||
              closed ||
              Boolean(pendingPreview) ||
              Boolean(pendingFinal) ||
              Boolean(pendingSettle)
            }
          >
            <legend>Resultat per bolag</legend>
            {party.state !== "halted" && (
              <p>Pausa handeln innan du fastställer resultatet.</p>
            )}
            {companyIds.map((companyId) => (
              <div key={companyId}>
                <label>
                  {companyName(companyId)}
                  <select
                    value={selections[companyId] ?? ""}
                    onChange={(change) =>
                      setSelections((current) => ({
                        ...current,
                        [companyId]: change.currentTarget.value as
                          "duel" | "custom" | "",
                      }))
                    }
                  >
                    <option value="">Ingen ändring</option>
                    {event.type === "duel" && (
                      <option value="duel">
                        Duellvinst (
                        {percent.format(party.marketRules.impacts.duel / 100)}{" "}
                        %)
                      </option>
                    )}
                    <option value="custom">Egen ändring</option>
                  </select>
                </label>
                {selections[companyId] === "custom" && (
                  <label>
                    Ändring för {companyName(companyId)} (%)
                    <input
                      name={companyId}
                      type="number"
                      step="0.01"
                      min={party.marketRules.minImpactBps / 100}
                      max={party.marketRules.maxImpactBps / 100}
                      required
                    />
                  </label>
                )}
              </div>
            ))}
          </fieldset>
          {!pendingPreview && (
            <button
              type="submit"
              disabled={
                !enabled ||
                busy ||
                closed ||
                party.state !== "halted" ||
                Boolean(pendingFinal) ||
                Boolean(pendingSettle)
              }
            >
              Förhandsgranska resultat
            </button>
          )}
        </form>
      )}

      {pendingPreview && (
        <div className="host-confirm">
          <h3>Förhandsgranskade kurser</h3>
          <ul className="host-records">
            {pendingPreview.preview.changes.map(
              ({ companyId, beforeQuote, quote }) => (
                <li key={companyId}>
                  <strong>{companyName(companyId)}</strong>
                  <span>
                    {units.format(beforeQuote / 100)} →{" "}
                    {units.format(quote / 100)} virtuella SEK
                  </span>
                </li>
              ),
            )}
          </ul>
          <div className="lobby-actions">
            <button
              type="button"
              disabled={!enabled || busy}
              onClick={() => confirmPreviewSettle(pendingPreview)}
            >
              Fastställ resultat
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setPendingPreview(undefined)}
            >
              Ändra resultat
            </button>
          </div>
        </div>
      )}

      {!closed && (
        <div className="lobby-actions">
          {!isScored && (
            <button
              type="button"
              disabled={
                !enabled ||
                busy ||
                Boolean(pendingSettle) ||
                Boolean(pendingFinal)
              }
              onClick={() =>
                setPendingSettle({
                  expectedRevision: party.revision,
                  idempotencyKey: commandKey(),
                })
              }
            >
              Avsluta evenemang
            </button>
          )}
          <button
            type="button"
            disabled={
              !enabled ||
              busy ||
              Boolean(pendingFinal) ||
              Boolean(pendingSettle)
            }
            onClick={() =>
              setPendingFinal({
                action: "skip",
                expectedRevision: party.revision,
                idempotencyKey: commandKey(),
              })
            }
          >
            Hoppa över evenemang
          </button>
          <button
            type="button"
            disabled={
              !enabled ||
              busy ||
              Boolean(pendingFinal) ||
              Boolean(pendingSettle)
            }
            onClick={() =>
              setPendingFinal({
                action: "cancel",
                expectedRevision: party.revision,
                idempotencyKey: commandKey(),
              })
            }
          >
            Avbryt evenemang
          </button>
        </div>
      )}

      {pendingSettle && (
        <div className="host-confirm">
          <p>Evenemanget markeras som avslutat. Inga kurser ändras.</p>
          {staleSettle && (
            <p role="status">
              Börsläget har ändrats. Avbryt och öppna bekräftelsen igen.
            </p>
          )}
          <div className="lobby-actions">
            <button
              type="button"
              disabled={!enabled || busy || staleSettle}
              onClick={() => confirmSettle(pendingSettle)}
            >
              Bekräfta avslut
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setPendingSettle(undefined)}
            >
              Avbryt
            </button>
          </div>
        </div>
      )}

      {pendingFinal && (
        <div className="host-confirm">
          <p>
            {pendingFinal.action === "skip"
              ? "Evenemanget hoppas över utan kursändring."
              : "Evenemanget avbryts utan kursändring."}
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
              {pendingFinal.action === "skip"
                ? "Bekräfta överhoppning"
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

      {feedback &&
        (feedback.error ? (
          <p role="alert">{feedback.text}</p>
        ) : (
          <output>{feedback.text}</output>
        ))}
    </li>
  );
}

export function HostOptionalEvents({
  snapshot,
  enabled,
  request,
  refresh,
}: Readonly<OptionalEventProps>) {
  const { party, participants, optionalEvents } = snapshot;
  const settings = party.marketRules.optionalEvents;
  const enabledTypes = OPTIONAL_EVENT_TYPES.filter((type) => settings[type]);
  const [selectedType, setSelectedType] =
    useState<OptionalEventType>("insider");
  const activeType = enabledTypes.includes(selectedType)
    ? selectedType
    : enabledTypes[0];
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const active = optionalEvents.filter(({ state }) => state === "active");
  const history = optionalEvents
    .filter(({ state }) => state !== "active")
    .toReversed()
    .slice(0, 10);
  const closed = party.state === "closed" || party.state === "archived";

  async function launch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeType || !enabled || running.current) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const base = { type: activeType, idempotencyKey: commandKey() };
    let payload: Record<string, unknown>;
    if (activeType === "insider") {
      payload = {
        ...base,
        participantId: formString(form, "participantId"),
        category: formString(form, "category"),
      };
    } else if (activeType === "press_conference") {
      payload = {
        ...base,
        companyId: formString(form, "companyId"),
      };
    } else {
      const title = formString(form, "title").trim();
      payload = {
        ...base,
        companyIds: form.getAll("companyIds").map(String),
        ...(title ? { title } : {}),
      };
    }
    running.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      await request("optional-events/launch", payload);
      formElement.reset();
      setFeedback({ text: "Evenemanget startade.", error: false });
      refresh();
    } catch (error) {
      setFeedback({
        text:
          error instanceof Error
            ? error.message
            : "Evenemanget kunde inte startas.",
        error: true,
      });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <section
      className="lobby-panel host-control-panel host-optional-events"
      aria-labelledby="host-optional-events-heading"
    >
      <h2 id="host-optional-events-heading">Valfria evenemang</h2>
      {enabledTypes.length === 0 && (
        <p>
          Inga av de här valfria evenemangen är aktiverade. Aktivera dem i
          börsreglerna innan handeln öppnas för att kunna starta dem.
        </p>
      )}
      {active.length > 0 && (
        <ul className="optional-event-list">
          {active.map((event) => (
            <OptionalEventCard
              key={event.id}
              event={event}
              snapshot={snapshot}
              enabled={enabled}
              request={request}
              refresh={refresh}
            />
          ))}
        </ul>
      )}
      {enabledTypes.length > 0 && activeType && !closed && (
        <form className="lobby-form" onSubmit={launch} key={activeType}>
          <label>
            Evenemangstyp
            <select
              value={activeType}
              onChange={(change) =>
                setSelectedType(change.currentTarget.value as OptionalEventType)
              }
            >
              {enabledTypes.map((type) => (
                <option key={type} value={type}>
                  {OPTIONAL_EVENT_TEMPLATES[type].label}
                </option>
              ))}
            </select>
          </label>
          <p className="host-hint">
            {OPTIONAL_EVENT_TEMPLATES[activeType].description}
          </p>
          {activeType === "insider" && (
            <>
              <label>
                Spelare{" "}
                <select name="participantId" required>
                  {participants.map((participant) => (
                    <option key={participant.id} value={participant.id}>
                      {participant.name}
                      {participant.companyName
                        ? ` · ${participant.companyName}`
                        : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Aktivitetskategori
                <select name="category" required>
                  {ACTIVITY_CATEGORIES.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.label}
                    </option>
                  ))}
                </select>
              </label>
              <p className="host-hint">
                Endast den valda spelaren och värden ser kategorin. Resultat och
                privata kurser delas aldrig.
              </p>
            </>
          )}
          {activeType === "press_conference" && (
            <>
              <label>
                Bolag
                <select name="companyId" required>
                  {party.companies.map((company) => (
                    <option key={company.id} value={company.id}>
                      {company.name}
                    </option>
                  ))}
                </select>
              </label>
              <p className="host-hint">
                Timern räknar ner 30 sekunder. Värden avslutar eller hoppar över
                evenemanget.
              </p>
            </>
          )}
          {(activeType === "duel" || activeType === "alliance") && (
            <fieldset>
              <legend>Deltagande bolag (minst två)</legend>
              {party.companies.map((company) => (
                <label key={company.id} className="host-check">
                  <input type="checkbox" name="companyIds" value={company.id} />{" "}
                  {company.name}
                </label>
              ))}
              <label>
                Eget namn (valfritt)
                <input name="title" maxLength={140} />
              </label>
              <p className="host-hint">
                Frivilligt evenemang. Resultatet förhandsgranskas och kräver
                pausad handel.
              </p>
            </fieldset>
          )}
          <button type="submit" disabled={!enabled || busy}>
            Starta evenemang
          </button>
        </form>
      )}
      {feedback && (
        <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>
      )}
      {history.length > 0 && (
        <details>
          <summary>Tidigare evenemang ({history.length})</summary>
          <ul className="host-records">
            {history.map((event) => (
              <li key={event.id}>
                <p>
                  {event.title} ·{" "}
                  {optionalEventStateLabel(event.state, event.type)}
                  {event.type === "insider" && event.category
                    ? ` · ${ACTIVITY_CATEGORIES.find(({ id }) => id === event.category)?.label ?? event.category}`
                    : ""}
                </p>
                {event.finalizeReason && <span>{event.finalizeReason}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
