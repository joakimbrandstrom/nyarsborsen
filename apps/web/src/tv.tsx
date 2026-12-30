import type { PublicParty } from "@nyarsborsen/shared/lobby";
import type {
  FinalResults,
  CompanyTradeTotals,
  MarketHistory,
  MarketNews,
  PublicSnapshot,
  Standing,
} from "@nyarsborsen/shared/live";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { formatGamePlacements } from "./activity-results.js";
import { useLiveSnapshot, type LivePhase } from "./live.js";
import { MusicPanel } from "./music-panel.js";
import { PublicOptionalEvents } from "./optional-event-board.js";
import { partyParamFrom } from "./party-param.js";
import { ReporterOverlay } from "./reporter-overlay.js";
import { PublicShareholderMeetings } from "./shareholder-meeting-board.js";
import {
  buildTickerEntries,
  companyAwardWinners,
  companyCeoName,
  investorAwardNames,
  marketMovers,
  moveDirection,
  priceMove,
  rankStandings,
  sparkline,
  standingInvestorName,
  tickerDurationSeconds,
  tickerGroupRepeatCount,
  tvLiveAnnouncement,
  tvMoney,
  type AwardWinner,
  type MoveDirection,
  type TickerEntry,
} from "./tv-data.js";
import {
  readStoredTvMotion,
  readTvPreferences,
  toggleTvPreference,
  tvPreferenceLabels,
  writeTvPreference,
  type TvPreferences,
} from "./tv-preferences.js";
import {
  createTvSoundPlayer,
  soundCueForChange,
  soundSignature,
  type TvSoundPlayer,
  type TvSoundSignature,
} from "./tv-sound.js";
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

