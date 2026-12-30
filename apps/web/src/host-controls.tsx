import {
  MARKET_IMPACT_KEYS,
  OPTIONAL_EVENT_SETTING_KEYS,
  OPTIONAL_EVENT_SETTING_LABELS,
  type ActivityDifficulty,
  type LastPlaceChoice,
  type MarketRules,
} from "@nyarsborsen/shared";
import type {
  GameSummary,
  HostSnapshot,
  MarketNews,
  MarketSummary,
} from "@nyarsborsen/shared/live";
import type {
  DividendPreview,
  HostDividend,
} from "@nyarsborsen/shared/dividends";
import type { LobbyHost, PublicCompany } from "@nyarsborsen/shared/lobby";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  activityDifficultyOptions,
  activityRankingExamples,
  availableRankingOutcomes,
  DEFAULT_HOST_ACTIVITY_DIFFICULTY,
  difficultyLabels,
  formatActivityPercent,
  formatGamePlacement,
  gameOutcomeLabel,
  isRankOutcome,
  rankingLabels,
  type RankingOutcome,
} from "./activity-results.js";
import { correctionPresetOptions } from "./correction-presets.js";
import {
  INVALID_DIVIDEND_AMOUNT_MESSAGE,
  parseDividendAmount,
} from "./dividend-input.js";
import { HostOptionalEvents } from "./host-optional-events.js";
import { HostReporter } from "./host-reporter.js";
import { HostShareholderMeetings } from "./host-shareholder-meetings.js";
import { formString } from "./form-value.js";
import { CompanySelect } from "./company-select.js";
import { commandKey, useCommand } from "./use-command.js";
import {
  eventTime,
  formatMinor,
  impactLabels,
  minorUnits as units,
} from "./market-format.js";
import "./host-controls.css";

type HostRequest = <Result>(path: string, payload: unknown) => Promise<Result>;
type PreviewChange = MarketNews["changes"][number] & {
  outcome: string;
  baseImpactBps: number;
  impactBps: number;
  lastPlace: boolean;
  lastPlaceChoice: LastPlaceChoice | null;
};
type DisplayChange = MarketNews["changes"][number] & {
  outcome?: string;
  baseImpactBps?: number;
  impactBps?: number;
  lastPlace?: boolean;
  lastPlaceChoice?: LastPlaceChoice | null;
};
type Preview = { revision: number; changes: PreviewChange[] };
type Pending<T> = { input: T; preview: Preview; idempotencyKey: string };
type Outcome = RankingOutcome | "custom";
type GameOutcome = {
  companyId: string;
  outcome: Outcome;
  impactBps?: number;
  lastPlace?: boolean;
  lastPlaceChoice?: LastPlaceChoice;
};

function useHostCommand() {
  const { busy, feedback, runAction } = useCommand();
  return {
    busy,
    run: runAction,
    feedback: feedback && (
      <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>
    ),
  };
}

