import type { PublicSnapshot } from "@nyarsborsen/shared/live";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import "./closing-crawl.css";

function reportRemainingMs(expiresAt: string): number {
  const deadline = Date.parse(expiresAt);
  return Number.isFinite(deadline) ? Math.max(0, deadline - Date.now()) : 0;
}

function ClosingCrawl({
  message,
  children,
}: Readonly<{
  message: NonNullable<PublicSnapshot["reporter"]["closingReport"]>;
  children: ReactNode;
}>) {
  const reportId = message.id;
  const [durationMs] = useState(() =>
    Math.max(1_000, reportRemainingMs(message.expiresAt)),
  );
  const [finished, setFinished] = useState(
    () => reportRemainingMs(message.expiresAt) <= 0,
  );

  useEffect(() => {
    const remaining = reportRemainingMs(message.expiresAt);
    setFinished(remaining <= 0);
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => setFinished(true), remaining);
    return () => window.clearTimeout(timer);
  }, [reportId, message.expiresAt]);

  if (finished) return <>{children}</>;

  const style = {
    "--closing-crawl-duration": `${durationMs}ms`,
  } as CSSProperties;

  return (
    <section
      className="closing-crawl"
      role="region"
      aria-label="Slutrapport från Nyårsbörsen"
      aria-live="polite"
      data-source={message.source}
    >
      <div className="closing-crawl-stars" aria-hidden="true" />
      <div className="closing-crawl-viewport">
        <article className="closing-crawl-plane" style={style}>
          <p className="closing-crawl-kicker">Slutrapport · Nyårsbörsen</p>
          <h2>{message.headline}</h2>
          <p className="closing-crawl-report">{message.report}</p>
        </article>
      </div>
    </section>
  );
}

function ClosingCrawlPending() {
  return (
    <section
      className="closing-crawl closing-crawl--pending"
      role="status"
      aria-live="polite"
    >
      <div className="closing-crawl-stars" aria-hidden="true" />
      <div className="closing-crawl-pending-copy">
        <p className="closing-crawl-kicker">Slutrapport · Nyårsbörsen</p>
        <h2>Börsen har stängt</h2>
        <p>Slutrapporten förbereds…</p>
      </div>
    </section>
  );
}

export function ClosingReportStage({
  reporter,
  children,
}: Readonly<{
  reporter: PublicSnapshot["reporter"];
  children: ReactNode;
}>) {
  if (reporter.closingPending && !reporter.closingReport) {
    return <ClosingCrawlPending />;
  }
  if (reporter.closingReport) {
    return (
      <ClosingCrawl
        key={reporter.closingReport.id}
        message={reporter.closingReport}
      >
        {children}
      </ClosingCrawl>
    );
  }
  return <>{children}</>;
}
