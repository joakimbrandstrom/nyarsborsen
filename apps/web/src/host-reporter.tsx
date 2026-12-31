import {
  REPORTER_MAX_DISPLAY_SECONDS,
  REPORTER_MIN_DISPLAY_SECONDS,
} from "@nyarsborsen/shared";
import type { HostSnapshot } from "@nyarsborsen/shared/live";
import { useState, type FormEvent } from "react";
import { commandKey, useCommand } from "./use-command.js";

interface HostReporterProps {
  readonly snapshot: HostSnapshot;
  readonly enabled: boolean;
  readonly request: <Result>(path: string, payload: unknown) => Promise<Result>;
  readonly refresh: () => void;
}

const eventTime = new Intl.DateTimeFormat("sv-SE", {
  hour: "2-digit",
  minute: "2-digit",
});

function sourceLabel(source: "llm" | "template"): string {
  return source === "llm" ? "AI-modell" : "Svensk mall";
}

function nextReportLabel(
  settings: HostSnapshot["reporter"]["settings"],
  nextScheduledAt: string | null,
): string {
  if (!settings.enabled) return "Börsreportern är avstängd.";
  if (!nextScheduledAt) {
    return "Automatiska rapporter schemaläggs när börsen är öppen.";
  }
  return `Nästa automatiska rapport tidigast ${eventTime.format(
    new Date(nextScheduledAt),
  )}.`;
}

function messageStatusLabel(
  message: HostSnapshot["reporter"]["messages"][number],
  activeMessageId: string | undefined,
): string {
  if (message.id === activeMessageId) return "Visas";
  if (message.dismissed) return "Dold";
  return "Tidigare";
}

