import type { ReporterMessage } from "@nyarsborsen/shared";
import type { PublicCompany } from "@nyarsborsen/shared/lobby";
import { useEffect, useState } from "react";
import { priceMove } from "./tv-data.js";
import "./reporter-overlay.css";

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function moveDirection(ratio: number): "up" | "down" | "flat" {
  if (ratio > 0) return "up";
  if (ratio < 0) return "down";
  return "flat";
}

export function ReporterOverlay({
  message,
  companies,
}: Readonly<{
  message: ReporterMessage | null;
  companies: readonly PublicCompany[];
}>) {
  const [hidden, setHidden] = useState(false);
  const [exiting, setExiting] = useState(false);
  const messageId = message?.id;
  const expiresAtText = message?.expiresAt;

  useEffect(() => {
    if (!messageId || !expiresAtText) return;
    const expiresAt = Date.parse(expiresAtText);
    if (!Number.isFinite(expiresAt)) return;
    const remaining = Math.max(0, expiresAt - Date.now());
    const timer = window.setTimeout(() => {
      if (prefersReducedMotion()) {
        setHidden(true);
      } else {
        setExiting(true);
      }
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [messageId, expiresAtText]);

  useEffect(() => {
    if (!exiting) return;
    const timer = window.setTimeout(() => setHidden(true), 260);
    return () => window.clearTimeout(timer);
  }, [exiting]);

  if (!message || hidden) return null;
  const companiesById = new Map(
    companies.map((company) => [company.id, company]),
  );
  const changes = message.changes.flatMap((change) => {
    const company = companiesById.get(change.companyId);
    return company ? [{ company, change }] : [];
  });

  function hide() {
    if (prefersReducedMotion()) {
      setHidden(true);
      return;
    }
    setExiting(true);
  }

  return (
    <section
      className={`reporter-overlay${exiting ? " reporter-overlay--exiting" : ""}`}
      aria-label="Börsreportern"
      aria-live="polite"
      data-source={message.source}
    >
      <div className="reporter-badge">
        <span aria-hidden="true">✦</span> Börsreportern{" "}
        <span className="reporter-live">Direkt</span>
      </div>
      <button
        type="button"
        className="reporter-dismiss"
        onClick={hide}
        aria-label="Dölj börsreporterns rapport"
      >
        Dölj rapport
      </button>
      <h2>{message.headline}</h2>
      <p className="reporter-report">{message.report}</p>
      {changes.length > 0 && (
        <ul className="reporter-changes" aria-label="Marknadsrörelser">
          {changes.map(({ company, change }) => {
            const move = priceMove(change.beforeQuote, change.quote);
            return (
              <li key={change.companyId}>
                <span className="reporter-company">{company.name}</span>
                <span
                  className="reporter-move"
                  data-direction={moveDirection(move.ratio)}
                >
                  {move.label}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
