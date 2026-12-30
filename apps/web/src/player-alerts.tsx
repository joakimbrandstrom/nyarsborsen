import {
  companyCeoName,
  type MarketNews,
  type PlayerSnapshot,
} from "@nyarsborsen/shared/live";
import { useState } from "react";
import { formatGamePlacements } from "./activity-results.js";
import "./player-alerts.css";

export function PlayerAlerts({
  snapshot,
  marketLabel,
}: Readonly<{
  snapshot: PlayerSnapshot;
  marketLabel: string;
}>) {
  const [expanded, setExpanded] = useState(false);
  const activeGames = snapshot.announcedGames.slice(-3).reverse();
  const news = snapshot.news.slice(0, 3);
  const latestGame = activeGames[0];
  const latestNews = news[0];
  const activityHalt =
    snapshot.party.marketStatus?.activityHalt === true
      ? snapshot.party.marketStatus.activeActivity
      : null;
  const showLatestGame =
    latestGame && (!latestNews || latestGame.createdAt >= latestNews.createdAt);
  const stateLabel = activityHalt
    ? "Handel pausad – aktivitet pågår"
    : marketLabel;

  function newsText(item: MarketNews): string {
    const winners =
      item.kind === "game"
        ? (item.winnerCompanyIds ?? []).flatMap((id) => {
            const company = snapshot.party.companies.find(
              (entry) => entry.id === id,
            );
            return company ? [companyCeoName(company)] : [];
          })
        : [];
    const base =
      winners.length > 0
        ? `${item.reason} · Vinnare: ${winners.join(", ")}`
        : item.reason;
    const placements =
      item.kind === "game" && item.placements
        ? formatGamePlacements(item.placements, snapshot.party.companies)
        : [];
    return placements.length > 0
      ? `${base} · Resultat: ${placements.join("; ")}`
      : base;
  }

  return (
    <section className="player-alerts" aria-label="Börshändelser">
      <h2>Börshändelser</h2>
      <output>
        <p className="player-alerts-state">{stateLabel}</p>
        {activityHalt && <p>Aktivitet pågår: {activityHalt.name}</p>}
        {!activityHalt && showLatestGame && <p>Aktivitet: {latestGame.name}</p>}
        {!activityHalt && !showLatestGame && latestNews && (
          <p>{newsText(latestNews)}</p>
        )}
      </output>
      {(activeGames.length > 0 || news.length > 0) && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Dölj fler händelser" : "Visa fler händelser"}
        </button>
      )}
      {expanded && (
        <div className="player-alerts-history">
          {activeGames.map((game) => (
            <p key={game.id}>Aktivitet: {game.name}</p>
          ))}
          {news.map((item) => (
            <p key={item.id}>{newsText(item)}</p>
          ))}
        </div>
      )}
    </section>
  );
}