export function HostReporter({
  snapshot,
  enabled,
  request,
  refresh,
}: Readonly<HostReporterProps>) {
  const reporter = snapshot.reporter;
  const { settings } = reporter;
  const { busy, feedback, runAction } = useCommand();
  const [error, setError] = useState("");

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const form = new FormData(event.currentTarget);
    const minMinutes = Number(form.get("minMinutes"));
    const maxMinutes = Number(form.get("maxMinutes"));
    const displaySeconds = Number(form.get("displaySeconds"));
    if (
      !Number.isFinite(minMinutes) ||
      !Number.isFinite(maxMinutes) ||
      minMinutes <= 0 ||
      maxMinutes <= 0
    ) {
      setError("Ange giltiga intervall i minuter.");
      return;
    }
    if (
      !Number.isInteger(displaySeconds) ||
      displaySeconds < REPORTER_MIN_DISPLAY_SECONDS ||
      displaySeconds > REPORTER_MAX_DISPLAY_SECONDS
    ) {
      setError(
        `Ange en visningstid mellan ${REPORTER_MIN_DISPLAY_SECONDS} och ${REPORTER_MAX_DISPLAY_SECONDS} sekunder.`,
      );
      return;
    }
    const next = {
      enabled: form.has("enabled"),
      quiet: form.has("quiet"),
      minIntervalSeconds: Math.round(minMinutes * 60),
      maxIntervalSeconds: Math.round(maxMinutes * 60),
      displaySeconds,
    };
    void runAction(async () => {
      await request("reporter/settings", next);
      refresh();
    }, "Reporterinställningarna sparades.");
  }

  function trigger() {
    setError("");
    void runAction(async () => {
      await request("reporter/trigger", { idempotencyKey: commandKey() });
      refresh();
    }, "En ny rapport skickades till börstavlan.");
  }

  function dismiss(messageId: string) {
    setError("");
    void runAction(async () => {
      await request("reporter/dismiss", { messageId });
      refresh();
    }, "Rapporten döljs nu på börstavlan.");
  }

  return (
    <section className="lobby-panel host-control-panel">
      <h2>Börsreporter</h2>
      <p>
        En fiktiv börsreporter kan dyka upp i bild på TV:n med korta svenska
        nyhetsflashar. Reportern läser bara offentliga, fastställda fakta och
        kan aldrig påverka kurser, handel eller spelet.
      </p>
      <p className="host-hint">
        {reporter.llmConfigured
          ? "En lokal AI-modell är konfigurerad på servern. Textvalidering och en svensk reservmall skyddar innehållet."
          : "Ingen AI-modell är konfigurerad. Reportern använder en deterministisk svensk mall (demoläge utan AI)."}
      </p>
      <p className="host-hint">
        När börsen stängs skapar reportern en slutrapport som visas som en
        rymdopera-crawl på TV:n innan slutresultatet visas.
      </p>
      <form
        className="lobby-form"
        onSubmit={save}
        key={JSON.stringify(settings)}
      >
        <fieldset disabled={!enabled || busy}>
          <legend>Reporterinställningar</legend>
          <label className="host-check">
            <input
              type="checkbox"
              name="enabled"
              defaultChecked={settings.enabled}
            />{" "}
            Aktivera börsreportern
          </label>
          <label className="host-check">
            <input
              type="checkbox"
              name="quiet"
              defaultChecked={settings.quiet}
            />{" "}
            Tyst läge (pausa automatiska rapporter)
          </label>
          <div className="host-grid">
            <label>
              Kortaste intervall (minuter){" "}
              <input
                type="number"
                name="minMinutes"
                required
                min="0.5"
                max="60"
                step="0.5"
                defaultValue={settings.minIntervalSeconds / 60}
              />
            </label>
            <label>
              Längsta intervall (minuter){" "}
              <input
                type="number"
                name="maxMinutes"
                required
                min="0.5"
                max="60"
                step="0.5"
                defaultValue={settings.maxIntervalSeconds / 60}
              />
            </label>
            <label>
              Visningstid (sekunder){" "}
              <input
                type="number"
                name="displaySeconds"
                required
                min={REPORTER_MIN_DISPLAY_SECONDS}
                max={REPORTER_MAX_DISPLAY_SECONDS}
                step="1"
                defaultValue={settings.displaySeconds}
              />
            </label>
          </div>
        </fieldset>
        <button type="submit" disabled={!enabled || busy}>
          Spara reporterinställningar
        </button>
      </form>
      <div className="lobby-actions">
        <button
          type="button"
          disabled={!enabled || busy || !settings.enabled}
          onClick={trigger}
        >
          Skicka rapport nu
        </button>
        {reporter.activeMessage && (
          <button
            type="button"
            disabled={!enabled || busy}
            onClick={() => dismiss(reporter.activeMessage!.id)}
          >
            Dölj aktuell rapport
          </button>
        )}
      </div>
      <p className="host-hint">
        {nextReportLabel(settings, reporter.nextScheduledAt)}
      </p>
      {reporter.activeMessage && (
        <div className="host-confirm">
          <p>
            <strong>{reporter.activeMessage.headline}</strong>
          </p>
          <p>{reporter.activeMessage.report}</p>
          <p className="host-hint">
            {sourceLabel(reporter.activeMessage.source)} · skickad{" "}
            {eventTime.format(new Date(reporter.activeMessage.createdAt))}
          </p>
        </div>
      )}
      {reporter.closingPending && (
        <p role="status">Slutrapporten skrivs och förbereds för TV:n…</p>
      )}
      {reporter.closingReport && (
        <div className="host-confirm">
          <p>
            <strong>Slutrapport: {reporter.closingReport.headline}</strong>
          </p>
          <p>{reporter.closingReport.report}</p>
          <p className="host-hint">
            {sourceLabel(reporter.closingReport.source)} · visas i{" "}
            {settings.displaySeconds} sekunder före slutresultatet.
          </p>
        </div>
      )}
      {reporter.messages.length > 0 && (
        <>
          <h3>Senaste rapporter</h3>
          <ul className="host-records">
            {reporter.messages.map((message) => (
              <li key={message.id}>
                <p>
                  <time dateTime={message.createdAt}>
                    {eventTime.format(new Date(message.createdAt))}
                  </time>{" "}
                  · {message.headline} · {sourceLabel(message.source)} ·{" "}
                  {messageStatusLabel(message, reporter.activeMessage?.id)}
                </p>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {feedback && (
        <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>
      )}
    </section>
  );
}
