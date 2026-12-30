import {
  activityCategoryLabel,
  type InsiderTip,
  type PublicOptionalEvent,
} from "@nyarsborsen/shared";
import { useEffect, useState } from "react";
import {
  formatCountdown,
  optionalEventTypeLabel,
  remainingSeconds,
} from "./optional-event-utils.js";
import "./optional-event-board.css";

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

export function PublicOptionalEvents({
  events,
  companies,
  className = "",
}: {
  events: readonly PublicOptionalEvent[];
  companies: readonly { id: string; name: string }[];
  className?: string;
}) {
  const active = events.filter((event) => event.state === "active");
  const hasPress = active.some((event) => event.type === "press_conference");
  const now = useNow(hasPress);
  if (active.length === 0) return null;
  const companyNames = new Map(
    companies.map((company) => [company.id, company.name]),
  );

  return (
    <section
      className={`optional-event-board ${className}`.trim()}
      aria-labelledby="optional-events-heading"
    >
      <h2 id="optional-events-heading">Aktuella evenemang</h2>
      <ul className="optional-event-list">
        {active.map((event) => {
          const names = event.companyIds
            .map((id) => companyNames.get(id))
            .filter((name): name is string => Boolean(name));
          const seconds =
            event.type === "press_conference"
              ? remainingSeconds(event.endsAt, now)
              : null;
          return (
            <li key={event.id} className="optional-event-card">
              <div>
                <strong>{event.title}</strong>
                <span className="optional-event-kind">
                  {optionalEventTypeLabel(event.type)}
                </span>
              </div>
              {names.length > 0 && (
                <p className="optional-event-companies">{names.join(" · ")}</p>
              )}
              <p>{event.description}</p>
              {seconds !== null && (
                <p className="optional-event-timer">
                  <span role="timer" aria-label="Tid kvar för presskonferensen">
                    {formatCountdown(seconds)}
                  </span>
                  <span>
                    {seconds > 0
                      ? " sekunder kvar"
                      : " Tiden är ute – värden avslutar."}
                  </span>
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function InsiderTipsPanel({ tips }: { tips: readonly InsiderTip[] }) {
  if (tips.length === 0) return null;
  return (
    <section
      className="lobby-panel insider-tips"
      aria-labelledby="insider-tips-heading"
    >
      <h2 id="insider-tips-heading">Din insiderinformation</h2>
      <p>
        Endast nästa aktivitetskategori visas – aldrig resultat eller privata
        kurser.
      </p>
      <ul className="optional-event-list">
        {tips.map((tip) => (
          <li key={tip.eventId} className="optional-event-card">
            <strong>{activityCategoryLabel(tip.category)}</strong>
            <span>
              {tip.state === "active"
                ? " Aktivt tips"
                : tip.state === "settled"
                  ? " Avslutat"
                  : tip.state === "cancelled"
                    ? " Avbrutet"
                    : " Överhoppat"}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
