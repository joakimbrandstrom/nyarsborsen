import type { MarketIndex } from "@nyarsborsen/shared";
import type { PublicParty } from "@nyarsborsen/shared/lobby";
import type {
  FinalResults,
  CompanyTradeTotals,
  LeaderboardStanding,
  MarketHistory,
  MarketNews,
  PublicSnapshot,
} from "@nyarsborsen/shared/live";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { formatGamePlacements } from "./activity-results.js";
import { useLiveSnapshot, type LivePhase } from "./live.js";
import {
  activeTvActivity,
  buildActivityResultPresentation,
  committedActivityResult,
  resolveResultRevealWindow,
  resultRevealDurationMs,
  resultRevealKey,
  resultRevealStorageKey,
  shouldShowReporterOverlay,
  tvContentMode,
  type ActivityResultEntry,
  type ResultRevealRecord,
} from "./tv-activity.js";
import { ClosingReportStage } from "./closing-crawl.js";
import { PublicOptionalEvents } from "./optional-event-board.js";
import { partyParamFrom } from "./party-param.js";
import { ReporterOverlay } from "./reporter-overlay.js";
import { PublicShareholderMeetings } from "./shareholder-meeting-board.js";
import {
  buildTickerEntries,
  compactTickerText,
  companyAwardWinners,
  companyCeoName,
  formatIndexValue,
  formatNewsTime,
  formatReturnBps,
  indexChangeLabel,
  indexTrendGeometry,
  investorAwardNames,
  historyGeometry,
  historyScale,
  marketIndexDirection,
  marketMovers,
  moveDirection,
  priceMove,
  rankMovementDisplay,
  rankStandings,
  rankingReturnAriaLabel,
  returnDirection,
  standingInvestorName,
  TICKER_PLACEMENT_MAX,
  tickerDurationSeconds,
  tickerGroupRepeatCount,
  tickerUsesStaticStrip,
  tvLiveAnnouncement,
  tvMoney,
  type AwardWinner,
  type HistoryScale,
  type MoveDirection,
  type TickerEntry,
} from "./tv-data.js";
import "./tv.css";

const TvMotionContext = createContext(true);