function ControlPanel({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="lobby-panel host-control-panel">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function marketStatusLabel(partyState: HostSnapshot["party"]["state"]): string {
  if (partyState === "lobby") return "Öppna handeln";
  if (partyState === "open") return "Pausa handeln";
  return "Återuppta handeln";
}

function statusConfirmMessage(
  partyState: HostSnapshot["party"]["state"],
  pendingState: "open" | "halted",
  activityName: string | undefined,
): string {
  if (partyState === "lobby") {
    return "När handeln öppnar låses deltagarlistan och börsreglerna.";
  }
  if (pendingState === "halted") {
    return "Spelarna kan inte handla medan börsen är pausad.";
  }
  if (activityName) {
    return `Handeln kan inte öppnas medan aktiviteten "${activityName}" pågår. Avsluta eller avbryt aktiviteten först.`;
  }
  return "Spelarna kan handla till de aktuella kurserna.";
}

function activityStatusText(game: GameSummary): string {
  if (game.state === "cancelled") return "Inställd";
  if (game.activityState === "closed") {
    return game.state === "settled" ? "Fastställd · Avslutad" : "Avslutad";
  }
  if (game.activityState === "active") {
    return game.state === "settled"
      ? "Fastställd · Aktivitet pågår"
      : "Aktivitet pågår";
  }
  return game.state === "settled" ? "Fastställd" : "Väntar på resultat";
}

function StatusControl({
  snapshot,
  request,
  refresh,
  enabled,
}: HostControlProps) {
  const { party } = snapshot;
  const { busy, run, feedback } = useHostCommand();
  const [pending, setPending] = useState<{
    from: typeof party.state;
    state: "open" | "halted";
    idempotencyKey: string;
    reason?: string;
  }>();
  const next = party.state === "open" ? "halted" : "open";
  const activityHalt =
    party.marketStatus?.activityHalt === true
      ? party.marketStatus.activeActivity
      : null;
  const label = marketStatusLabel(party.state);
  const reopenBlocked = next === "open" && Boolean(activityHalt);
  if (party.state === "closed" || party.state === "archived") return null;

  function stage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(
      new FormData(event.currentTarget).get("reason") ?? "",
    ).trim();
    setPending({
      from: party.state,
      state: next,
      idempotencyKey: commandKey(),
      reason: reason || undefined,
    });
  }

  return (
    <ControlPanel title="Handel">
      {pending?.from === party.state ? (
        <div className="host-confirm">
          <p>
            {statusConfirmMessage(
              party.state,
              pending.state,
              activityHalt?.name,
            )}
          </p>
          <div className="lobby-actions">
            <button
              type="button"
              disabled={!enabled || busy || reopenBlocked}
              onClick={() =>
                void run(async () => {
                  const { state, idempotencyKey, reason } = pending;
                  await request("market/status", {
                    state,
                    idempotencyKey,
                    reason,
                  });
                  setPending(undefined);
                  refresh();
                }, "Handelsläget uppdaterades.")
              }
            >
              Bekräfta {next === "halted" ? "paus" : "öppning"}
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
        <form className="lobby-form" onSubmit={stage}>
          <label>
            Anledning till ändringen (valfri)
            <input name="reason" maxLength={240} />
          </label>
          <button
            type="submit"
            disabled={
              !enabled ||
              busy ||
              reopenBlocked ||
              (party.state === "lobby" && snapshot.participants.length === 0)
            }
          >
            {label}
          </button>
        </form>
      )}
      {party.state === "lobby" && snapshot.participants.length === 0 && (
        <p>Minst en deltagare behöver gå med.</p>
      )}
      {activityHalt && (
        <p>
          Handel pausad – aktivitet pågår: {activityHalt.name}. Avsluta eller
          avbryt aktiviteten för att kunna öppna handeln igen.
        </p>
      )}
      {feedback}
    </ControlPanel>
  );
}

function ClosingControl({
  snapshot,
  request,
  refresh,
  enabled,
}: HostControlProps) {
  const { party, finalResults } = snapshot;
  const { busy, run, feedback } = useHostCommand();
  const [pending, setPending] = useState<{
    expectedRevision: number;
    idempotencyKey: string;
  }>();
  if (party.state === "lobby") return null;

  async function download() {
    const summary = await request<MarketSummary>("market/export", undefined);
    const file = new Blob([JSON.stringify(summary, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = "nyarsborsen-slutresultat.json";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  if (party.state === "closed" || party.state === "archived") {
    return (
      finalResults && (
        <ControlPanel title="Slutresultat">
          <p>Slutkurserna och utmärkelserna visas på börstavlan.</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(download)}
          >
            Hämta slutresultat (JSON)
          </button>
          {feedback}
        </ControlPanel>
      )
    );
  }

  const isStale = pending && pending.expectedRevision !== party.revision;
  return (
    <ControlPanel title="Stängning">
      {pending ? (
        <div className="host-confirm">
          <p>
            Handeln stängs permanent. Slutkurser och placeringar låses och
            utmärkelserna visas på TV.
          </p>
          {isStale && (
            <p role="status">
              Börsläget har ändrats. Avbryt och öppna bekräftelsen igen.
            </p>
          )}
          <div className="lobby-actions">
            <button
              type="button"
              disabled={!enabled || busy || isStale}
              onClick={() =>
                void run(async () => {
                  await request("market/close", pending);
                  setPending(undefined);
                  refresh();
                }, "Börsen stängdes.")
              }
            >
              Bekräfta stängning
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
        <button
          type="button"
          disabled={!enabled || busy}
          onClick={() =>
            setPending({
              expectedRevision: party.revision,
              idempotencyKey: commandKey(),
            })
          }
        >
          Stäng börsen
        </button>
      )}
      {feedback}
    </ControlPanel>
  );
}

function RestartControl({
  snapshot,
  request,
  refresh,
  enabled,
  onNewGame,
}: Readonly<HostControlProps>) {
  const { party, nextGame } = snapshot;
  const { busy, run, feedback } = useHostCommand();
  const [pending, setPending] = useState<{
    expectedRevision: number;
    idempotencyKey: string;
    name: string;
    shareNextGame: boolean;
  }>();
  if (party.state !== "closed" && party.state !== "archived") return null;

  if (nextGame) {
    return (
      <ControlPanel title="Nytt spel">
        <p>
          Ett nytt spel är redan startat: <strong>{nextGame.name}</strong>{" "}
          (spelkod {nextGame.joinCode}).
        </p>
        <a href={`/host?party=${encodeURIComponent(nextGame.partyId)}`}>
          Öppna det nya sällskapet
        </a>
        <label className="host-check">
          <input
            type="checkbox"
            checked={nextGame.visible}
            disabled={!enabled || busy}
            onChange={(event) => {
              const next = event.target.checked;
              void run(
                async () => {
                  await request("next-game-link", { visible: next });
                  refresh();
                },
                next
                  ? "Länken visas nu på den gamla spelplanen."
                  : "Länken visas inte längre.",
              );
            }}
          />{" "}
          Visa ”Gå med i nästa spel” på den gamla börstavlan och spelarnas vyer
        </label>
        {feedback}
      </ControlPanel>
    );
  }

  const isStale = pending && pending.expectedRevision !== party.revision;
  return (
    <ControlPanel title="Nytt spel">
      {pending ? (
        <div className="host-confirm">
          <p>
            Ett nytt, oberoende spel skapas med ny spelkod och tom lobby. Det
            här spelets slutresultat, historik och sessioner behålls
            oförändrade.
          </p>
          <label>
            Namn på nytt sällskap{" "}
            <input
              value={pending.name}
              maxLength={80}
              disabled={busy}
              onChange={(event) =>
                setPending({ ...pending, name: event.target.value })
              }
            />
          </label>
          <p>
            Reglerna och det valda innehållet återanvänds. Du kan ändra dem i
            den nya lobbyn innan nästa börs öppnar.
          </p>
          <label className="host-check">
            <input
              type="checkbox"
              checked={pending.shareNextGame}
              disabled={busy}
              onChange={(event) =>
                setPending({
                  ...pending,
                  shareNextGame: event.target.checked,
                })
              }
            />{" "}
            Visa ”Gå med i nästa spel” på den gamla börstavlan och spelarnas
            vyer
          </label>
          {isStale && (
            <output>
              Börsläget har ändrats. Avbryt och öppna bekräftelsen igen.
            </output>
          )}
          <div className="lobby-actions">
            <button
              type="button"
              disabled={
                !enabled || busy || isStale || pending.name.trim().length === 0
              }
              onClick={() =>
                void run(async () => {
                  const { token, ...nextSnapshot } = await request<
                    LobbyHost & { token: string }
                  >("restart", pending);
                  setPending(undefined);
                  onNewGame(nextSnapshot, token);
                })
              }
            >
              Bekräfta nytt spel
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
        <>
          <p>
            Starta ett nytt, separat spel. Det avslutade spelet stängs aldrig
            upp igen och dess resultat och historik bevaras.
          </p>
          <button
            type="button"
            disabled={!enabled || busy}
            onClick={() =>
              setPending({
                expectedRevision: party.revision,
                idempotencyKey: commandKey(),
                name: party.name,
                shareNextGame: true,
              })
            }
          >
            Starta nytt spel
          </button>
        </>
      )}
      {feedback}
    </ControlPanel>
  );
}

function RuleControl({
  snapshot,
  request,
  refresh,
  enabled,
}: HostControlProps) {
  const { party } = snapshot;
  const rules = party.marketRules;
  const { busy, run, feedback } = useHostCommand();

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const minor = (name: string) => Math.round(Number(form.get(name)) * 100);
    const impacts = Object.fromEntries(
      MARKET_IMPACT_KEYS.map((key) => [key, minor(key)]),
    ) as MarketRules["impacts"];
    const input: MarketRules = {
      impacts,
      initialQuote: minor("initialQuote"),
      initialCash: minor("initialCash"),
      floor: minor("floor"),
      minImpactBps: minor("minImpactBps"),
      maxImpactBps: minor("maxImpactBps"),
      lastPlacePenalty: form.has("lastPlacePenalty"),
      dividendsEnabled: form.has("dividendsEnabled"),
      optionalEvents: {
        insider: form.has("optionalEvent:insider"),
        press_conference: form.has("optionalEvent:press_conference"),
        duel: form.has("optionalEvent:duel"),
        alliance: form.has("optionalEvent:alliance"),
        general_meeting: form.has("optionalEvent:general_meeting"),
      },
    };
    void run(async () => {
      await request("market/rules", input);
      refresh();
    }, "Reglerna sparades.");
  }

  return (
    <ControlPanel title="Börsregler">
      {party.state !== "lobby" ? (
        <div>
          <p>Reglerna låstes när handeln öppnade.</p>
          <p>
            Startkurs {units.format(rules.initialQuote / 100)} · Kursgolv{" "}
            {units.format(rules.floor / 100)} virtuella SEK
          </p>
          <p>
            Tillåten kursändring {rules.minImpactBps / 100} % till{" "}
            {rules.maxImpactBps / 100} %
          </p>
          <p>
            Utdelningar: {rules.dividendsEnabled ? "aktiverade" : "avstängda"}
          </p>
          <ul className="host-records">
            {MARKET_IMPACT_KEYS.filter(
              (key) => key !== "last" || rules.lastPlacePenalty,
            ).map((key) => (
              <li key={key}>
                {impactLabels[key]} {units.format(rules.impacts[key] / 100)} %
              </li>
            ))}
          </ul>
          <p>
            Valfria evenemang:{" "}
            {OPTIONAL_EVENT_SETTING_KEYS.some(
              (key) => rules.optionalEvents[key],
            )
              ? OPTIONAL_EVENT_SETTING_KEYS.filter(
                  (key) => rules.optionalEvents[key],
                )
                  .map((key) => OPTIONAL_EVENT_SETTING_LABELS[key])
                  .join(", ")
              : "avstängda"}
          </p>
        </div>
      ) : (
        <form
          className="lobby-form"
          onSubmit={save}
          key={JSON.stringify(rules)}
        >
          <div className="host-grid">
            <label>
              Startkurs (virtuella SEK)
              <input
                name="initialQuote"
                type="number"
                required
                min="0.01"
                step="0.01"
                defaultValue={rules.initialQuote / 100}
              />
            </label>
            <label>
              Startkassa (virtuella SEK)
              <input
                name="initialCash"
                type="number"
                required
                min="0"
                step="0.01"
                defaultValue={rules.initialCash / 100}
              />
            </label>
            <label>
              Kursgolv (virtuella SEK)
              <input
                name="floor"
                type="number"
                required
                min="0.01"
                step="0.01"
                defaultValue={rules.floor / 100}
              />
            </label>
            <label>
              Minsta ändring (%)
              <input
                name="minImpactBps"
                type="number"
                required
                min="-100"
                max="0"
                step="0.01"
                defaultValue={rules.minImpactBps / 100}
              />
            </label>
            <label>
              Största ändring (%)
              <input
                name="maxImpactBps"
                type="number"
                required
                min="0"
                max="100"
                step="0.01"
                defaultValue={rules.maxImpactBps / 100}
              />
            </label>
          </div>
          <fieldset>
            <legend>Ändring per resultat (%)</legend>
            <div className="host-grid">
              {MARKET_IMPACT_KEYS.map((key) => (
                <label key={key}>
                  {impactLabels[key]}
                  <input
                    name={key}
                    type="number"
                    required
                    min="-100"
                    max="100"
                    step="0.01"
                    defaultValue={rules.impacts[key] / 100}
                  />
                </label>
              ))}
            </div>
            <label className="host-check">
              <input
                name="lastPlacePenalty"
                type="checkbox"
                defaultChecked={rules.lastPlacePenalty}
              />{" "}
              Använd sistaplatsavdrag
            </label>
            <p className="host-hint">
              Sistaplatsavdraget gäller den faktiska sistaplatsen och är inte
              samma sak som tiondeplatsen. Om både en placering och
              sistaplatsavdraget gäller väljer värden vilken kursverkan som
              används; de staplas aldrig automatiskt.
            </p>
            <label className="host-check">
              <input
                name="dividendsEnabled"
                type="checkbox"
                defaultChecked={rules.dividendsEnabled}
              />{" "}
              Aktivera virtuella utdelningar
            </label>
          </fieldset>
          <fieldset>
            <legend>Valfria evenemang (avstängda som standard)</legend>
            {OPTIONAL_EVENT_SETTING_KEYS.map((key) => (
              <label key={key} className="host-check">
                <input
                  name={`optionalEvent:${key}`}
                  type="checkbox"
                  defaultChecked={rules.optionalEvents[key]}
                />{" "}
                {OPTIONAL_EVENT_SETTING_LABELS[key]}
              </label>
            ))}
          </fieldset>
          <button type="submit" disabled={!enabled || busy}>
            Spara börsregler
          </button>
        </form>
      )}
      {feedback}
    </ControlPanel>
  );
}

function PriceChanges({
  companies,
  changes,
}: {
  companies: PublicCompany[];
  changes: readonly DisplayChange[];
}) {
  return (
    <ul className="host-records">
      {changes.map((change) => {
        const company = companies.find(({ id }) => id === change.companyId);
        const lastChoice = !change.lastPlace
          ? ""
          : change.lastPlaceChoice === "penalty"
            ? " · Sistaplatsavdrag valt"
            : " · Placeringens kursverkan vald";
        const outcomeLabel =
          change.outcome === undefined
            ? ""
            : `${gameOutcomeLabel(change.outcome)}${lastChoice} · `;
        const impact =
          change.baseImpactBps !== undefined && change.impactBps !== undefined
            ? `Bas ${formatActivityPercent(change.baseImpactBps)} · Effekt ${formatActivityPercent(change.impactBps)} · `
            : "";
        return (
          <li key={change.companyId}>
            <strong>
              {company ? `${company.name} (Vd: ${company.ceoName})` : "Bolag"}
            </strong>
            <span>
              {outcomeLabel}
              {impact}
              {units.format(change.beforeQuote / 100)} →{" "}
              {units.format(change.quote / 100)} virtuella SEK
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function GameResults({
  game,
  snapshot,
  request,
  refresh,
  enabled,
}: HostControlProps & { game: GameSummary }) {
  const { party } = snapshot;
  const { busy, run, feedback } = useHostCommand();
  const [selections, setSelections] = useState<Record<string, Outcome | "">>(
    {},
  );
  const [lastPlace, setLastPlace] = useState<Record<string, boolean>>({});
  const [lastPlaceChoices, setLastPlaceChoices] = useState<
    Record<string, LastPlaceChoice | "">
  >({});
  const [difficulty, setDifficulty] = useState<ActivityDifficulty>(
    DEFAULT_HOST_ACTIVITY_DIFFICULTY,
  );
  const [pending, setPending] =
    useState<
      Pending<{ outcomes: GameOutcome[]; difficulty: ActivityDifficulty }>
    >();
  const companyCount = party.companies.length;
  const outcomes: Outcome[] = [
    ...availableRankingOutcomes(party.marketRules, companyCount),
    "custom",
  ];
  const rankingExamples = activityRankingExamples(
    party.marketRules,
    difficulty,
    companyCount,
  );
  const missingLastPlaceChoice = party.companies.some(
    ({ id }) =>
      isRankOutcome(selections[id] ?? "") &&
      lastPlace[id] &&
      !lastPlaceChoices[id],
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (missingLastPlaceChoice) return;
    const form = new FormData(event.currentTarget);
    const input = {
      outcomes: party.companies.flatMap(({ id }): GameOutcome[] => {
        const outcome = selections[id];
        if (!outcome) return [];
        if (outcome === "custom") {
          return [
            {
              companyId: id,
              outcome,
              impactBps: Math.round(Number(form.get(id)) * 100),
            },
          ];
        }
        const entry: GameOutcome = { companyId: id, outcome };
        if (
          isRankOutcome(outcome) &&
          party.marketRules.lastPlacePenalty &&
          lastPlace[id]
        ) {
          entry.lastPlace = true;
          const choice = lastPlaceChoices[id];
          if (choice === "rank" || choice === "penalty") {
            entry.lastPlaceChoice = choice;
          }
        }
        return [entry];
      }),
      difficulty,
    };
    void run(async () => {
      const preview = await request<Preview>(`games/${game.id}/preview`, input);
      setPending({ preview, input, idempotencyKey: commandKey() });
    });
  }

  return (
    <details className="host-activity">
      <summary>{game.name}</summary>
      <form className="lobby-form" onSubmit={submit}>
        <fieldset disabled={busy || Boolean(pending)}>
          <legend>
            Välj resultat per bolag. Flera bolag kan dela en placering.
          </legend>
          <label>
            Svårighetsgrad{" "}
            <select
              name="difficulty"
              value={difficulty}
              onChange={(event) =>
                setDifficulty(event.currentTarget.value as ActivityDifficulty)
              }
            >
              {activityDifficultyOptions.map((option) => (
                <option key={option} value={option}>
                  {difficultyLabels[option]}
                </option>
              ))}
            </select>
          </label>
          <p className="host-hint">
            Svårighetsgraden påverkar bara förvalda resultat. Egen ändring anges
            i exakta procent och påverkas inte av svårighetsgraden.
          </p>
          <div className="host-ranking-reference">
            <p>
              Resultat och kursverkan (konfigurerade procent och exempel från
              startkursen):
            </p>
            <ul className="host-records">
              {rankingExamples.map((row) => (
                <li key={row.outcome}>
                  <span>
                    {rankingLabels[row.outcome]}:{" "}
                    {formatActivityPercent(row.configuredImpactBps)}
                    {row.effectiveImpactBps !== row.configuredImpactBps
                      ? ` → ${formatActivityPercent(row.effectiveImpactBps)}`
                      : ""}{" "}
                    · {difficultyLabels[difficulty]}
                    {row.example
                      ? ` · exempel ${units.format(row.example.beforeQuote / 100)} → ${units.format(row.example.afterQuote / 100)} virtuella SEK`
                      : " · exempel saknas"}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div className="host-grid">
            {party.companies.map((company) => (
              <div key={company.id}>
                <label>
                  {company.name}
                  <select
                    value={selections[company.id] ?? ""}
                    onChange={(event) => {
                      const value = event.currentTarget.value as Outcome | "";
                      setSelections((current) => ({
                        ...current,
                        [company.id]: value,
                      }));
                      if (!isRankOutcome(value)) {
                        setLastPlace((current) => ({
                          ...current,
                          [company.id]: false,
                        }));
                        setLastPlaceChoices((current) => ({
                          ...current,
                          [company.id]: "",
                        }));
                      }
                    }}
                  >
                    <option value="">Ingen ändring</option>
                    {outcomes.map((outcome) => (
                      <option key={outcome} value={outcome}>
                        {outcome === "custom"
                          ? "Egen ändring"
                          : impactLabels[outcome]}
                      </option>
                    ))}
                  </select>
                </label>
                {isRankOutcome(selections[company.id] ?? "") &&
                  party.marketRules.lastPlacePenalty && (
                    <>
                      <label className="host-check">
                        <input
                          type="checkbox"
                          checked={Boolean(lastPlace[company.id])}
                          onChange={(event) => {
                            const checked = event.currentTarget.checked;
                            setLastPlace((current) => ({
                              ...current,
                              [company.id]: checked,
                            }));
                            if (!checked) {
                              setLastPlaceChoices((current) => ({
                                ...current,
                                [company.id]: "",
                              }));
                            }
                          }}
                        />{" "}
                        {company.name} var också sist
                      </label>
                      {lastPlace[company.id] && (
                        <label>
                          Kursverkan för sistaplatsen i {company.name}
                          <select
                            required
                            value={lastPlaceChoices[company.id] ?? ""}
                            onChange={(event) =>
                              setLastPlaceChoices((current) => ({
                                ...current,
                                [company.id]: event.currentTarget.value as
                                  LastPlaceChoice | "",
                              }))
                            }
                          >
                            <option value="" disabled>
                              Välj kursverkan
                            </option>
                            <option value="rank">
                              Placeringens kursverkan
                            </option>
                            <option value="penalty">Sistaplatsavdraget</option>
                          </select>
                        </label>
                      )}
                    </>
                  )}
                {selections[company.id] === "custom" && (
                  <label>
                    Ändring för {company.name} (%)
                    <input
                      name={company.id}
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
          </div>
        </fieldset>
        {!pending && (
          <button
            type="submit"
            disabled={
              !enabled ||
              busy ||
              missingLastPlaceChoice ||
              !Object.values(selections).some(Boolean)
            }
          >
            Förhandsgranska resultat
          </button>
        )}
      </form>
      {pending && (
        <div className="host-confirm">
          <h3>Förhandsgranskade kurser</h3>
          <p>Svårighetsgrad: {difficultyLabels[pending.input.difficulty]}</p>
          <PriceChanges
            companies={party.companies}
            changes={pending.preview.changes}
          />
          <div className="lobby-actions">
            <button
              type="button"
              disabled={!enabled || busy}
              onClick={() =>
                void run(async () => {
                  await request(`games/${game.id}/settle`, {
                    ...pending.input,
                    expectedRevision: pending.preview.revision,
                    idempotencyKey: pending.idempotencyKey,
                  });
                  setPending(undefined);
                  refresh();
                }, "Resultatet fastställdes.")
              }
            >
              Fastställ resultat
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setPending(undefined)}
            >
              Ändra resultat
            </button>
          </div>
        </div>
      )}
      {feedback}
    </details>
  );
}

function ActivityControl(props: HostControlProps) {
  const { snapshot, request, refresh, enabled } = props;
  const { party, games } = snapshot;
  const { busy, run, feedback } = useHostCommand();
  const [draft, setDraft] = useState<{
    name: string;
    idempotencyKey: string;
  }>();
  const actionKeys = useRef<Record<string, string>>({});
  const active = party.state !== "closed" && party.state !== "archived";

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get("name") ?? "").trim();
    const input =
      draft?.name === name ? draft : { name, idempotencyKey: commandKey() };
    void run(async () => {
      setDraft(input);
      await request("games", input);
      form.reset();
      setDraft(undefined);
      refresh();
    }, "Aktiviteten lades till.");
  }

  function runAction(
    game: GameSummary,
    action: "start" | "close" | "cancel",
    success: string,
  ) {
    const path = `games/${encodeURIComponent(game.id)}/${action}`;
    const key = actionKeys.current[path] ?? commandKey();
    actionKeys.current[path] = key;
    void run(async () => {
      await request(path, { idempotencyKey: key });
      delete actionKeys.current[path];
      refresh();
    }, success);
  }

  return (
    <ControlPanel title="Aktiviteter">
      {active && (
        <form className="lobby-form" onSubmit={create}>
          <label>
            Aktivitetens namn
            <input name="name" required maxLength={100} />
          </label>
          <button type="submit" disabled={!enabled || busy}>
            Lägg till aktivitet
          </button>
        </form>
      )}
      {feedback}
      <div className="host-activities">
        {games.map((game) => {
          const showResults =
            game.state === "announced" && party.state === "halted";
          const canStart =
            active &&
            !snapshot.activeActivity &&
            game.activityState === "announced" &&
            (party.state === "open" || party.state === "halted");
          const canClose =
            active &&
            game.activityState === "active" &&
            game.state === "settled";
          const canCancel =
            active &&
            game.state === "announced" &&
            game.activityState !== "cancelled";
          return (
            <div key={game.id} className="host-activity-entry">
              {showResults ? (
                <GameResults game={game} {...props} />
              ) : (
                <p>
                  <strong>{game.name}</strong> · {activityStatusText(game)}
                </p>
              )}
              {game.placements && game.placements.length > 0 && (
                <ul className="host-records host-game-placements">
                  {game.placements.map((placement) => {
                    const company = party.companies.find(
                      ({ id }) => id === placement.companyId,
                    );
                    return (
                      <li key={placement.companyId}>
                        <span>
                          {company
                            ? `${company.name} (Vd: ${company.ceoName})`
                            : "Bolag"}
                          : {formatGamePlacement(placement)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
              <div className="lobby-actions">
                {canStart && (
                  <button
                    type="button"
                    disabled={!enabled || busy}
                    onClick={() =>
                      runAction(
                        game,
                        "start",
                        "Aktiviteten startade och handeln pausades.",
                      )
                    }
                  >
                    Starta aktivitet
                  </button>
                )}
                {canClose && (
                  <button
                    type="button"
                    disabled={!enabled || busy}
                    onClick={() =>
                      runAction(game, "close", "Aktiviteten avslutades.")
                    }
                  >
                    Avsluta aktivitet
                  </button>
                )}
                {canCancel && (
                  <button
                    type="button"
                    disabled={!enabled || busy}
                    onClick={() =>
                      runAction(game, "cancel", "Aktiviteten ställdes in.")
                    }
                  >
                    Avbryt aktivitet
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {active &&
        party.state !== "halted" &&
        games.some(({ state }) => state === "announced") && (
          <p>
            Starta en aktivitet eller pausa handeln innan du registrerar
            resultat.
          </p>
        )}
    </ControlPanel>
  );
}

type DividendDraft = {
  companyId: string;
  amountPerShare: number;
  idempotencyKey: string;
  preview: DividendPreview;
};

function DividendControl({
  snapshot,
  request,
  refresh,
  enabled,
}: Readonly<HostControlProps>) {
  const { party, dividends } = snapshot;
  const { busy, run, feedback } = useHostCommand();
  const [draft, setDraft] = useState<DividendDraft>();
  const [settleKeys, setSettleKeys] = useState<Record<string, string>>({});
  if (!party.marketRules.dividendsEnabled) return null;
  const active = party.state === "open" || party.state === "halted";

  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const companyId = formString(form, "companyId").trim();
    const amountPerShare = parseDividendAmount(
      formString(form, "amountPerShare"),
    );
    void run(async () => {
      if (!companyId) throw new Error("Välj ett bolag för utdelningen.");
      if (amountPerShare === null) {
        throw new Error(INVALID_DIVIDEND_AMOUNT_MESSAGE);
      }
      const result = await request<DividendPreview>(
        "market/dividends/preview",
        { companyId, amountPerShare },
      );
      setDraft({
        companyId,
        amountPerShare,
        idempotencyKey: commandKey(),
        preview: result,
      });
    });
  }

  function announce() {
    if (!draft) return;
    void run(async () => {
      await request<HostDividend>("market/dividends/announce", {
        companyId: draft.companyId,
        amountPerShare: draft.amountPerShare,
        expectedRevision: draft.preview.revision,
        idempotencyKey: draft.idempotencyKey,
      });
      setDraft(undefined);
      refresh();
    }, "Utdelningen annonserades.");
  }

  function settle(dividendId: string) {
    const idempotencyKey = settleKeys[dividendId] ?? commandKey();
    setSettleKeys((current) => ({ ...current, [dividendId]: idempotencyKey }));
    void run(async () => {
      await request<HostDividend>(
        `market/dividends/${encodeURIComponent(dividendId)}/settle`,
        { idempotencyKey },
      );
      setSettleKeys((current) => {
        const next = { ...current };
        delete next[dividendId];
        return next;
      });
      refresh();
    }, "Utdelningen betalades ut.");
  }

  return (
    <ControlPanel title="Utdelningar">
      {!active && (
        <p>Börsen är stängd för nya utdelningar och utbetalningar.</p>
      )}
      {active && (
        <form className="lobby-form" onSubmit={preview}>
          <CompanySelect companies={party.companies} />
          <label>
            Utdelning per aktie (virtuella SEK){" "}
            <input
              name="amountPerShare"
              type="text"
              inputMode="decimal"
              required
              placeholder="10,00"
              autoComplete="off"
            />
          </label>
          <p className="host-hint">
            Avstämningen av innehav låses när utdelningen annonseras. Senare
            affärer ändrar inte utbetalningen.
          </p>
          <button type="submit" disabled={!enabled || busy}>
            Förhandsgranska utdelning
          </button>
        </form>
      )}
      {draft && (
        <div className="host-confirm">
          <h3>Förhandsgranskad utdelning</h3>
          <p>
            {draft.preview.companyName}:{" "}
            {formatMinor(draft.preview.amountPerShare)} virtuella SEK per aktie
          </p>
          <p>
            Antal aktier i avstämningen: {draft.preview.totalQuantity} ·
            Beräknad summa: {formatMinor(draft.preview.totalAmount)} virtuella
            SEK
          </p>
          {draft.preview.holders.length > 0 ? (
            <ul className="host-records">
              {draft.preview.holders.map((holder) => (
                <li key={holder.participantId}>
                  <strong>{holder.participantName}</strong>
                  <span>
                    {holder.quantity} aktier · {formatMinor(holder.amount)}{" "}
                    virtuella SEK
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p>Inga innehavare har aktier i bolaget vid avstämningen.</p>
          )}
          <div className="lobby-actions">
            <button
              type="button"
              disabled={!enabled || busy}
              onClick={announce}
            >
              Annonsera utdelning
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setDraft(undefined)}
            >
              Ändra utdelning
            </button>
          </div>
        </div>
      )}
      {feedback}
      {dividends.length > 0 && (
        <ul className="host-records">
          {dividends.map((dividend) => (
            <li key={dividend.id}>
              <p>
                <strong>{dividend.companyName}</strong> ·{" "}
                {formatMinor(dividend.amountPerShare)} virtuella SEK per aktie ·{" "}
                {dividend.state === "settled" ? "Fastställd" : "Annoncerad"}
              </p>
              <p>
                {dividend.holders.length} berättigade ·{" "}
                {formatMinor(dividend.totalAmount)} virtuella SEK
              </p>
              <details>
                <summary>Visa avstämning</summary>
                <ul className="host-records">
                  {dividend.holders.map((holder) => (
                    <li key={holder.participantId}>
                      <span>
                        {holder.participantName}: {holder.quantity} aktier ·{" "}
                        {formatMinor(holder.amount)} virtuella SEK
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
              {dividend.state === "announced" && active && (
                <button
                  type="button"
                  disabled={!enabled || busy}
                  onClick={() => settle(dividend.id)}
                >
                  Fastställ utdelning
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </ControlPanel>
  );
}

type Correction = {
  reason: string;
  sourceId?: string;
  changes: { companyId: string; impactBps: number }[];
};

function CorrectionControl({
  snapshot,
  request,
  refresh,
  enabled,
}: HostControlProps) {
  const { party, news } = snapshot;
  const { busy, run, feedback } = useHostCommand();
  const [pending, setPending] = useState<Pending<Correction>>();
  const impactInput = useRef<HTMLInputElement>(null);
  if (party.companies.length === 0) return null;

  function applyPreset(percent: number) {
    const input = impactInput.current;
    if (!input) return;
    input.value = String(percent);
    input.focus();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const sourceId = formString(form, "sourceId");
    const input: Correction = {
      reason: formString(form, "reason").trim(),
      sourceId: sourceId || undefined,
      changes: [
        {
          companyId: String(form.get("companyId")),
          impactBps: Math.round(Number(form.get("impact")) * 100),
        },
      ],
    };
    void run(async () => {
      const preview = await request<Preview>(
        "market/corrections/preview",
        input,
      );
      setPending({ preview, input, idempotencyKey: commandKey() });
    });
  }

  return (
    <ControlPanel title="Kursrättelse">
      <form className="lobby-form" onSubmit={submit}>
        <fieldset disabled={busy || Boolean(pending)}>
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
          <label>
            Kursändring (%)
            <input
              name="impact"
              type="number"
              required
              step="0.01"
              min={party.marketRules.minImpactBps / 100}
              max={party.marketRules.maxImpactBps / 100}
              ref={impactInput}
            />
          </label>
          <div
            className="host-preset-group"
            role="group"
            aria-label="Förvalda kursändringar"
          >
            <span>Snabbval:</span>
            {correctionPresetOptions(
              party.marketRules.minImpactBps,
              party.marketRules.maxImpactBps,
            ).map((preset) => (
              <button
                key={preset.percent}
                type="button"
                disabled={preset.disabled}
                title={
                  preset.disabled
                    ? "Utanför tillåtet intervall för kursändring"
                    : undefined
                }
                onClick={() => applyPreset(preset.percent)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <label>
            Anledning
            <input name="reason" required maxLength={240} />
          </label>
          <label>
            Tidigare händelse (valfri)
            <select name="sourceId">
              <option value="">Välj händelse</option>
              {news
                .filter(({ changes }) => changes.length > 0)
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {eventTime.format(new Date(item.createdAt))} · {item.reason}
                  </option>
                ))}
            </select>
          </label>
        </fieldset>
        {!pending && (
          <button type="submit" disabled={!enabled || busy}>
            Förhandsgranska rättelse
          </button>
        )}
      </form>
      {pending && (
        <div className="host-confirm">
          <p>Rättelsen läggs till som en ny börshändelse.</p>
          <PriceChanges
            companies={party.companies}
            changes={pending.preview.changes}
          />
          <div className="lobby-actions">
            <button
              type="button"
              disabled={!enabled || busy}
              onClick={() =>
                void run(async () => {
                  await request("market/corrections/settle", {
                    ...pending.input,
                    expectedRevision: pending.preview.revision,
                    idempotencyKey: pending.idempotencyKey,
                  });
                  setPending(undefined);
                  refresh();
                }, "Rättelsen fastställdes.")
              }
            >
              Bekräfta rättelse
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setPending(undefined)}
            >
              Ändra rättelse
            </button>
          </div>
        </div>
      )}
      {feedback}
    </ControlPanel>
  );
}

export interface HostControlProps {
  readonly snapshot: HostSnapshot;
  readonly enabled: boolean;
  readonly request: HostRequest;
  readonly refresh: () => void;
  readonly onNewGame: (snapshot: LobbyHost, token: string) => void;
}

export function HostControls(props: Readonly<HostControlProps>) {
  const { news, party } = props.snapshot;
  const { onNewGame } = props;
  return (
    <div className="lobby-stack host-controls">
      <StatusControl {...props} />
      <ClosingControl {...props} />
      <RestartControl {...props} onNewGame={onNewGame} />
      <ActivityControl {...props} />
      <HostReporter
        snapshot={props.snapshot}
        enabled={props.enabled}
        request={props.request}
        refresh={props.refresh}
      />
      <DividendControl {...props} />
      <HostOptionalEvents {...props} />
      <HostShareholderMeetings {...props} />
      {party.state === "halted" && <CorrectionControl {...props} />}
      <RuleControl {...props} />
      {news.length > 0 && (
        <ControlPanel title="Börshändelser">
          <ul className="host-records">
            {news.map((item) => (
              <li key={item.id}>
                <p>
                  <time dateTime={item.createdAt}>
                    {eventTime.format(new Date(item.createdAt))}
                  </time>{" "}
                  · {item.reason}
                </p>
                {item.changes.length > 0 && (
                  <PriceChanges
                    companies={party.companies}
                    changes={item.changes}
                  />
                )}
              </li>
            ))}
          </ul>
        </ControlPanel>
      )}
    </div>
  );
}