function useTvPreferences() {
  const [preferences, setPreferences] = useState<TvPreferences>(() =>
    readTvPreferences(undefined, prefersReducedMotion()),
  );

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => {
      // An explicit TV choice always wins; otherwise follow the operating
      // system so reduced-motion remains the default on a fresh TV browser.
      if (readStoredTvMotion() !== undefined) return;
      setPreferences((current) => ({ ...current, motion: !media.matches }));
    };
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  function toggle(key: keyof TvPreferences): TvPreferences {
    const next = toggleTvPreference(preferences, key);
    setPreferences(next);
    writeTvPreference(undefined, key, next[key]);
    return next;
  }

  return { preferences, toggle };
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
const quotesPerPage = 6;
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

function PresentationControls({
  preferences,
  onToggle,
}: {
  preferences: TvPreferences;
  onToggle: (key: keyof TvPreferences) => void;
}) {
  const labels = tvPreferenceLabels(preferences);
  return (
    <div className="tv-controls" role="group" aria-label="TV-inställningar">
      <button
        type="button"
        aria-pressed={preferences.sound}
        onClick={() => onToggle("sound")}
      >
        {labels.sound}
      </button>
      <button
        type="button"
        aria-pressed={preferences.motion}
        onClick={() => onToggle("motion")}
      >
        {labels.motion}
      </button>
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

function BoardHeader({
  party,
  partyId,
  phase,
  preferences,
  onTogglePreference,
}: {
  party?: PublicParty;
  partyId?: string;
  phase?: LivePhase;
  preferences: TvPreferences;
  onTogglePreference: (key: keyof TvPreferences) => void;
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
        <PresentationControls
          preferences={preferences}
          onToggle={onTogglePreference}
        />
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

function Sparkline({
  points,
  quote,
  direction,
  companyName,
}: {
  points: MarketHistory["points"];
  quote: number;
  direction: number;
  companyName: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [forcedColors, setForcedColors] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(forced-colors: active)").matches,
  );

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
    context.strokeStyle = forced
      ? styles.color || "CanvasText"
      : styles
          .getPropertyValue(
            direction > 0
              ? "--tv-up"
              : direction < 0
                ? "--tv-down"
                : "--tv-gold",
          )
          .trim() ||
        (direction > 0 ? "#65d6ad" : direction < 0 ? "#ff9a91" : "#b99d66");
    const { width, height } = element;
    context.clearRect(0, 0, width, height);
    context.lineWidth = 3;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    for (const [index, [x, y]] of sparkline(
      points,
      quote,
      width,
      height,
    ).entries()) {
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    }
    context.stroke();
  }, [points, quote, direction, forcedColors]);

  const countLabel =
    points.length === 1
      ? "1 registrerad kurs"
      : `${points.length} registrerade kurser`;
  return (
    <canvas
      ref={canvas}
      width={280}
      height={72}
      role="img"
      aria-label={`Kurshistorik för ${companyName}: ${countLabel}`}
    />
  );
}

function directionWord(direction: MoveDirection): string {
  return direction === "up"
    ? "ökning"
    : direction === "down"
      ? "minskning"
      : "oförändrad";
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
}: {
  identity: string;
  value: string;
  className: string;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const previous = useRef<{ identity: string; value: string } | null>(null);

  useEffect(() => {
    const prior = previous.current;
    previous.current = { identity, value };
    const node = element.current;
    if (
      !node ||
      !prior ||
      prior.identity !== identity ||
      prior.value === value
    ) {
      return;
    }
    node.classList.remove("tv-value-changed");
    void node.offsetWidth;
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
                    company.name.length > 35 ? "tv-long-name" : undefined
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
                  <Sparkline
                    points={histories.get(company.id) ?? []}
                    quote={company.quote}
                    direction={company.quote - company.initialQuote}
                    companyName={company.name}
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
}: {
  standings: Standing[];
  final?: boolean;
  pageSize?: number;
}) {
  const ranked = rankStandings(standings);
  const pageCount = final
    ? Math.max(1, Math.ceil(standings.length / pageSize))
    : 1;
  const { page, step } = useRotation(pageCount);
  const rows = final
    ? ranked.slice(page * pageSize, (page + 1) * pageSize)
    : ranked.slice(0, 5);

  return (
    <section
      className={`tv-panel tv-standings${final ? " tv-final-standings" : ""}`}
    >
      <div className="tv-panel-heading">
        <h2>{final ? "Slutställning" : "Ledartavla"}</h2>
        <span>Portföljvärde</span>
      </div>
      {rows.length ? (
        <ol className="tv-ranking" role="list">
          {rows.map((standing) => {
            const { companyId, companyName, netValue, rank } = standing;
            const investorName = standingInvestorName(standing);
            return (
              <li key={companyId} value={rank}>
                <span className="tv-rank">
                  <span className="tv-sr-only">Plats </span>
                  {rank}
                </span>
                <span className="tv-ranking-name">
                  <strong>{investorName}</strong>
                  {companyName !== investorName && (
                    <span className="tv-ranking-company">{companyName}</span>
                  )}
                </span>
                <AnimatedValue
                  identity={companyId}
                  className="tv-ranking-value"
                  value={tvMoney(netValue)}
                />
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
        <StandingsBoard standings={standings} />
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
}: {
  results: FinalResults;
  news: MarketNews[];
}) {
  const { awards, companies, standings, mostApprovedMissions } = results;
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
        <StandingsBoard standings={standings} final pageSize={4} />
        <Retrospective news={news} companies={companies} />
      </div>
    </div>
  );
}

function TickerItem({
  entry,
  ariaHidden = false,
}: {
  entry: TickerEntry;
  ariaHidden?: boolean;
}) {
  return (
    <span
      className="tv-ticker-item"
      data-result={entry.result ? "true" : undefined}
      aria-hidden={ariaHidden ? "true" : undefined}
    >
      <time dateTime={entry.createdAt}>
        {newsTime.format(new Date(entry.createdAt))}
      </time>
      <span className="tv-ticker-reason">{entry.reason}</span>
      {entry.placements.map((placement) => (
        <span className="tv-ticker-placement" key={placement}>
          {placement}
        </span>
      ))}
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
        </span>
      )}
    </span>
  );
}

function NewsTicker({
  news,
  companies,
}: {
  news: MarketNews[];
  companies: PublicParty["companies"];
}) {
  const motion = useTvMotion();
  const entries = buildTickerEntries(news, companies, 4);

  if (!entries.length) {
    return (
      <section className="tv-news tv-ticker" aria-label="Börsnytt">
        <h2>Börsnytt</h2>
        <p className="tv-muted">Börsens händelser visas här.</p>
      </section>
    );
  }

  if (!motion) {
    return (
      <section className="tv-news tv-ticker" aria-label="Börsnytt">
        <h2>Börsnytt</h2>
        <ul className="tv-ticker-list" role="list" tabIndex={0}>
          {entries.map((entry) => (
            <li key={entry.id}>
              <TickerItem entry={entry} />
            </li>
          ))}
        </ul>
      </section>
    );
  }

  const repeatCount = tickerGroupRepeatCount(entries);
  const style = {
    "--tv-ticker-duration": `${tickerDurationSeconds(entries, repeatCount)}s`,
  } as CSSProperties;
  const renderGroup = (group: "primary" | "duplicate") =>
    Array.from({ length: repeatCount }).flatMap((_, iteration) =>
      entries.map((entry) => (
        <TickerItem
          key={`${group}-${iteration}-${entry.id}`}
          entry={entry}
          ariaHidden={group === "primary" && iteration > 0}
        />
      )),
    );

  return (
    <section className="tv-news tv-ticker" aria-label="Börsnytt">
      <h2>Börsnytt</h2>
      <div className="tv-ticker-viewport">
        <div className="tv-ticker-track" style={style}>
          <div className="tv-ticker-group">{renderGroup("primary")}</div>
          <div className="tv-ticker-group" aria-hidden="true">
            {renderGroup("duplicate")}
          </div>
        </div>
      </div>
    </section>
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

export function TvDashboard() {
  const partyId = partyParamFrom(window.location.search) || undefined;
  const { snapshot, phase, error } = useLiveSnapshot(partyId ?? null, "public");
  const { party, standings = [], news = [], nextGame } = snapshot ?? {};
  const { preferences, toggle } = useTvPreferences();
  const soundPlayer = useRef<TvSoundPlayer | null>(null);
  if (soundPlayer.current === null) {
    soundPlayer.current = createTvSoundPlayer();
  }
  const previousSound = useRef<TvSoundSignature | null | undefined>(undefined);

  useEffect(() => {
    const player = soundPlayer.current;
    return () => player?.dispose();
  }, []);

  useEffect(() => {
    const current = soundSignature(snapshot);
    if (previousSound.current === undefined) {
      previousSound.current = current;
      return;
    }
    const cue = soundCueForChange(previousSound.current, current);
    previousSound.current = current;
    if (preferences.sound && cue) soundPlayer.current?.play(cue);
  }, [snapshot, preferences.sound]);

  useEffect(() => {
    if (!preferences.sound) return;
    const unlock = () => {
      void soundPlayer.current?.unlock();
    };
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, [preferences.sound]);

  function handleTogglePreference(key: keyof TvPreferences) {
    const next = toggle(key);
    if (key === "sound" && next.sound) {
      const player = soundPlayer.current;
      if (player) void player.unlock().then(() => player.play("ready"));
    }
  }

  const activityName = activeActivityName(party);
  const announcement = party
    ? tvLiveAnnouncement({
        marketLabel: marketLabels[party.state],
        activeActivityName: activityName,
        latestNews: news[0],
        companies: party.companies,
      })
    : "";

  return (
    <TvMotionContext.Provider value={preferences.motion}>
      <main
        className="tv-board"
        data-tv-motion={preferences.motion ? "on" : "off"}
        data-tv-sound={preferences.sound ? "on" : "off"}
      >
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
          preferences={preferences}
          onTogglePreference={handleTogglePreference}
        />
        <div
          className="tv-content"
          key={
            party?.state === "lobby"
              ? "lobby"
              : ["closed", "archived"].includes(party?.state ?? "")
                ? "final"
                : "market"
          }
        >
          {!partyId ? (
            <p className="tv-empty">
              Öppna sällskapets börstavla via länken i värdvyn.
            </p>
          ) : error ? (
            <p className="tv-empty" role="alert">
              {error}
            </p>
          ) : snapshot && party ? (
            party.state === "lobby" ? (
              <LobbyBoard party={party} />
            ) : snapshot.finalResults ? (
              <FinalCeremony results={snapshot.finalResults} news={news} />
            ) : party.state === "closed" || party.state === "archived" ? (
              <div className="tv-final">
                <StandingsBoard standings={standings} final />
                <QuoteBoard
                  party={party}
                  history={snapshot.history}
                  tradeTotals={snapshot.tradeTotals}
                />
              </div>
            ) : (
              <ExchangeBoard snapshot={snapshot} />
            )
          ) : (
            <p className="tv-empty">Hämtar sällskapet…</p>
          )}
        </div>
        {party && <MusicPanel partyId={party.id} music={party.music} />}
        {snapshot?.reporter.active && (
          <ReporterOverlay
            key={snapshot.reporter.active.id}
            message={snapshot.reporter.active}
            companies={party?.companies ?? []}
          />
        )}
        {nextGame && <NextGameBoard nextGame={nextGame} />}
        {party && !snapshot?.finalResults && (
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