function useTvMotion(): boolean {
  return useContext(TvMotionContext);
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function useMotionEnabled(): boolean {
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  return !reducedMotion;
}

interface ActiveRevealState {
  partyId: string;
  resultKey: string;
  expiresAt: number;
}

function readResultRevealRecord(partyId: string): ResultRevealRecord | null {
  try {
    const raw = window.sessionStorage.getItem(resultRevealStorageKey(partyId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ResultRevealRecord> | null;
    if (
      typeof parsed?.key !== "string" ||
      typeof parsed?.expiresAt !== "number"
    ) {
      return null;
    }
    return { key: parsed.key, expiresAt: parsed.expiresAt };
  } catch {
    return null;
  }
}

function writeResultRevealRecord(
  partyId: string,
  record: ResultRevealRecord,
): void {
  try {
    window.sessionStorage.setItem(
      resultRevealStorageKey(partyId),
      JSON.stringify(record),
    );
  } catch {
    // Presentation state only; unavailable storage must never affect the TV.
  }
}

function useResultReveal(
  partyId: string | undefined,
  resultKey: string | null,
  durationMs: number,
  resultTimestamp: string | null,
) {
  const [active, setActive] = useState<ActiveRevealState | null>(null);

  useEffect(() => {
    if (!partyId || !resultKey) {
      setActive(null);
      return;
    }
    const resolved = resolveResultRevealWindow({
      record: readResultRevealRecord(partyId),
      resultKey,
      resultTimestamp,
      now: Date.now(),
      durationMs,
    });
    if (resolved.created) writeResultRevealRecord(partyId, resolved.record);
    if (!resolved.visible) {
      setActive(null);
      return;
    }
    setActive((current) =>
      current &&
      current.partyId === partyId &&
      current.resultKey === resultKey &&
      current.expiresAt === resolved.record.expiresAt
        ? current
        : { partyId, resultKey, expiresAt: resolved.record.expiresAt },
    );
  }, [partyId, resultKey, durationMs, resultTimestamp]);

  useEffect(() => {
    if (!active) return;
    const remaining = active.expiresAt - Date.now();
    if (remaining <= 0) {
      setActive(null);
      return;
    }
    const timer = window.setTimeout(() => setActive(null), remaining);
    return () => window.clearTimeout(timer);
  }, [active]);

  const visible = Boolean(
    partyId &&
    resultKey &&
    active &&
    active.partyId === partyId &&
    active.resultKey === resultKey,
  );

  function dismiss() {
    if (!active) return;
    writeResultRevealRecord(active.partyId, {
      key: active.resultKey,
      expiresAt: Date.now(),
    });
    setActive(null);
  }

  function replay() {
    if (!partyId || !resultKey) return;
    const record: ResultRevealRecord = {
      key: resultKey,
      expiresAt: Date.now() + durationMs,
    };
    writeResultRevealRecord(partyId, record);
    setActive({ partyId, resultKey, expiresAt: record.expiresAt });
  }

  return { visible, dismiss, replay };
}

const marketLabels: Record<PublicParty["state"], string> = {
  lobby: "Inväntar börsöppning",
  open: "Handeln är öppen",
  halted: "Handeln är pausad",
  closed: "Handeln är stängd",
  archived: "Börsen är arkiverad",
};
const newsTime = new Intl.DateTimeFormat("sv-SE", {
  hour: "2-digit",
  minute: "2-digit",
});
const quotesPerPage = 10;
const rotateMs = 12000;

function useRotation(pageCount: number) {
  const [page, setPage] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    // Page rotation is a discrete content change, not motion: it keeps
    // working with reduced motion so every company and award page stays
    // reachable on an unattended TV. CSS makes those page flips instant.
    if (pageCount <= 1 || paused) return;
    const timer = window.setInterval(() => {
      setPage((current) => (current + 1) % pageCount);
    }, rotateMs);
    return () => window.clearInterval(timer);
  }, [pageCount, paused]);

  return {
    page: page % pageCount,
    step(offset: number) {
      setPaused(true);
      setPage(
        (current) => ((current % pageCount) + pageCount + offset) % pageCount,
      );
    },
  };
}

function Pager({
  page,
  pageCount,
  step,
}: {
  page: number;
  pageCount: number;
  step: (offset: number) => void;
}) {
  if (pageCount === 1) return null;
  return (
    <div className="tv-pager">
      <button
        type="button"
        aria-label="Föregående sida"
        onClick={() => step(-1)}
      >
        ‹
      </button>
      <span>
        Sida {page + 1} av {pageCount}
      </span>
      <button type="button" aria-label="Nästa sida" onClick={() => step(1)}>
        ›
      </button>
    </div>
  );
}

function FullscreenButton() {
  const [fullscreen, setFullscreen] = useState(
    Boolean(document.fullscreenElement),
  );
  const [error, setError] = useState("");

  useEffect(() => {
    const update = () => setFullscreen(Boolean(document.fullscreenElement));
    const failed = () => {
      setError("Det gick inte att ändra helskärmsläge.");
      setFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", update);
    document.addEventListener("fullscreenerror", failed);
    return () => {
      document.removeEventListener("fullscreenchange", update);
      document.removeEventListener("fullscreenerror", failed);
    };
  }, []);

  if (!document.fullscreenEnabled) return null;

  async function toggle() {
    setError("");
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      setError("Det gick inte att ändra helskärmsläge.");
    }
  }

  return (
    <div className="tv-fullscreen">
      <button
        type="button"
        aria-pressed={fullscreen}
        onClick={() => void toggle()}
      >
        {fullscreen ? "Avsluta helskärm" : "Helskärm"}
      </button>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

function ViewNav({ partyId }: Readonly<{ partyId?: string }>) {
  const suffix = partyId ? `?party=${encodeURIComponent(partyId)}` : "";
  return (
    <nav className="tv-view-nav" aria-label="Vyer">
      <a href={`/play${suffix}`}>Spelare</a>
      <a href={`/host${suffix}`}>Värd</a>
    </nav>
  );
}

function activeActivityName(party?: PublicParty): string | undefined {
  return party?.marketStatus?.activityHalt === true
    ? party.marketStatus.activeActivity?.name
    : undefined;
}

const indexTrendWidth = 84;
const indexTrendHeight = 26;

function MarketIndexBadge({ index }: Readonly<{ index?: MarketIndex | null }>) {
  if (!index) return null;
  const direction = marketIndexDirection(index.changePercent);
  const value = formatIndexValue(index.value);
  const change = indexChangeLabel(index.changePercent);
  const geometry = indexTrendGeometry(
    index.points,
    indexTrendWidth,
    indexTrendHeight,
  );
  const path = geometry.path
    .map(
      ([x, y], position) =>
        `${position === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`,
    )
    .join(" ");
  return (
    <div
      className="tv-index"
      data-direction={direction}
      role="group"
      aria-label={`Marknadsindex ${index.name}`}
    >
      <span className="tv-index-name">{index.name}</span>
      <strong className="tv-index-value">{value}</strong>
      <span className="tv-move" data-direction={direction}>
        {change}
      </span>
      {path && (
        <svg
          className="tv-index-trend"
          viewBox={`0 0 ${indexTrendWidth} ${indexTrendHeight}`}
          role="img"
          aria-label={`Trend för ${index.name}: ${
            index.points.length === 1
              ? "1 registrerad punkt"
              : `${index.points.length} registrerade punkter`
          }`}
        >
          <line
            className="tv-index-trend-baseline"
            x1="3"
            x2={indexTrendWidth - 3}
            y1={geometry.baselineY}
            y2={geometry.baselineY}
          />
          <path d={path} />
        </svg>
      )}
    </div>
  );
}

function BoardHeader({
  party,
  partyId,
  phase,
  marketIndex,
  activityOverview = false,
  onShowActivity,
}: {
  party?: PublicParty;
  partyId?: string;
  phase?: LivePhase;
  marketIndex?: MarketIndex | null;
  activityOverview?: boolean;
  onShowActivity?: () => void;
}) {
  const connection =
    phase === "connecting"
      ? "Ansluter…"
      : phase === "reconnecting"
        ? "Återansluter…"
        : phase === "unavailable"
          ? "Ingen anslutning"
          : "Direktansluten";
  const activityName = activeActivityName(party);
  return (
    <header className="tv-header">
      <div className="tv-heading">
        <p className="tv-brand">
          <span aria-hidden="true">✦</span> Nyårsbörsen
        </p>
        <h1>{party?.name ?? "Börstavlan"}</h1>
        {party && <p className="tv-game-code">Spelkod {party.joinCode}</p>}
      </div>
      <div className="tv-header-actions">
        <MarketIndexBadge index={marketIndex} />
        {activityOverview && onShowActivity && (
          <button
            type="button"
            className="tv-activity-toggle"
            onClick={onShowActivity}
          >
            Visa aktivitet
          </button>
        )}
        <ViewNav partyId={partyId} />
        {phase && (
          <div className="tv-status">
            {party && (
              <>
                <p data-market={party.state}>
                  {activityName
                    ? "Handel pausad – aktivitet pågår"
                    : marketLabels[party.state]}
                </p>
                {activityName && (
                  <p className="tv-activity-status">{activityName}</p>
                )}
              </>
            )}
            <span role="status">{connection}</span>
          </div>
        )}
        <FullscreenButton />
      </div>
    </header>
  );
}

function LobbyBoard({ party }: { party: PublicParty }) {
  const pageCount = Math.max(1, Math.ceil(party.companies.length / 9));
  const { page, step } = useRotation(pageCount);
  const companies = party.companies.slice(page * 9, (page + 1) * 9);
  return (
    <div className="tv-lobby-board">
      <section className="tv-panel tv-lobby-roster">
        <div className="tv-panel-heading">
          <h2>Anmälda bolag</h2>
          <span>{party.companies.length}</span>
        </div>
        {companies.length ? (
          <ul className="tv-lobby-companies">
            {companies.map((company) => (
              <li key={company.id}>
                <strong>{company.name}</strong>
                <span className="tv-company-ceo">
                  Vd: {companyCeoName(company)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="tv-muted">Bolagen visas här när spelarna går med.</p>
        )}
        <Pager page={page} pageCount={pageCount} step={step} />
      </section>

      <section className="tv-panel tv-join">
        {party.rosterLocked ? (
          <div>
            <h2>Anmälan är stängd</h2>
            <p>Börsen öppnar när värden startar handeln.</p>
          </div>
        ) : (
          <>
            <h2>Gå med i börsen</h2>
            <img
              src={`/api/parties/${encodeURIComponent(party.id)}/join-qr`}
              alt="Skanna QR-koden för att gå med i sällskapet"
              width={384}
              height={384}
            />
            <p>Skanna med mobilen eller ange spelkoden.</p>
            <strong className="tv-join-code">{party.joinCode}</strong>
            <a href={party.joinUrl}>{new URL(party.joinUrl).host}/play</a>
          </>
        )}
      </section>
    </div>
  );
}

const historyStrokeVar: Record<MoveDirection, string> = {
  up: "--tv-up",
  down: "--tv-down",
  flat: "--tv-gold",
};

const historyStrokeFallback: Record<MoveDirection, string> = {
  up: "#74dfb5",
  down: "#ff9f97",
  flat: "#e3c88a",
};

function historyStrokeColor(
  styles: CSSStyleDeclaration,
  forced: boolean,
  direction: MoveDirection,
): string {
  if (forced) return styles.color || "CanvasText";
  return (
    styles.getPropertyValue(historyStrokeVar[direction]).trim() ||
    historyStrokeFallback[direction]
  );
}

function HistoryChart({
  company,
  points,
  scale,
}: Readonly<{
  company: PublicParty["companies"][number];
  points: MarketHistory["points"];
  scale: HistoryScale;
}>) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [forcedColors, setForcedColors] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(forced-colors: active)").matches,
  );
  const direction = moveDirection(company.initialQuote, company.quote);
  const move = priceMove(company.initialQuote, company.quote);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const media = window.matchMedia("(forced-colors: active)");
    const update = () => setForcedColors(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const styles = getComputedStyle(element);
    const forced =
      forcedColors ||
      (typeof window.matchMedia === "function" &&
        window.matchMedia("(forced-colors: active)").matches);
    context.strokeStyle = historyStrokeColor(styles, forced, direction);
    const { width, height } = element;
    const geometry = historyGeometry(
      {
        initialQuote: company.initialQuote,
        quote: company.quote,
        points,
      },
      scale,
      width,
      height,
    );
    context.clearRect(0, 0, width, height);
    const insetX = Math.min(6, width / 4);
    context.save();
    context.globalAlpha = 0.38;
    context.lineWidth = 2;
    context.setLineDash([6, 6]);
    context.beginPath();
    context.moveTo(insetX, geometry.baselineY);
    context.lineTo(width - insetX, geometry.baselineY);
    context.stroke();
    context.restore();
    context.lineWidth = 3;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    for (const [index, [x, y]] of geometry.path.entries()) {
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    }
    context.stroke();
    context.fillStyle = context.strokeStyle;
    context.beginPath();
    context.arc(
      geometry.last[0],
      geometry.last[1],
      Math.min(4.5, height / 10),
      0,
      Math.PI * 2,
    );
    context.fill();
  }, [
    company.initialQuote,
    company.quote,
    points,
    scale,
    direction,
    forcedColors,
  ]);

  const countLabel =
    points.length === 1
      ? "1 registrerad kurs"
      : `${points.length} registrerade kurser`;
  return (
    <canvas
      ref={canvas}
      className="tv-history-chart"
      width={640}
      height={80}
      role="img"
      aria-label={`Kurshistorik för ${company.name}: ${countLabel}, ${directionWord(direction)} ${move.label} sedan start`}
    />
  );
}

const directionWords: Record<MoveDirection, string> = {
  up: "ökning",
  down: "minskning",
  flat: "oförändrad",
};

function directionWord(direction: MoveDirection): string {
  return directionWords[direction];
}

function Move({ before, after }: { before: number; after: number }) {
  const { label } = priceMove(before, after);
  const direction = moveDirection(before, after);
  return (
    <span
      className="tv-move"
      data-direction={direction}
      aria-label={`${label} ${directionWord(direction)}`}
    >
      {label}
    </span>
  );
}

function AnimatedValue({
  identity,
  value,
  className,
}: Readonly<{
  identity: string;
  value: string;
  className: string;
}>) {
  const element = useRef<HTMLSpanElement>(null);
  const previous = useRef<{ identity: string; value: string } | null>(null);

  useEffect(() => {
    const prior = previous.current;
    previous.current = { identity, value };
    const node = element.current;
    if (!node || prior?.identity !== identity || prior?.value === value) {
      return;
    }
    node.classList.remove("tv-value-changed");
    // Force a reflow so the pop animation restarts on every change.
    node.getBoundingClientRect();
    node.classList.add("tv-value-changed");
    const timer = window.setTimeout(() => {
      node.classList.remove("tv-value-changed");
    }, 700);
    return () => window.clearTimeout(timer);
  }, [identity, value]);

  return (
    <span ref={element} className={className}>
      {value}
    </span>
  );
}

function QuoteBoard({
  party,
  history,
  tradeTotals = [],
}: Pick<PublicSnapshot, "party" | "history" | "tradeTotals">) {
  const pageCount = Math.max(
    1,
    Math.ceil(party.companies.length / quotesPerPage),
  );
  const { page, step } = useRotation(pageCount);
  const rows = party.companies.slice(
    page * quotesPerPage,
    (page + 1) * quotesPerPage,
  );
  const histories = new Map(
    history.map(({ companyId, points }) => [companyId, points]),
  );
  const totals = new Map(tradeTotals.map((total) => [total.companyId, total]));
  const scale = historyScale(
    party.companies.map((company) => ({
      initialQuote: company.initialQuote,
      quote: company.quote,
      points: histories.get(company.id) ?? [],
    })),
  );

  return (
    <section className="tv-panel tv-quotes">
      <div className="tv-panel-heading">
        <h2>Kurstavla</h2>
        <span>Virtuella SEK</span>
      </div>
      {rows.length ? (
        <table className="tv-quote-table">
          <thead>
            <tr>
              <th scope="col">Bolag och vd</th>
              <th scope="col">Kurs</th>
              <th scope="col">Sedan start</th>
              <th scope="col">Köpta / sålda</th>
              <th scope="col">Historik</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((company) => (
              <tr key={company.id}>
                <th
                  scope="row"
                  className={
                    company.name.length > 26 ||
                    companyCeoName(company).length > 26
                      ? "tv-long-name"
                      : undefined
                  }
                >
                  <span className="tv-company-name">{company.name}</span>
                  <span className="tv-company-ceo">
                    Vd: {companyCeoName(company)}
                  </span>
                </th>
                <td>
                  <AnimatedValue
                    identity={company.id}
                    className="tv-quote-value"
                    value={tvMoney(company.quote)}
                  />
                </td>
                <td>
                  <Move before={company.initialQuote} after={company.quote} />
                </td>
                <td>
                  <TradeTotals total={totals.get(company.id)} />
                </td>
                <td>
                  <HistoryChart
                    company={company}
                    points={histories.get(company.id) ?? []}
                    scale={scale}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="tv-muted">Inga bolag att visa.</p>
      )}
      <Pager page={page} pageCount={pageCount} step={step} />
    </section>
  );
}

function TradeTotals({
  total,
}: Readonly<{ total: CompanyTradeTotals | undefined }>) {
  return (
    <>
      <span className="tv-trade-count">
        {BigInt(total?.bought ?? "0").toLocaleString("sv-SE")}
      </span>
      <span className="tv-trade-separator"> / </span>
      <span className="tv-trade-count">
        {BigInt(total?.sold ?? "0").toLocaleString("sv-SE")}
      </span>
    </>
  );
}

function StandingsBoard({
  standings,
  final = false,
  pageSize = quotesPerPage,
  startingCash,
}: {
  standings: LeaderboardStanding[];
  final?: boolean;
  pageSize?: number;
  startingCash?: number;
}) {
  const ranked = rankStandings(standings);
  const pageCount = Math.max(1, Math.ceil(standings.length / pageSize));
  const { page, step } = useRotation(pageCount);
  const rows = ranked.slice(page * pageSize, (page + 1) * pageSize);

  return (
    <section
      className={`tv-panel tv-standings${final ? " tv-final-standings" : ""}`}
    >
      <div className="tv-panel-heading">
        <h2>{final ? "Slutställning" : "Ledartavla"}</h2>
        <span>Värde · avkastning mot startkapital</span>
      </div>
      {rows.length ? (
        <ol className="tv-ranking" role="list">
          {rows.map((standing) => {
            const {
              companyId,
              companyName,
              netValue,
              rank,
              returnBps,
              rankMovement,
            } = standing;
            const investorName = standingInvestorName(standing);
            const movement = rankMovementDisplay(rankMovement);
            const returnLabel = rankingReturnAriaLabel(returnBps, startingCash);
            const direction = returnDirection(returnBps) ?? undefined;
            return (
              <li key={companyId} value={rank}>
                <span className="tv-rank">
                  <span className="tv-rank-number">
                    <span className="tv-sr-only">Plats </span>
                    {rank}
                  </span>
                  {movement && (
                    <span
                      className="tv-rank-movement"
                      data-direction={movement.direction}
                      role="img"
                      aria-label={movement.ariaLabel}
                      title={movement.ariaLabel}
                    >
                      <span aria-hidden="true">{movement.label}</span>
                    </span>
                  )}
                </span>
                <span className="tv-ranking-name">
                  <strong>{investorName}</strong>
                  {companyName !== investorName && (
                    <span className="tv-ranking-company">{companyName}</span>
                  )}
                </span>
                <span className="tv-ranking-figures">
                  <AnimatedValue
                    identity={companyId}
                    className="tv-ranking-value"
                    value={tvMoney(netValue)}
                  />
                  <span
                    className="tv-ranking-return"
                    data-direction={direction}
                    title={returnLabel}
                  >
                    <span aria-hidden="true">{formatReturnBps(returnBps)}</span>
                    <span className="tv-sr-only">{returnLabel}</span>
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="tv-muted">Inga portföljer att visa.</p>
      )}
      <Pager page={page} pageCount={pageCount} step={step} />
    </section>
  );
}

function ExchangeBoard({ snapshot }: { snapshot: PublicSnapshot }) {
  const { party, history, standings, announcedGames, announcedDividends } =
    snapshot;
  const movers = marketMovers(party.companies);
  const nextGame = announcedGames[0];

  return (
    <div className="tv-exchange">
      <QuoteBoard
        party={party}
        history={history}
        tradeTotals={snapshot.tradeTotals}
      />
      <div className="tv-exchange-side">
        <PublicOptionalEvents
          events={snapshot.optionalEvents}
          companies={party.companies}
          className="tv-optional-events"
        />
        <PublicShareholderMeetings
          meetings={snapshot.shareholderMeetings}
          companies={party.companies}
          className="tv-optional-events"
        />
        <StandingsBoard
          standings={standings}
          startingCash={party.marketRules.initialCash}
        />
        {movers.length > 0 && (
          <section className="tv-panel tv-movers">
            <h2>Största kursrörelser</h2>
            <ul>
              {movers.map(({ company }) => (
                <li key={company.id}>
                  <span>{company.name}</span>
                  <Move before={company.initialQuote} after={company.quote} />
                </li>
              ))}
            </ul>
          </section>
        )}
        {nextGame && (
          <section className="tv-panel tv-activity">
            <h2>På programmet</h2>
            <p>{nextGame.name}</p>
          </section>
        )}
        {announcedDividends.length > 0 && (
          <section className="tv-panel tv-dividends">
            <h2>Utdelningar</h2>
            <ul>
              {announcedDividends.map((dividend) => (
                <li key={dividend.id}>
                  <span>{dividend.companyName}</span>
                  <strong>
                    {tvMoney(dividend.amountPerShare)} virtuella SEK per aktie
                  </strong>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

function AwardCard({
  title,
  winners,
  value,
  index = 0,
}: {
  title: string;
  winners: AwardWinner[];
  value: string;
  index?: number;
}) {
  const pageSize = 3;
  const pageCount = Math.max(1, Math.ceil(winners.length / pageSize));
  const { page, step } = useRotation(pageCount);
  const visibleWinners = winners.slice(page * pageSize, (page + 1) * pageSize);

  return (
    <section
      className="tv-panel tv-award"
      style={{ animationDelay: `${index * 120}ms` }}
    >
      <h3>{title}</h3>
      {visibleWinners.length > 0 ? (
        <ul role="list">
          {visibleWinners.map((winner) => (
            <li key={`${winner.name}-${winner.detail ?? ""}`}>
              <strong className="tv-award-name">{winner.name}</strong>
              {winner.detail && (
                <span className="tv-award-detail">{winner.detail}</span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="tv-muted">Ingen vinnare</p>
      )}
      <p className="tv-award-value">
        {value}
        {winners.length > 1 && " · Delad utmärkelse"}
      </p>
      <Pager page={page} pageCount={pageCount} step={step} />
    </section>
  );
}

function Retrospective({
  news,
  companies,
}: Readonly<{
  news: MarketNews[];
  companies: PublicParty["companies"];
}>) {
  const pageSize = 4;
  const pageCount = Math.max(1, Math.ceil(news.length / pageSize));
  const { page, step } = useRotation(pageCount);
  const items = news.slice(page * pageSize, (page + 1) * pageSize);

  return (
    <section className="tv-panel tv-retrospective">
      <h2>Kvällens börshändelser</h2>
      <ol role="list">
        {items.map((item) => {
          const placements =
            item.kind === "game" && item.placements
              ? formatGamePlacements(item.placements, companies)
              : [];
          return (
            <li key={item.id}>
              <time dateTime={item.createdAt}>
                {newsTime.format(new Date(item.createdAt))}
              </time>
              <span>
                {item.reason}
                {placements.length > 0
                  ? ` · Resultat: ${placements.join("; ")}`
                  : ""}
              </span>
            </li>
          );
        })}
      </ol>
      <Pager page={page} pageCount={pageCount} step={step} />
    </section>
  );
}

function FinalCeremony({
  results,
  news,
  standings,
  startingCash,
}: {
  results: FinalResults;
  news: MarketNews[];
  standings: LeaderboardStanding[];
  startingCash?: number;
}) {
  const { awards, companies, mostApprovedMissions } = results;
  const topInvestor = standings[0];
  const topGrowth = companies.find(({ id }) => id === awards.growth[0]);
  const investorWinners = investorAwardNames(results).map((name) => ({
    name,
  }));
  const growthWinners = companyAwardWinners(awards.growth, companies);
  const missionWinners = companyAwardWinners(awards.missions, companies);

  return (
    <div className="tv-ceremony">
      <section className="tv-ceremony-awards" aria-labelledby="award-ceremony">
        <h2 id="award-ceremony">Prisceremoni</h2>
        <div className="tv-awards">
          <AwardCard
            title="Årets investerare"
            winners={investorWinners}
            value={
              topInvestor
                ? `${tvMoney(topInvestor.netValue)} virtuella SEK`
                : ""
            }
            index={0}
          />
          <AwardCard
            title="Kvällens kursraket"
            winners={growthWinners}
            value={
              topGrowth
                ? priceMove(topGrowth.initialQuote, topGrowth.quote).label
                : ""
            }
            index={1}
          />
          <AwardCard
            title="Flest godkända uppdrag"
            winners={missionWinners}
            value={String(mostApprovedMissions)}
            index={2}
          />
        </div>
      </section>
      <div className="tv-final">
        <StandingsBoard
          standings={standings}
          final
          pageSize={4}
          startingCash={startingCash}
        />
        <Retrospective news={news} companies={companies} />
      </div>
    </div>
  );
}

function TickerItem({
  entry,
  compact = false,
  ariaHidden = false,
}: Readonly<{
  entry: TickerEntry;
  /** Marquee/static strip: single line with capped text. */
  compact?: boolean;
  ariaHidden?: boolean;
}>) {
  const time = formatNewsTime(entry.createdAt);
  return (
    <span
      className="tv-ticker-item"
      data-result={entry.result ? "true" : undefined}
      aria-hidden={ariaHidden ? "true" : undefined}
    >
      {time && <time dateTime={entry.createdAt}>{time}</time>}
      <span className="tv-ticker-reason" title={entry.reason}>
        {compact ? entry.shortReason : entry.reason}
      </span>
      {entry.placements.map((placement, index) => (
        <span className="tv-ticker-placement" key={`${index}-${placement}`}>
          {compact
            ? compactTickerText(placement, TICKER_PLACEMENT_MAX)
            : placement}
        </span>
      ))}
      {entry.count > 1 && (
        <span className="tv-ticker-count">· {entry.count} händelser</span>
      )}
      {entry.change && (
        <span className="tv-ticker-change">
          {entry.change.companyName}{" "}
          <span
            className="tv-move"
            data-direction={entry.change.direction}
            aria-label={`${entry.change.label} ${directionWord(entry.change.direction)}`}
          >
            {entry.change.label}
          </span>
          {entry.change.otherCompanies > 0 && (
            <span className="tv-ticker-others">
              {" "}
              +{entry.change.otherCompanies} bolag
            </span>
          )}
        </span>
      )}
    </span>
  );
}

function TickerShell({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <section className="tv-news tv-ticker" aria-label="Börsnytt">
      <h2>Börsnytt</h2>
      {children}
    </section>
  );
}

function NewsTicker({
  news,
  companies,
}: Readonly<{
  news: MarketNews[];
  companies: PublicParty["companies"];
}>) {
  const motion = useTvMotion();
  const entries = buildTickerEntries(news, companies, 4);

  if (!entries.length) {
    return (
      <TickerShell>
        <p className="tv-muted">
          Inga händelser ännu – börsens nyheter visas här.
        </p>
      </TickerShell>
    );
  }

  if (!motion) {
    return (
      <TickerShell>
        {/* The reduced-motion ticker is a scrollable region: it must stay
            keyboard-focusable (WCAG 2.1.1) and keep list semantics for
            assistive tech, hence the explicit role and tabIndex. */}
        <ul
          className="tv-ticker-list"
          aria-label="Senaste händelser"
          role="list" // NOSONAR explicit list role is intentional a11y documentation
          tabIndex={0} // NOSONAR scrollable news region must be keyboard-focusable
        >
          {entries.map((entry) => (
            <li key={entry.id}>
              <TickerItem entry={entry} />
            </li>
          ))}
        </ul>
      </TickerShell>
    );
  }

  // One short event is shown once, statically: no repeating placeholder
  // loop. A richer or longer single event scrolls instead of clipping.
  const repeatCount =
    entries.length === 1 ? 1 : tickerGroupRepeatCount(entries);
  const staticSingle =
    entries.length === 1 && tickerUsesStaticStrip(entries[0]!);
  if (staticSingle) {
    return (
      <TickerShell>
        <div className="tv-ticker-viewport">
          <div className="tv-ticker-static">
            <TickerItem entry={entries[0]!} compact />
          </div>
        </div>
      </TickerShell>
    );
  }

  const style = {
    "--tv-ticker-duration": `${tickerDurationSeconds(entries, repeatCount)}s`,
  } as CSSProperties;
  const renderGroup = (group: "primary" | "duplicate") =>
    Array.from({ length: repeatCount }).flatMap((_, iteration) =>
      entries.map((entry) => (
        <TickerItem
          key={`${group}-${iteration}-${entry.id}`}
          entry={entry}
          compact
          ariaHidden={group === "primary" && iteration > 0}
        />
      )),
    );

  return (
    <TickerShell>
      <div className="tv-ticker-viewport">
        <div className="tv-ticker-track" style={style}>
          <div className="tv-ticker-group">{renderGroup("primary")}</div>
          <div className="tv-ticker-group" aria-hidden="true">
            {renderGroup("duplicate")}
          </div>
        </div>
      </div>
    </TickerShell>
  );
}

function NextGameBoard({
  nextGame,
}: Readonly<{
  nextGame: NonNullable<PublicSnapshot["nextGame"]>;
}>) {
  return (
    <section className="tv-panel tv-next-game" aria-label="Nästa spel">
      <h2>Gå med i nästa spel</h2>
      <p>{nextGame.name}</p>
      <img
        src={`/api/parties/${encodeURIComponent(nextGame.partyId)}/join-qr`}
        alt="Skanna QR-koden för att gå med i nästa spel"
        width={240}
        height={240}
      />
      <p>
        Spelkod <strong className="tv-join-code">{nextGame.joinCode}</strong>
      </p>
      <a href={nextGame.joinUrl}>{new URL(nextGame.joinUrl).host}/play</a>
    </section>
  );
}

function ActivityPresentation({
  party,
  activity,
  hasResult,
  onShowOverview,
  onShowResult,
}: {
  party: PublicParty;
  activity: NonNullable<PublicParty["marketStatus"]["activeActivity"]>;
  hasResult: boolean;
  onShowOverview: () => void;
  onShowResult: () => void;
}) {
  const settled = activity.resultState === "settled";
  return (
    <section
      className="tv-panel tv-activity-stage"
      aria-labelledby="tv-activity-title"
      data-activity-state={activity.resultState}
    >
      <p className="tv-activity-kicker">Aktivitet pågår</p>
      <h2 id="tv-activity-title">{activity.name}</h2>
      <p className="tv-activity-halt">
        {settled
          ? "Resultatet är fastställt. Handeln är fortsatt pausad tills värden avslutar aktiviteten."
          : "Handeln är pausad medan aktiviteten pågår. Kurser och resultat visas när värden har fastställt resultatet."}
      </p>
      <dl className="tv-activity-facts">
        <div>
          <dt>Marknad</dt>
          <dd>Handel pausad</dd>
        </div>
        <div>
          <dt>Aktivitet</dt>
          <dd>{settled ? "Resultat fastställt" : "Pågår"}</dd>
        </div>
        <div>
          <dt>Bolag</dt>
          <dd>{party.companies.length}</dd>
        </div>
      </dl>
      <div className="tv-activity-actions">
        {hasResult && (
          <button type="button" onClick={onShowResult}>
            Visa resultat
          </button>
        )}
        <button
          type="button"
          className="tv-primary-action"
          onClick={onShowOverview}
        >
          Visa marknadsöversikt
        </button>
      </div>
    </section>
  );
}

function ResultImpact({ entry }: Readonly<{ entry: ActivityResultEntry }>) {
  return (
    <div className="tv-result-impact">
      {entry.beforeQuote !== null &&
      entry.afterQuote !== null &&
      entry.moveLabel !== null ? (
        <p className="tv-result-quotes">
          <span>
            {tvMoney(entry.beforeQuote)} → {tvMoney(entry.afterQuote)}
          </span>
          <span
            className="tv-move"
            data-direction={entry.direction ?? "flat"}
            aria-label={`${entry.moveLabel} ${directionWord(entry.direction ?? "flat")}`}
          >
            {entry.moveLabel}
          </span>
        </p>
      ) : (
        <p className="tv-result-quotes tv-muted">
          Ingen kursändring registrerad
        </p>
      )}
      {entry.recordedEffectLabel && (
        <p className="tv-result-effect">
          Registrerad effekt {entry.recordedEffectLabel}
        </p>
      )}
    </div>
  );
}

function ResultCard({ entry }: Readonly<{ entry: ActivityResultEntry }>) {
  return (
    <li
      className="tv-result-card"
      data-rank={entry.rank ?? "other"}
      data-winner={entry.isWinner ? "true" : undefined}
    >
      <span className="tv-result-card-rank">{entry.rank ?? "•"}</span>
      <div className="tv-result-card-name">
        <strong>{entry.companyName}</strong>
        <span className="tv-company-ceo">Vd: {entry.ceoName}</span>
      </div>
      <span className="tv-result-card-outcome">{entry.outcomeLabel}</span>
      <ResultImpact entry={entry} />
    </li>
  );
}

function ResultReveal({
  result,
  companies,
  revealDurationMs,
  onDismiss,
}: {
  result: NonNullable<ReturnType<typeof committedActivityResult>>;
  companies: PublicParty["companies"];
  revealDurationMs: number;
  onDismiss: () => void;
}) {
  const presentation = buildActivityResultPresentation(result, companies);
  return (
    <section
      className="tv-panel tv-result-reveal"
      aria-labelledby="tv-result-title"
      data-activity-id={result.activityId}
    >
      <header className="tv-result-head">
        <div>
          <p className="tv-result-kicker">Resultat fastställt</p>
          <h2 id="tv-result-title">Resultat för {result.name}</h2>
        </div>
        <button
          type="button"
          className="tv-result-dismiss"
          onClick={onDismiss}
          aria-label="Dölj resultat"
        >
          Dölj resultat
        </button>
      </header>

      <section
        className="tv-result-winner"
        aria-label={
          presentation.winners.length > 1 ? "Delade vinnare" : "Vinnare"
        }
      >
        <p className="tv-result-winner-label">
          {presentation.winners.length > 1
            ? "Delade vinnare"
            : presentation.winners.length === 1
              ? "Vinnare"
              : "Inga förstaplatser registrerade"}
        </p>
        {presentation.winners.length > 0 && (
          <ul className="tv-result-winner-names" role="list">
            {presentation.winners.map((winner) => (
              <li key={winner.companyId}>
                <strong>{winner.companyName}</strong>
                <span className="tv-company-ceo">Vd: {winner.ceoName}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {presentation.topThree.length > 0 && (
        <section className="tv-result-section" aria-label="Topp tre">
          <h3>Topp tre</h3>
          <ol className="tv-result-cards" role="list">
            {presentation.topThree.map((entry) => (
              <ResultCard key={entry.companyId} entry={entry} />
            ))}
          </ol>
        </section>
      )}

      {presentation.remaining.length > 0 && (
        <section className="tv-result-section" aria-label="Övriga resultat">
          <h3>Övriga resultat</h3>
          <ol className="tv-result-remaining-list" role="list">
            {presentation.remaining.map((entry) => (
              <li className="tv-result-row" key={entry.companyId}>
                <span className="tv-result-rank">{entry.rank ?? "•"}</span>
                <span className="tv-result-row-name">
                  <strong>{entry.companyName}</strong>
                  <span className="tv-company-ceo">Vd: {entry.ceoName}</span>
                </span>
                <span className="tv-result-row-outcome">
                  {entry.outcomeLabel}
                </span>
                <ResultImpact entry={entry} />
              </li>
            ))}
          </ol>
        </section>
      )}

      <p className="tv-result-foot">
        Visas i {Math.round(revealDurationMs / 1000)} sekunder och återgår sedan
        automatiskt. Marknaden påverkas inte.
      </p>
    </section>
  );
}

export function TvDashboard() {
  const partyId = partyParamFrom(window.location.search) || undefined;
  const { snapshot, phase, error } = useLiveSnapshot(partyId ?? null, "public");
  const { party, standings = [], news = [], nextGame } = snapshot ?? {};
  const motion = useMotionEnabled();
  const [revealDurationMs] = useState(() =>
    resultRevealDurationMs(window.location.search),
  );
  const [activityOverview, setActivityOverview] = useState(false);

  const contentMode = snapshot && party ? tvContentMode(snapshot) : null;
  const activity = snapshot ? activeTvActivity(snapshot) : null;
  const activityId = activity?.id ?? null;
  const committedResult =
    snapshot && contentMode === "activity"
      ? committedActivityResult(snapshot)
      : null;
  const resultKey = committedResult ? resultRevealKey(committedResult) : null;
  const resultTimestamp = committedResult
    ? (committedResult.settledAt ?? committedResult.createdAt)
    : null;
  const reveal = useResultReveal(
    partyId,
    resultKey,
    revealDurationMs,
    resultTimestamp,
  );
  const resultRevealVisible = reveal.visible && committedResult !== null;

  useEffect(() => {
    setActivityOverview(false);
  }, [partyId, activityId]);

  useEffect(() => {
    if (resultKey) setActivityOverview(false);
  }, [resultKey]);

  const showActivityOverview =
    contentMode === "activity" && activityOverview && !resultRevealVisible;

  const activityName = activeActivityName(party);
  const announcement = party
    ? tvLiveAnnouncement({
        marketLabel: marketLabels[party.state],
        activeActivityName: activityName,
        latestNews: news[0],
        companies: party.companies,
      })
    : "";

  const contentKey =
    contentMode === "lobby"
      ? "lobby"
      : contentMode === "final"
        ? "final"
        : contentMode === "activity"
          ? resultRevealVisible
            ? `result-${resultKey}`
            : showActivityOverview
              ? `activity-overview-${activityId}`
              : `activity-${activityId}`
          : "market";

  return (
    <TvMotionContext.Provider value={motion}>
      <main className="tv-board" data-tv-motion={motion ? "on" : "off"}>
        {party && (
          <p
            className="tv-sr-only"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {announcement}
          </p>
        )}
        <BoardHeader
          party={party}
          partyId={partyId ?? undefined}
          phase={partyId ? phase : undefined}
          marketIndex={snapshot?.marketIndex}
          activityOverview={showActivityOverview}
          onShowActivity={() => setActivityOverview(false)}
        />
        <div className="tv-content" key={contentKey}>
          {!partyId ? (
            <p className="tv-empty">
              Öppna sällskapets börstavla via länken i värdvyn.
            </p>
          ) : error ? (
            <p className="tv-empty" role="alert">
              {error}
            </p>
          ) : snapshot && party ? (
            contentMode === "lobby" ? (
              <LobbyBoard party={party} />
            ) : contentMode === "final" ? (
              <ClosingReportStage reporter={snapshot.reporter}>
                {snapshot.finalResults ? (
                  <FinalCeremony
                    results={snapshot.finalResults}
                    news={news}
                    standings={standings}
                    startingCash={party.marketRules.initialCash}
                  />
                ) : (
                  <div className="tv-final">
                    <StandingsBoard
                      standings={standings}
                      final
                      startingCash={party.marketRules.initialCash}
                    />
                    <QuoteBoard
                      party={party}
                      history={snapshot.history}
                      tradeTotals={snapshot.tradeTotals}
                    />
                  </div>
                )}
              </ClosingReportStage>
            ) : contentMode === "activity" && activity ? (
              resultRevealVisible && committedResult ? (
                <ResultReveal
                  result={committedResult}
                  companies={party.companies}
                  revealDurationMs={revealDurationMs}
                  onDismiss={reveal.dismiss}
                />
              ) : showActivityOverview ? (
                <ExchangeBoard snapshot={snapshot} />
              ) : (
                <ActivityPresentation
                  party={party}
                  activity={activity}
                  hasResult={committedResult !== null}
                  onShowOverview={() => setActivityOverview(true)}
                  onShowResult={reveal.replay}
                />
              )
            ) : (
              <ExchangeBoard snapshot={snapshot} />
            )
          ) : (
            <p className="tv-empty">Hämtar sällskapet…</p>
          )}
        </div>
        {snapshot?.reporter.active &&
          shouldShowReporterOverlay({
            mode: contentMode ?? undefined,
            resultRevealVisible,
          }) && (
            <ReporterOverlay
              key={snapshot.reporter.active.id}
              message={snapshot.reporter.active}
              companies={party?.companies ?? []}
            />
          )}
        {nextGame && contentMode !== "activity" && (
          <NextGameBoard nextGame={nextGame} />
        )}
        {party && !snapshot?.finalResults && !resultRevealVisible && (
          <NewsTicker
            key={news[0]?.id}
            news={news}
            companies={party.companies}
          />
        )}
      </main>
    </TvMotionContext.Provider>
  );
}
