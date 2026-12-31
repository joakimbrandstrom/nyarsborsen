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
import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type ReactNode,
} from "react";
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
} from "./activity-results.js";
import {
  buildGameOutcomes,
  createRankEditorState,
  describeEditorImpact,
  hasMissingLastPlaceChoice,
  moveParticipantRank,
  parseCustomImpactBps,
  placeParticipantNext,
  rankNumber,
  rankOutcomesForCount,
  setParticipantCustom,
  setParticipantLastPlace,
  setParticipantLastPlaceChoice,
  setParticipantOutcome,
  unplaceParticipant,
  type GameOutcomeInput,
  type RankEditorOutcome,
  type RankEditorState,
} from "./rank-editor.js";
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

type RankFocusControl =
  "placement" | "choose" | "up" | "down" | "remove" | "place";

function rankControlId(
  gameId: string,
  companyId: string,
  control: RankFocusControl,
): string {
  return `rank-control-${gameId}-${companyId}-${control}`;
}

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

function RankButton({
  id,
  describedBy,
  disabled,
  onClick,
  children,
}: Readonly<{
  id: string;
  describedBy?: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}>) {
  return (
    <button
      id={id}
      type="button"
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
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
}: Readonly<HostControlsProps>) {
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
      maxMissionsPerPlayer: Math.trunc(
        Number(form.get("maxMissionsPerPlayer")),
      ),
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
          <p>
            Max antal hemliga uppdrag per spelare: {rules.maxMissionsPerPlayer}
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
            <label>
              Max antal hemliga uppdrag per spelare
              <input
                name="maxMissionsPerPlayer"
                type="number"
                required
                min="1"
                max="50"
                step="1"
                defaultValue={rules.maxMissionsPerPlayer}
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

function lastPlaceChoiceLabel(change: DisplayChange): string {
  if (!change.lastPlace) return "";
  if (change.lastPlaceChoice === "penalty") return " · Sistaplatsavdrag valt";
  return " · Placeringens kursverkan vald";
}

function rankImpactSummary(
  row: ReturnType<typeof activityRankingExamples>[number] | undefined,
  difficulty: ActivityDifficulty,
): string {
  if (!row) return "";
  const configured = formatActivityPercent(row.configuredImpactBps);
  const effective = formatActivityPercent(row.effectiveImpactBps);
  const scaled =
    row.effectiveImpactBps === row.configuredImpactBps
      ? configured
      : `${configured} → ${effective}`;
  return `${scaled} · ${difficultyLabels[difficulty]}`;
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
        const lastChoice = lastPlaceChoiceLabel(change);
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
  const [editor, setEditor] = useState<RankEditorState>(createRankEditorState);
  const [difficulty, setDifficulty] = useState<ActivityDifficulty>(
    DEFAULT_HOST_ACTIVITY_DIFFICULTY,
  );
  const [pending, setPending] =
    useState<
      Pending<{ outcomes: GameOutcomeInput[]; difficulty: ActivityDifficulty }>
    >();
  const [settled, setSettled] = useState(false);
  const [announcement, setAnnouncement] = useState({ id: 0, text: "" });
  const focusAfterMove = useRef<
    { companyId: string; control: RankFocusControl } | undefined
  >(undefined);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>();
  const [draggingId, setDraggingId] = useState<string>();
  const [dragOverKey, setDragOverKey] = useState<string>();
  const draggedId = useRef<string | undefined>(undefined);
  const companyCount = party.companies.length;
  const rules = party.marketRules;
  const outcomes: RankEditorOutcome[] = [
    ...availableRankingOutcomes(rules, companyCount),
    "custom",
  ];
  const rankingExamples = activityRankingExamples(
    rules,
    difficulty,
    companyCount,
  );
  const exampleByOutcome = new Map(
    rankingExamples.map((row) => [row.outcome, row] as const),
  );
  const availableRanks = rankOutcomesForCount(companyCount);
  const missingLastPlaceChoice = hasMissingLastPlaceChoice(
    party.companies,
    editor,
    rules,
  );
  const invalidCustom = party.companies.some(
    ({ id }) =>
      editor.outcomes[id] === "custom" &&
      parseCustomImpactBps(editor.custom[id] ?? "", rules) === null,
  );
  const hasAnyOutcome = party.companies.some(({ id }) =>
    Boolean(editor.outcomes[id]),
  );
  const editingDisabled = !enabled || busy || pending !== undefined || settled;
  const stalePreview =
    pending !== undefined && party.revision > pending.preview.revision;

  useEffect(() => {
    const request = focusAfterMove.current;
    if (!request) return;
    focusAfterMove.current = undefined;
    const candidates: RankFocusControl[] = [request.control];
    if (request.control === "up") candidates.push("down");
    if (request.control === "down") candidates.push("up");
    if (request.control === "remove") candidates.push("place");
    candidates.push("placement");
    for (const control of candidates) {
      const element = document.getElementById(
        rankControlId(game.id, request.companyId, control),
      );
      if (!(element instanceof HTMLElement)) continue;
      if (element.hasAttribute("disabled")) continue;
      if (element.closest("fieldset[disabled]")) continue;
      element.focus();
      return;
    }
  }, [editor, game.id]);

  const rankedByOutcome = new Map<
    (typeof availableRanks)[number],
    PublicCompany[]
  >();
  for (const outcome of availableRanks) rankedByOutcome.set(outcome, []);
  const otherCompanies: PublicCompany[] = [];
  const unrankedCompanies: PublicCompany[] = [];
  for (const company of party.companies) {
    const outcome = editor.outcomes[company.id] ?? "";
    if (outcome && isRankOutcome(outcome) && rankedByOutcome.has(outcome)) {
      rankedByOutcome.get(outcome)?.push(company);
    } else if (outcome) {
      otherCompanies.push(company);
    } else {
      unrankedCompanies.push(company);
    }
  }

  function announce(text: string) {
    setAnnouncement((current) => ({ id: current.id + 1, text }));
  }

  function companyFor(companyId: string) {
    return party.companies.find(({ id }) => id === companyId);
  }

  function tieCount(state: RankEditorState, outcome: RankEditorOutcome) {
    return Object.values(state.outcomes).filter((value) => value === outcome)
      .length;
  }

  function placementAnnouncement(
    companyName: string,
    outcome: RankEditorOutcome,
    next: RankEditorState,
    previous: RankEditorOutcome | "" | undefined,
  ) {
    if (!isRankOutcome(outcome)) {
      return `${companyName} fick resultatet ${gameOutcomeLabel(outcome)}.`;
    }
    const moved =
      previous !== undefined && previous !== "" && isRankOutcome(previous);
    const tie = tieCount(next, outcome) > 1 ? " (delad placering)" : "";
    return `${companyName} ${moved ? "flyttades till" : "placerades på"} ${rankingLabels[outcome]}${tie}.`;
  }

  function removalAnnouncement(
    companyName: string,
    previous: RankEditorOutcome | "" | undefined,
  ) {
    const fromRank =
      previous !== undefined && previous !== "" && isRankOutcome(previous);
    return `${companyName} togs bort från ${fromRank ? "placeringen" : "resultatet"} och är ej placerad.`;
  }

  function applyOutcomeSelection(
    companyId: string,
    outcome: RankEditorOutcome,
    clearSelection: boolean,
  ) {
    const company = companyFor(companyId);
    const previous = editor.outcomes[companyId];
    const next = setParticipantOutcome(editor, companyId, outcome);
    focusAfterMove.current = { companyId, control: "placement" };
    setEditor(next);
    if (company) {
      announce(placementAnnouncement(company.name, outcome, next, previous));
    }
    if (clearSelection) {
      setSelectedCompanyId((current) =>
        current === companyId ? undefined : current,
      );
    }
  }

  function assignRank(companyId: string, outcome: RankEditorOutcome) {
    applyOutcomeSelection(companyId, outcome, true);
  }

  function unassign(companyId: string) {
    const company = companyFor(companyId);
    const previous = editor.outcomes[companyId];
    if (!previous) return;
    const next = unplaceParticipant(editor, companyId);
    focusAfterMove.current = { companyId, control: "remove" };
    setEditor(next);
    if (company) announce(removalAnnouncement(company.name, previous));
    setSelectedCompanyId((current) =>
      current === companyId ? undefined : current,
    );
  }

  function changeOutcome(companyId: string, outcome: RankEditorOutcome | "") {
    if (outcome === "") {
      unassign(companyId);
      return;
    }
    applyOutcomeSelection(companyId, outcome, !isRankOutcome(outcome));
  }

  function moveRank(companyId: string, direction: -1 | 1) {
    const company = companyFor(companyId);
    const next = moveParticipantRank(
      editor,
      companyId,
      direction,
      companyCount,
    );
    if (next === editor) return;
    const nextOutcome = next.outcomes[companyId];
    focusAfterMove.current = {
      companyId,
      control: direction === -1 ? "up" : "down",
    };
    setEditor(next);
    if (company && nextOutcome && isRankOutcome(nextOutcome)) {
      const tie = tieCount(next, nextOutcome) > 1 ? " (delad placering)" : "";
      announce(
        `${company.name} flyttades till ${rankingLabels[nextOutcome]}${tie}.`,
      );
    }
  }

  function placeNext(companyId: string) {
    const company = companyFor(companyId);
    const next = placeParticipantNext(editor, companyId, companyCount);
    if (next === editor) return;
    const nextOutcome = next.outcomes[companyId];
    focusAfterMove.current = { companyId, control: "placement" };
    setEditor(next);
    if (company && nextOutcome && isRankOutcome(nextOutcome)) {
      announce(placementAnnouncement(company.name, nextOutcome, next, ""));
    }
  }

  function startDrag(event: DragEvent<HTMLElement>, companyId: string) {
    if (editingDisabled) {
      event.preventDefault();
      return;
    }
    draggedId.current = companyId;
    setDraggingId(companyId);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", companyId);
  }

  function endDrag() {
    draggedId.current = undefined;
    setDraggingId(undefined);
    setDragOverKey(undefined);
  }

  function allowDrop(event: DragEvent<HTMLElement>, key: string) {
    if (editingDisabled || !draggedId.current) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (dragOverKey !== key) setDragOverKey(key);
  }

  function dropOnRank(
    event: DragEvent<HTMLElement>,
    outcome: RankEditorOutcome,
  ) {
    const companyId = draggedId.current;
    if (editingDisabled || !companyId) return;
    event.preventDefault();
    endDrag();
    assignRank(companyId, outcome);
  }

  function dropOnUnranked(event: DragEvent<HTMLElement>) {
    const companyId = draggedId.current;
    if (editingDisabled || !companyId) return;
    event.preventDefault();
    endDrag();
    unassign(companyId);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      missingLastPlaceChoice ||
      invalidCustom ||
      !hasAnyOutcome ||
      editingDisabled
    ) {
      return;
    }
    void run(async () => {
      const input = {
        outcomes: buildGameOutcomes(party.companies, editor, rules),
        difficulty,
      };
      const preview = await request<Preview>(`games/${game.id}/preview`, input);
      setPending({ preview, input, idempotencyKey: commandKey() });
    });
  }

  function renderParticipant(company: PublicCompany) {
    const outcome = editor.outcomes[company.id] ?? "";
    const rank = isRankOutcome(outcome) ? outcome : undefined;
    const rankPosition = rank ? rankNumber(rank) : undefined;
    const last = Boolean(editor.lastPlace[company.id]);
    const lastChoice = editor.lastPlaceChoices[company.id] ?? "";
    const selected = selectedCompanyId === company.id;
    const titleId = `rank-card-${company.id}`;
    const impact = describeEditorImpact(
      outcome,
      last,
      lastChoice,
      rules,
      difficulty,
    );
    const removeButton = (
      <RankButton
        id={rankControlId(game.id, company.id, "remove")}
        describedBy={titleId}
        disabled={editingDisabled}
        onClick={() => unassign(company.id)}
      >
        Ta bort
      </RankButton>
    );
    let actions: ReactNode;
    if (rank) {
      actions = (
        <>
          <RankButton
            id={rankControlId(game.id, company.id, "up")}
            describedBy={titleId}
            disabled={editingDisabled || (rankPosition ?? 1) <= 1}
            onClick={() => moveRank(company.id, -1)}
          >
            Upp
          </RankButton>
          <RankButton
            id={rankControlId(game.id, company.id, "down")}
            describedBy={titleId}
            disabled={
              editingDisabled ||
              (rankPosition ?? companyCount) >= availableRanks.length
            }
            onClick={() => moveRank(company.id, 1)}
          >
            Ner
          </RankButton>
          {removeButton}
        </>
      );
    } else if (outcome === "") {
      actions = (
        <RankButton
          id={rankControlId(game.id, company.id, "place")}
          describedBy={titleId}
          disabled={editingDisabled}
          onClick={() => placeNext(company.id)}
        >
          Placera
        </RankButton>
      );
    } else {
      actions = removeButton;
    }
    return (
      <li
        key={company.id}
        className={`rank-card${selected ? " rank-card-selected" : ""}${draggingId === company.id ? " rank-card-dragging" : ""}${rank ? " rank-card-ranked" : ""}`}
      >
        <div className="rank-card-head">
          <span
            className="rank-drag-handle"
            aria-hidden="true"
            draggable={!editingDisabled}
            onDragStart={(event) => startDrag(event, company.id)}
            onDragEnd={endDrag}
          >
            ⠿
          </span>
          <button
            id={rankControlId(game.id, company.id, "choose")}
            type="button"
            className="rank-card-select"
            aria-pressed={selected}
            aria-describedby={titleId}
            disabled={editingDisabled}
            onClick={() =>
              setSelectedCompanyId((current) =>
                current === company.id ? undefined : company.id,
              )
            }
          >
            {selected ? "Vald" : "Välj"}
          </button>
          <strong id={titleId} className="rank-card-name">
            {company.name}
          </strong>
        </div>
        <p className="rank-card-impact">{impact}</p>
        <div className="rank-card-controls">
          <select
            id={rankControlId(game.id, company.id, "placement")}
            className="rank-card-placement-select"
            aria-label={`Placering för ${company.name}`}
            value={outcome}
            onChange={(event) =>
              changeOutcome(
                company.id,
                event.currentTarget.value as RankEditorOutcome | "",
              )
            }
          >
            <option value="">Ej placerad</option>
            {outcomes.map((option) => (
              <option key={option} value={option}>
                {option === "custom" ? "Egen ändring" : impactLabels[option]}
              </option>
            ))}
          </select>
          <div className="rank-card-actions">{actions}</div>
        </div>
        {rank && rules.lastPlacePenalty && (
          <div className="rank-card-last">
            <label className="host-check">
              <input
                type="checkbox"
                checked={last}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setEditor((current) =>
                    setParticipantLastPlace(current, company.id, checked),
                  );
                }}
              />{" "}
              {company.name} var också sist
            </label>
            {last && (
              <label>
                Kursverkan för sistaplatsen i {company.name}
                <select
                  required
                  value={lastChoice}
                  aria-invalid={lastChoice === "" ? true : undefined}
                  onChange={(event) => {
                    const choice = event.currentTarget.value as
                      LastPlaceChoice | "";
                    setEditor((current) =>
                      setParticipantLastPlaceChoice(
                        current,
                        company.id,
                        choice,
                      ),
                    );
                  }}
                >
                  <option value="" disabled>
                    Välj kursverkan
                  </option>
                  <option value="rank">Placeringens kursverkan</option>
                  <option value="penalty">Sistaplatsavdraget</option>
                </select>
              </label>
            )}
          </div>
        )}
        {outcome === "custom" && (
          <label>
            Ändring för {company.name} (%)
            <input
              type="number"
              draggable={false}
              step="0.01"
              min={rules.minImpactBps / 100}
              max={rules.maxImpactBps / 100}
              required
              aria-invalid={
                parseCustomImpactBps(editor.custom[company.id] ?? "", rules) ===
                null
                  ? true
                  : undefined
              }
              value={editor.custom[company.id] ?? ""}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setEditor((current) =>
                  setParticipantCustom(current, company.id, value),
                );
              }}
            />
          </label>
        )}
      </li>
    );
  }

  return (
    <details className="host-activity">
      <summary>{game.name}</summary>
      <output
        className="rank-live-region rank-visually-hidden"
        aria-live="polite"
        aria-atomic="true"
      >
        <span key={announcement.id}>{announcement.text}</span>
      </output>
      <form className="lobby-form host-rank-editor" onSubmit={submit}>
        <fieldset disabled={busy || pending !== undefined || settled}>
          <legend>
            Placera deltagarna i resultatordning. Flera deltagare kan dela en
            placering och vissa kan lämnas ej placerade.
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
          {selectedCompanyId && (
            <output className="host-selection-banner">
              Vald:{" "}
              {party.companies.find(({ id }) => id === selectedCompanyId)?.name}
              . Tryck på "Placera här" vid en placering eller ändra placeringen
              i listan.{" "}
              <button
                type="button"
                disabled={editingDisabled}
                onClick={() => setSelectedCompanyId(undefined)}
              >
                Avmarkera
              </button>
            </output>
          )}
          <div className="rank-board">
            {availableRanks.map((outcome) => {
              const rank = rankNumber(outcome);
              const row = exampleByOutcome.get(outcome);
              const companies = rankedByOutcome.get(outcome) ?? [];
              const key = `rank:${outcome}`;
              const impactText = rankImpactSummary(row, difficulty);
              const canPlaceSelected =
                selectedCompanyId !== undefined &&
                editor.outcomes[selectedCompanyId] !== outcome;
              return (
                <section
                  key={outcome}
                  className={`rank-slot${dragOverKey === key ? " rank-drop-target-active" : ""}${companies.length > 1 ? " rank-slot-tied" : ""}`}
                  aria-label={`Placering ${rank}: ${rankingLabels[outcome]}`}
                  onDragOver={(event) => allowDrop(event, key)}
                  onDrop={(event) => dropOnRank(event, outcome)}
                >
                  <div className="rank-slot-head">
                    <div>
                      <strong>
                        {rank}. {rankingLabels[outcome]}
                      </strong>{" "}
                      <span className="rank-slot-impact">{impactText}</span>
                      {companies.length > 1 && (
                        <span className="rank-tie-badge">
                          Delad placering · {companies.length}
                        </span>
                      )}
                    </div>
                    {canPlaceSelected && (
                      <button
                        type="button"
                        disabled={editingDisabled}
                        aria-label={`Placera här – ${rankingLabels[outcome]}`}
                        onClick={() => {
                          const companyId = selectedCompanyId;
                          if (companyId) assignRank(companyId, outcome);
                        }}
                      >
                        Placera här
                      </button>
                    )}
                  </div>
                  {companies.length > 0 && (
                    <ul className="rank-cards">
                      {companies.map(renderParticipant)}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
          {otherCompanies.length > 0 && (
            <section className="rank-pool" aria-label="Övriga resultat">
              <h3>Övriga resultat</h3>
              <p className="host-hint">
                Personligt rekord, duellvinst, sistaplatsavdrag eller egen exakt
                ändring.
              </p>
              <ul className="rank-cards">
                {otherCompanies.map(renderParticipant)}
              </ul>
            </section>
          )}
          <section
            className={`rank-pool${dragOverKey === "pool" ? " rank-drop-target-active" : ""}`}
            aria-label="Ej placerade deltagare"
            onDragOver={(event) => allowDrop(event, "pool")}
            onDrop={dropOnUnranked}
          >
            <h3>Ej placerade</h3>
            <p className="host-hint">
              Deltagare här påverkar ingen kurs. Dra hit en deltagare eller välj
              "Ta bort" för att ta bort en placering.
            </p>
            {unrankedCompanies.length > 0 ? (
              <ul className="rank-cards">
                {unrankedCompanies.map(renderParticipant)}
              </ul>
            ) : (
              <p className="rank-slot-empty">Alla deltagare är placerade.</p>
            )}
          </section>
        </fieldset>
        {!pending && missingLastPlaceChoice && (
          <output className="host-hint">
            Välj kursverkan för sistaplatsen innan du förhandsgranskar.
          </output>
        )}
        {!pending && invalidCustom && (
          <output className="host-hint">
            Ange en giltig egen ändring inom {rules.minImpactBps / 100} % till{" "}
            {rules.maxImpactBps / 100} %.
          </output>
        )}
        {!pending && (
          <button
            type="submit"
            className="host-rank-submit"
            disabled={
              !enabled ||
              busy ||
              missingLastPlaceChoice ||
              invalidCustom ||
              !hasAnyOutcome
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
          {stalePreview && !settled && (
            <output>
              Börsläget har ändrats. Ändra resultat och förhandsgranska igen.
            </output>
          )}
          {settled && (
            <output className="host-settled-notice">
              Resultatet är fastställt. Uppdaterar börsläget…
            </output>
          )}
          <PriceChanges
            companies={party.companies}
            changes={pending.preview.changes}
          />
          <div className="lobby-actions">
            <button
              type="button"
              disabled={!enabled || busy || stalePreview || settled}
              onClick={() =>
                void run(async () => {
                  await request(`games/${game.id}/settle`, {
                    ...pending.input,
                    expectedRevision: pending.preview.revision,
                    idempotencyKey: pending.idempotencyKey,
                  });
                  setSettled(true);
                  refresh();
                }, "Resultatet fastställdes.")
              }
            >
              Fastställ resultat
            </button>
            <button
              type="button"
              disabled={busy || settled}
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
}

interface HostControlsProps extends HostControlProps {
  readonly onNewGame: (snapshot: LobbyHost, token: string) => void;
}

export function HostControls(props: Readonly<HostControlsProps>) {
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
