import {
  REPORTER_MAX_HEADLINE_LENGTH,
  REPORTER_MAX_REPORT_LENGTH,
  type ReporterChange,
  type ReporterTrigger,
} from "@nyarsborsen/shared";
import {
  formatSek,
  type ReporterSummary,
  type ReporterSummaryEvent,
  type ReporterSummaryEventChange,
} from "./summary.js";

export interface ReporterSelection {
  trigger: ReporterTrigger;
  event: ReporterSummaryEvent | null;
  sourceEventIds: string[];
}

export interface ReporterCandidate {
  headline: string;
  report: string;
  sourceEventIds: string[];
  companyIds: string[];
  changes: ReporterChange[];
}

function clip(text: string, limit: number): string {
  const characters = [...text];
  if (characters.length <= limit) return text;
  return `${characters
    .slice(0, Math.max(1, limit - 1))
    .join("")
    .trimEnd()}…`;
}

function signedPercent(value: number): string {
  const text = String(Math.abs(value)).replace(".", ",");
  return `${value > 0 ? "+" : value < 0 ? "-" : ""}${text} %`;
}

function sortedEventChanges(
  event: ReporterSummaryEvent,
): ReporterSummaryEventChange[] {
  return [...event.changes].sort(
    (left, right) =>
      Math.abs(right.changePercent) - Math.abs(left.changePercent) ||
      left.companyId.localeCompare(right.companyId),
  );
}

function overallMoverChanges(summary: ReporterSummary): ReporterChange[] {
  const companiesById = new Map(
    summary.companies.map((company) => [company.id, company]),
  );
  const changes: ReporterChange[] = [];
  for (const mover of summary.topMovers) {
    const company = companiesById.get(mover.companyId);
    if (!company) continue;
    changes.push({
      companyId: company.id,
      beforeQuote: company.initialQuoteMinor,
      quote: company.quoteMinor,
    });
  }
  return changes;
}

function selectionChanges(
  summary: ReporterSummary,
  event: ReporterSummaryEvent | null,
): ReporterChange[] {
  if (event) {
    const changes = sortedEventChanges(event)
      .slice(0, 4)
      .map((change) => ({
        companyId: change.companyId,
        beforeQuote: change.beforeMinor,
        quote: change.quoteMinor,
      }));
    if (changes.length > 0) return changes;
  }
  return overallMoverChanges(summary).slice(0, event ? 2 : 3);
}

function primaryChange(
  summary: ReporterSummary,
  event: ReporterSummaryEvent | null,
): ReporterSummaryEventChange | null {
  if (event) {
    const change = sortedEventChanges(event)[0];
    if (change) return change;
  }
  const mover = summary.topMovers[0];
  if (!mover) return null;
  const company = summary.companies.find(({ id }) => id === mover.companyId);
  if (!company) return null;
  return {
    companyId: company.id,
    companyName: company.name,
    beforeMinor: company.initialQuoteMinor,
    quoteMinor: company.quoteMinor,
    beforeSek: formatSek(company.initialQuoteMinor),
    afterSek: formatSek(company.quoteMinor),
    changePercent: company.changePercent,
  };
}

function eventReport(
  summary: ReporterSummary,
  event: ReporterSummaryEvent,
  primary: ReporterSummaryEventChange | null,
): { headline: string; report: string } {
  const winnerText =
    event.winnerCompanyNames.length > 0
      ? `${event.winnerCompanyNames.slice(0, 2).join(" och ")}${event.winnerCompanyNames.length > 2 ? " med flera" : ""}`
      : null;
  if (event.kind === "game") {
    if (winnerText && primary) {
      return {
        headline: `Börsrapport: ${event.winnerCompanyNames[0]} i fokus`,
        report: `Direkt från börsgolvet: ${winnerText} säkrade senaste tävlingen. ${primary.companyName} rör sig ${signedPercent(primary.changePercent)} och investerarna håller ett extra öga på bolaget inför nästa aktivitet.`,
      };
    }
    if (winnerText) {
      return {
        headline: `Börsrapport: ${event.winnerCompanyNames[0]} i fokus`,
        report: `Direkt från börsgolvet: ${winnerText} säkrade senaste tävlingen. Investerarna följer kurserna inför nästa aktivitet.`,
      };
    }
    if (primary) {
      return {
        headline: `Börsrapport: ${primary.companyName} i fokus`,
        report: `Direkt från börsgolvet: ${primary.companyName} rör sig ${signedPercent(primary.changePercent)} efter senaste tävlingen. Investerarna håller ett extra öga på marknaden.`,
      };
    }
    return {
      headline: "Börsrapport: tävlingen är avgjord",
      report:
        "Direkt från börsgolvet: senaste tävlingen är avgjord. Marknaden laddar om inför nästa aktivitet.",
    };
  }
  if (event.kind === "mission") {
    if (primary) {
      return {
        headline: `Börsrapport: ${primary.companyName} i rörelse`,
        report: `Ett hemligt uppdrag satte fart på kursen. ${primary.companyName} rör sig ${signedPercent(primary.changePercent)} – detaljerna förblir hemliga, men investerarna håller sig framme.`,
      };
    }
    return {
      headline: "Börsrapport: hemligt uppdrag i fokus",
      report:
        "Ett hemligt uppdrag påverkade marknaden. Investerarna följer utvecklingen i lugn och ro.",
    };
  }
  if (event.kind === "correction") {
    if (primary) {
      return {
        headline: `Börsrapport: ${primary.companyName} justeras`,
        report: `Börsen har justerat ${primary.companyName} ${signedPercent(primary.changePercent)}. Investerarna tar nya positioner i lugn och ro.`,
      };
    }
    return {
      headline: "Börsrapport: kursrättelse",
      report:
        "Börsen har gjort en rättelse. Investerarna följer de uppdaterade kurserna.",
    };
  }
  if (event.kind === "dividend") {
    if (primary) {
      return {
        headline: "Börsrapport: utdelning på gång",
        report: `En utdelning har fastställts och marknaden följer den. ${primary.companyName} rör sig ${signedPercent(primary.changePercent)}.`,
      };
    }
    return {
      headline: "Börsrapport: utdelning på gång",
      report:
        "En utdelning har fastställts. Investerarna räknar sina virtuella andelar med gott humör.",
    };
  }
  if (primary) {
    return {
      headline: `Börsrapport: ${primary.companyName} i fokus`,
      report: `Börsen har fått nya besked. ${primary.companyName} rör sig ${signedPercent(primary.changePercent)} och investerarna följer utvecklingen.`,
    };
  }
  return {
    headline: "Börsrapport: nya besked",
    report:
      "Börsen har fått nya besked. Investerarna följer utvecklingen i lugn och ro.",
  };
}

