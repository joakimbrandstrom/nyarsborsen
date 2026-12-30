import type { PlayerSnapshot } from "@nyarsborsen/shared/live";
import type { PublicCompany } from "@nyarsborsen/shared/lobby";
import type {
  TradeReceipt,
  TradeRequest,
  TradeSide,
} from "@nyarsborsen/shared/trading";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatGamePlacements } from "./activity-results.js";
import type { LivePhase } from "./live.js";
import {
  formatVirtualMoney,
  matchesTradeQuote,
  newTradeKey,
  previewTrade,
  readPendingTrade,
  rememberPendingTrade,
} from "./player-trade.js";
import "./player-market.css";

type Draft = { companyId: string; side: TradeSide };

const percentFormat = new Intl.NumberFormat("sv-SE", {
  style: "percent",
  maximumFractionDigits: 2,
  signDisplay: "exceptZero",
});
const timeFormat = new Intl.DateTimeFormat("sv-SE", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function actionLabel(side: TradeSide) {
  return side === "buy" ? "Köp" : "Sälj";
}

function QuoteHistory({
  company,
  history,
}: {
  company: PublicCompany;
  history: PlayerSnapshot["history"];
}) {
  const points =
    history.find(({ companyId }) => companyId === company.id)?.points ?? [];
  if (!points.length) return null;
  return (
    <details className="player-history">
      <summary>
        Kurshistorik
        <span className="player-visually-hidden"> för {company.name}</span>
      </summary>
      <ul className="player-lines">
        {points.toReversed().map((point) => (
          <li key={point.revision}>
            <time dateTime={point.createdAt}>
              {timeFormat.format(new Date(point.createdAt))}
            </time>
            <span>{formatVirtualMoney(point.quote)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function PlayerMarket({
  snapshot,
  phase,
  token,
  refresh,
}: {
  snapshot: PlayerSnapshot;
  phase: LivePhase;
  token: string;
  refresh: () => void;
}) {
  const {
    party,
    player,
    portfolio,
    history,
    news,
    announcedDividends,
    dividendCredits,
  } = snapshot;
  const storageKey = `nyarsborsen.pending-trade.${party.id}.${player.id}`;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [quantity, setQuantity] = useState("1");
  const [preview, setPreview] = useState<TradeRequest | null>(null);
  const [pending, setPending] = useState(() => readPendingTrade(storageKey));
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{
    message: string;
    error: boolean;
  }>();
  const inFlight = useRef(false);
  const ticketHeading = useRef<HTMLHeadingElement>(null);
  const ticket = pending ?? preview;
  const selectedCompany = party.companies.find(
    ({ id }) => id === (ticket ?? draft)?.companyId,
  );
  const activityHalt =
    party.marketStatus?.activityHalt === true
      ? party.marketStatus.activeActivity
      : null;
  const canTrade = phase === "connected" && party.state === "open";
  const quoteChanged =
    preview !== null && !matchesTradeQuote(preview, selectedCompany);
  const holdingsByCompany = new Map(
    portfolio.holdings.map((holding) => [holding.companyId, holding.quantity]),
  );
  const focusTicket = ticket?.idempotencyKey ?? draft?.companyId;
  useEffect(() => {
    if (focusTicket) ticketHeading.current?.focus();
  }, [focusTicket]);

  function beginTrade(companyId: string, side: TradeSide) {
    if (
      pending ||
      inFlight.current ||
      !canTrade ||
      companyId === player.company.id
    )
      return;
    if (side === "sell" && !holdingsByCompany.get(companyId)) return;
    setFeedback(undefined);
    setPreview(null);
    setQuantity("1");
    setDraft({ companyId, side });
    ticketHeading.current?.focus();
  }

  function prepareTrade(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !draft ||
      !selectedCompany ||
      !canTrade ||
      selectedCompany.id === player.company.id
    )
      return;
    try {
      const prepared = previewTrade(
        selectedCompany,
        draft.side,
        quantity,
        portfolio.cash,
        holdingsByCompany.get(selectedCompany.id) ?? 0,
      );
      setFeedback(undefined);
      setPreview({ ...prepared, idempotencyKey: newTradeKey() });
    } catch (error) {
      setFeedback({ message: (error as Error).message, error: true });
    }
  }

  async function confirmTrade() {
    if (!ticket || inFlight.current || phase !== "connected") return;
    if (!pending && (!canTrade || quoteChanged)) return;

    inFlight.current = true;
    setSending(true);
    setFeedback(undefined);
    setPending(ticket);
    setPreview(null);
    rememberPendingTrade(storageKey, ticket);

    try {
      const response = await fetch(
        `/api/parties/${encodeURIComponent(party.id)}/trades`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(ticket),
          signal: AbortSignal.timeout(10_000),
        },
      );
      const result = await response.json();
      if (response.ok && typeof result.id === "string") {
        const receipt = result as TradeReceipt;
        setFeedback({
          message: `${receipt.side === "buy" ? "Köpte" : "Sålde"} ${receipt.quantity} ${receipt.quantity === 1 ? "aktie" : "aktier"} i ${selectedCompany?.name ?? "bolaget"} för ${formatVirtualMoney(receipt.total)}.`,
          error: false,
        });
        setDraft(null);
      } else if (
        response.status >= 400 &&
        response.status < 500 &&
        response.status !== 408 &&
        response.status !== 429 &&
        typeof result.message === "string"
      ) {
        setFeedback({ message: result.message, error: true });
        setDraft({ companyId: ticket.companyId, side: ticket.side });
        setQuantity(String(ticket.quantity));
      } else {
        throw new Error("Trade status is uncertain");
      }
      setPending(null);
      rememberPendingTrade(storageKey, null);
    } catch {
      setFeedback({
        message:
          "Det gick inte att få besked om affären. Försök igen med samma affär.",
        error: true,
      });
    } finally {
      inFlight.current = false;
      setSending(false);
      refresh();
    }
  }

  return (
    <div className="player-market">
      <section className="player-panel" aria-labelledby="portfolio-heading">
        <h2 id="portfolio-heading">Min portfölj</h2>
        <dl className="player-balances">
          <div>
            <dt>Portföljvärde</dt>
            <dd>{formatVirtualMoney(portfolio.netValue)}</dd>
          </div>
          <div>
            <dt>Kassa</dt>
            <dd>{formatVirtualMoney(portfolio.cash)}</dd>
          </div>
        </dl>
        <h3>Innehav</h3>
        {portfolio.holdings.length ? (
          <ul className="player-lines">
            {portfolio.holdings.map((holding) => (
              <li key={holding.companyId}>
                <span>
                  {holding.companyName} · {holding.quantity}{" "}
                  {holding.quantity === 1 ? "aktie" : "aktier"}
                </span>
                <span>{formatVirtualMoney(holding.value)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p>Du äger inga aktier ännu.</p>
        )}
      </section>

      {announcedDividends.length > 0 && (
        <section
          className="player-panel"
          aria-labelledby="announced-dividend-heading"
        >
          <h2 id="announced-dividend-heading">Annoncerade utdelningar</h2>
          <p>
            Pågående virtuella utdelningar. Utdelningen per aktie är fastställd
            och avstämningen påverkas inte av sena affärer.
          </p>
          <ul className="player-lines">
            {announcedDividends.map((dividend) => (
              <li key={dividend.id}>
                <span>{dividend.companyName}</span>
                <span>
                  {formatVirtualMoney(dividend.amountPerShare)} per aktie
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {dividendCredits.length > 0 && (
        <section className="player-panel" aria-labelledby="dividend-heading">
          <h2 id="dividend-heading">Utdelningar</h2>
          <p>
            Virtuella utdelningar som betalats in i din kassa. Beloppet bygger
            på innehavet vid den annonserade avstämningen.
          </p>
          <ul className="player-lines">
            {dividendCredits.slice(0, 5).map((credit) => (
              <li key={credit.dividendId}>
                <span>
                  {credit.companyName}: {credit.quantity}{" "}
                  {credit.quantity === 1 ? "aktie" : "aktier"} ×{" "}
                  {formatVirtualMoney(credit.amountPerShare)} per aktie
                </span>
                <span>{formatVirtualMoney(credit.amount)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="player-panel" aria-labelledby="quotes-heading">
        <h2 id="quotes-heading">Marknaden</h2>
        {party.state === "lobby" && (
          <p>Handeln öppnar när värden startar börsen.</p>
        )}
        {party.state === "halted" &&
          (activityHalt ? (
            <>
              <p>Handel pausad – aktivitet pågår</p>
              <p>Aktivitet: {activityHalt.name}</p>
            </>
          ) : (
            <p>Handeln är pausad.</p>
          ))}
        {(party.state === "closed" || party.state === "archived") && (
          <p>Handeln är stängd.</p>
        )}
        {party.state === "open" && phase !== "connected" && (
          <p>Handeln blir tillgänglig när börsen är ansluten.</p>
        )}
        {feedback && !draft && !ticket && (
          <p
            role={feedback.error ? "alert" : "status"}
            className="player-feedback"
          >
            {feedback.message}
          </p>
        )}
        {(draft || ticket) && (
          <section className="player-ticket" aria-labelledby="ticket-heading">
            <h3 id="ticket-heading" ref={ticketHeading} tabIndex={-1}>
              {ticket
                ? "Kontrollera affären"
                : draft && `${actionLabel(draft.side)} aktier`}
            </h3>
            {selectedCompany && <p>{selectedCompany.name}</p>}
            {ticket ? (
              <>
                <dl className="player-trade-summary">
                  <div>
                    <dt>Affär</dt>
                    <dd>
                      {actionLabel(ticket.side)} {ticket.quantity}{" "}
                      {ticket.quantity === 1 ? "aktie" : "aktier"}
                    </dd>
                  </div>
                  <div>
                    <dt>Kurs per aktie</dt>
                    <dd>{formatVirtualMoney(ticket.expectedQuote)}</dd>
                  </div>
                  <div>
                    <dt>Totalt</dt>
                    <dd>
                      {formatVirtualMoney(
                        BigInt(ticket.quantity) * BigInt(ticket.expectedQuote),
                      )}
                    </dd>
                  </div>
                </dl>
                {pending && !sending && !feedback && (
                  <p role="status">Affären väntar på besked.</p>
                )}
                {quoteChanged && (
                  <p role="alert">
                    Kursen har ändrats. Förhandsgranska affären igen.
                  </p>
                )}
                <div className="player-buttons">
                  <button
                    type="button"
                    disabled={
                      sending ||
                      phase !== "connected" ||
                      (!pending && (!canTrade || quoteChanged))
                    }
                    onClick={() => void confirmTrade()}
                  >
                    {sending
                      ? "Skickar…"
                      : pending
                        ? "Försök igen med samma affär"
                        : `Bekräfta ${ticket.side === "buy" ? "köp" : "försäljning"}`}
                  </button>
                  {!pending && (
                    <button
                      className="player-secondary"
                      type="button"
                      onClick={() => setPreview(null)}
                    >
                      {quoteChanged ? "Förhandsgranska igen" : "Ändra antal"}
                    </button>
                  )}
                </div>
              </>
            ) : (
              <form className="player-quantity" onSubmit={prepareTrade}>
                <label htmlFor="trade-quantity">Antal aktier</label>
                <div className="player-buttons">
                  <input
                    id="trade-quantity"
                    name="quantity"
                    inputMode="numeric"
                    value={quantity}
                    onChange={(event) => setQuantity(event.target.value)}
                  />
                  <button type="submit" disabled={!canTrade}>
                    Förhandsgranska
                  </button>
                  <button
                    className="player-secondary"
                    type="button"
                    onClick={() => {
                      setDraft(null);
                      setFeedback(undefined);
                    }}
                  >
                    Avbryt
                  </button>
                </div>
              </form>
            )}
            {feedback && (
              <p
                role={feedback.error ? "alert" : "status"}
                className="player-feedback"
              >
                {feedback.message}
              </p>
            )}
          </section>
        )}
        <ul className="player-quotes">
          {party.companies.map((company) => {
            const own = company.id === player.company.id;
            const gain =
              (company.quote - company.initialQuote) / company.initialQuote;
            return (
              <li key={company.id} className="player-quote">
                <div className="player-quote-primary">
                  <h3>{company.name}</h3>
                  <p>
                    {formatVirtualMoney(company.quote)}{" "}
                    <span
                      className="player-gain"
                      data-direction={gain >= 0 ? "up" : "down"}
                    >
                      {percentFormat.format(gain)}
                    </span>
                  </p>
                </div>
                {own ? (
                  <p>Ditt bolag</p>
                ) : (
                  <div className="player-buttons">
                    <button
                      type="button"
                      disabled={!canTrade || !!pending || sending}
                      onClick={() => beginTrade(company.id, "buy")}
                    >
                      Köp
                      <span className="player-visually-hidden">
                        {" "}
                        aktier i {company.name}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="player-secondary"
                      disabled={
                        !canTrade ||
                        !!pending ||
                        sending ||
                        !holdingsByCompany.get(company.id)
                      }
                      onClick={() => beginTrade(company.id, "sell")}
                    >
                      Sälj
                      <span className="player-visually-hidden">
                        {" "}
                        aktier i {company.name}
                      </span>
                    </button>
                  </div>
                )}
                <QuoteHistory company={company} history={history} />
              </li>
            );
          })}
        </ul>
        {party.state === "lobby" && (
          <details className="player-history">
            <summary>Börsregler</summary>
            <ul>
              <li>
                Startkassa {formatVirtualMoney(party.marketRules.initialCash)}
              </li>
              <li>
                Startkurs {formatVirtualMoney(party.marketRules.initialQuote)}
              </li>
              <li>Lägsta kurs {formatVirtualMoney(party.marketRules.floor)}</li>
              <li>
                Kursändring per händelse från{" "}
                {percentFormat.format(party.marketRules.minImpactBps / 10_000)}{" "}
                till{" "}
                {percentFormat.format(party.marketRules.maxImpactBps / 10_000)}
              </li>
              <li>Handla hela aktier i andra spelares bolag.</li>
              <li>
                Virtuella utdelningar:{" "}
                {party.marketRules.dividendsEnabled
                  ? "aktiverade"
                  : "avstängda"}
              </li>
              <li>
                Aktieägarstämmor:{" "}
                {party.marketRules.optionalEvents.general_meeting
                  ? "aktiverade"
                  : "avstängda"}
              </li>
            </ul>
          </details>
        )}
      </section>
      {news.length > 0 && (
        <section className="player-panel" aria-labelledby="player-news-heading">
          <h2 id="player-news-heading">Börsnyheter</h2>
          <ul className="player-lines">
            {news.slice(0, 5).map((article) => {
              const placements =
                article.kind === "game" && article.placements
                  ? formatGamePlacements(article.placements, party.companies)
                  : [];
              return (
                <li key={article.id}>
                  <span>
                    {article.reason}
                    {placements.length > 0
                      ? ` · Resultat: ${placements.join("; ")}`
                      : ""}
                  </span>
                  <time dateTime={article.createdAt}>
                    {timeFormat.format(new Date(article.createdAt))}
                  </time>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