function quietReport(
  summary: ReporterSummary,
  trigger: ReporterTrigger,
): { headline: string; report: string } {
  const manual = trigger === "manual";
  const primary = primaryChange(summary, null);
  const second = summary.topMovers[1] ?? null;
  const trading =
    summary.aggregateTrading.totalBought !== "0" ||
    summary.aggregateTrading.totalSold !== "0"
      ? ` Hittills har ${summary.aggregateTrading.totalBought} aktier köpts och ${summary.aggregateTrading.totalSold} sålts.`
      : "";
  if (primary) {
    if (manual) {
      return {
        headline: "Extrautgåva från börsgolvet",
        report: `Extrautgåva från börsgolvet: ${primary.companyName} ligger ${signedPercent(primary.changePercent)} sedan start. Investerarna följer marknaden inför nästa aktivitet.${trading}`,
      };
    }
    if (second) {
      return {
        headline: "Börsen tar en andningspaus",
        report: `Börsen tar en andningspaus. ${primary.companyName} ligger ${signedPercent(primary.changePercent)} sedan start och ${second.companyName} ligger tätt bakom. Ingenting är avgjort inför nästa aktivitet.${trading}`,
      };
    }
    return {
      headline: "Börsen tar en andningspaus",
      report: `Börsen tar en andningspaus. ${primary.companyName} ligger ${signedPercent(primary.changePercent)} sedan start. Investerarna laddar för nästa aktivitet.${trading}`,
    };
  }
  const company = summary.companies[0];
  if (!company) {
    return {
      headline: manual
        ? "Extrautgåva från börsgolvet"
        : "Börsen tar en andningspaus",
      report: manual
        ? "Extrautgåva från börsgolvet: börsen är redo och investerarna samlar sig inför nästa aktivitet."
        : "Börsen är redo. Investerarna samlar sig inför nästa aktivitet.",
    };
  }
  return {
    headline: manual
      ? "Extrautgåva från börsgolvet"
      : "Börsen tar en andningspaus",
    report: manual
      ? `Extrautgåva från börsgolvet: börsen står stilla just nu. Bolagen handlas kring ${company.quoteSek} virtuella SEK och investerarna väntar på nästa drag.${trading}`
      : `Börsen står stilla. Bolagen handlas kring ${company.quoteSek} virtuella SEK och investerarna väntar på nästa drag.${trading}`,
  };
}

export function buildTemplateReport(
  summary: ReporterSummary,
  selection: ReporterSelection,
): ReporterCandidate {
  const primary = primaryChange(summary, selection.event);
  const text = selection.event
    ? eventReport(summary, selection.event, primary)
    : quietReport(summary, selection.trigger);
  const changes = selectionChanges(summary, selection.event);
  const companyIds = [
    ...new Set([
      ...changes.map(({ companyId }) => companyId),
      ...(selection.event?.winnerCompanyIds ?? []),
    ]),
  ];
  return {
    headline: clip(text.headline, REPORTER_MAX_HEADLINE_LENGTH),
    report: clip(text.report, REPORTER_MAX_REPORT_LENGTH),
    sourceEventIds: [...selection.sourceEventIds],
    companyIds,
    changes,
  };
}
