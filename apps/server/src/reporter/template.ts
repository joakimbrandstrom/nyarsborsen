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

interface ReportText {
  headline: string;
  report: string;
}

function clip(text: string, limit: number): string {
  const characters = [...text];
  if (characters.length <= limit) return text;
  return `${characters
    .slice(0, Math.max(1, limit - 1))
    .join("")
    .trimEnd()}…`;
}

function percentSign(value: number): string {
  if (value > 0) return "+";
  if (value < 0) return "-";
  return "";
}

function signedPercent(value: number): string {
  const text = String(Math.abs(value)).replace(".", ",");
  return `${percentSign(value)}${text} %`;
}

function marketIndexSentence(summary: ReporterSummary): string {
  const index = summary.marketIndex;
  if (!index) return "";
  const value = index.value.toFixed(2).replace(".", ",");
  const change = Math.abs(index.changePercent).toFixed(2).replace(".", ",");
  const sign =
    index.changePercent > 0 ? "+" : index.changePercent < 0 ? "-" : "";
  return ` ${index.name} står på ${value} (${sign}${change} %).`;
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

function winnerText(event: ReporterSummaryEvent): string | null {
  const names = event.winnerCompanyNames;
  if (names.length === 0) return null;
  const base = names.slice(0, 2).join(" och ");
  return names.length > 2 ? `${base} med flera` : base;
}

function gameEventReport(
  event: ReporterSummaryEvent,
  primary: ReporterSummaryEventChange | null,
): ReportText {
  const winners = winnerText(event);
  if (winners && primary) {
    return {
      headline: `Börsrapport: ${event.winnerCompanyNames[0]} i fokus`,
      report: `Direkt från börsgolvet: ${winners} säkrade senaste tävlingen. ${primary.companyName} rör sig ${signedPercent(primary.changePercent)} och investerarna håller ett extra öga på bolaget inför nästa aktivitet.`,
    };
  }
  if (winners) {
    return {
      headline: `Börsrapport: ${event.winnerCompanyNames[0]} i fokus`,
      report: `Direkt från börsgolvet: ${winners} säkrade senaste tävlingen. Investerarna följer kurserna inför nästa aktivitet.`,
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

function missionEventReport(
  primary: ReporterSummaryEventChange | null,
): ReportText {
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

function correctionEventReport(
  primary: ReporterSummaryEventChange | null,
): ReportText {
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

function dividendEventReport(
  primary: ReporterSummaryEventChange | null,
): ReportText {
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

function defaultEventReport(
  primary: ReporterSummaryEventChange | null,
): ReportText {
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

const eventReportBuilders: Record<
  string,
  (
    event: ReporterSummaryEvent,
    primary: ReporterSummaryEventChange | null,
  ) => ReportText
> = {
  game: gameEventReport,
  mission: (_event, primary) => missionEventReport(primary),
  correction: (_event, primary) => correctionEventReport(primary),
  dividend: (_event, primary) => dividendEventReport(primary),
};

function eventReport(
  event: ReporterSummaryEvent,
  primary: ReporterSummaryEventChange | null,
): ReportText {
  const builder = eventReportBuilders[event.kind];
  if (builder) return builder(event, primary);
  return defaultEventReport(primary);
}

function tradingSentence(summary: ReporterSummary): string {
  const { totalBought, totalSold } = summary.aggregateTrading;
  if (totalBought === "0" && totalSold === "0") return "";
  return ` Hittills har ${totalBought} aktier köpts och ${totalSold} sålts.`;
}

function quietHeadline(manual: boolean): string {
  return manual ? "Extrautgåva från börsgolvet" : "Börsen tar en andningspaus";
}

function moverQuietReport(
  summary: ReporterSummary,
  primary: ReporterSummaryEventChange,
  second: ReporterSummary["topMovers"][number] | null,
  manual: boolean,
): ReportText {
  const trading = tradingSentence(summary);
  const headline = quietHeadline(manual);
  if (manual) {
    return {
      headline,
      report: `Extrautgåva från börsgolvet: ${primary.companyName} ligger ${signedPercent(primary.changePercent)} sedan start. Investerarna följer marknaden inför nästa aktivitet.${trading}`,
    };
  }
  if (second) {
    return {
      headline,
      report: `Börsen tar en andningspaus. ${primary.companyName} ligger ${signedPercent(primary.changePercent)} sedan start och ${second.companyName} ligger tätt bakom. Ingenting är avgjort inför nästa aktivitet.${trading}`,
    };
  }
  return {
    headline,
    report: `Börsen tar en andningspaus. ${primary.companyName} ligger ${signedPercent(primary.changePercent)} sedan start. Investerarna laddar för nästa aktivitet.${trading}`,
  };
}

function flatQuietReport(
  summary: ReporterSummary,
  manual: boolean,
): ReportText {
  const headline = quietHeadline(manual);
  const company = summary.companies[0];
  const trading = tradingSentence(summary);
  if (!company) {
    return {
      headline,
      report: manual
        ? "Extrautgåva från börsgolvet: börsen är redo och investerarna samlar sig inför nästa aktivitet."
        : "Börsen är redo. Investerarna samlar sig inför nästa aktivitet.",
    };
  }
  return {
    headline,
    report: manual
      ? `Extrautgåva från börsgolvet: börsen står stilla just nu. Bolagen handlas kring ${company.quoteSek} virtuella SEK och investerarna väntar på nästa drag.${trading}`
      : `Börsen står stilla. Bolagen handlas kring ${company.quoteSek} virtuella SEK och investerarna väntar på nästa drag.${trading}`,
  };
}

function quietReport(
  summary: ReporterSummary,
  trigger: ReporterTrigger,
): ReportText {
  const manual = trigger === "manual";
  const primary = primaryChange(summary, null);
  if (!primary) return flatQuietReport(summary, manual);
  return moverQuietReport(
    summary,
    primary,
    summary.topMovers[1] ?? null,
    manual,
  );
}

function closingReport(summary: ReporterSummary): ReportText {
  const headline = "Slutrapport från Nyårsbörsen";
  const final = summary.final;
  if (!final) {
    return {
      headline,
      report:
        "Börsen har stängt. Kvällens handel är avslutad och slutresultatet visas på börstavlan.",
    };
  }
  const winner = final.awards.investorNames.slice(0, 2).join(" och ");
  const leader = final.leaderboard[0];
  const winnerName = winner || leader?.investorName || leader?.companyName;
  const sentences = ["Börsen har stängt efter en lång kväll."];
  if (winnerName) {
    sentences.push(
      `${winnerName} tar hem segern som årets investerare${
        leader ? ` med ${leader.netValueSek} virtuella SEK` : ""
      }.`,
    );
  }
  const growth = final.awards.growthCompanyNames[0];
  if (growth) sentences.push(`${growth} är kvällens kursraket.`);
  const mission = final.awards.missionCompanyNames[0];
  if (mission && final.awards.mostApprovedMissions > 0) {
    sentences.push(
      `${mission} har flest godkända uppdrag (${final.awards.mostApprovedMissions}).`,
    );
  }
  sentences.push("Tack till alla investerare – nu visas slutresultatet.");
  return {
    headline,
    report: `${sentences.join(" ")}${marketIndexSentence(summary)}`,
  };
}

export function buildTemplateReport(
  summary: ReporterSummary,
  selection: ReporterSelection,
): ReporterCandidate {
  if (selection.trigger === "closing") {
    const text = closingReport(summary);
    return {
      headline: clip(text.headline, REPORTER_MAX_HEADLINE_LENGTH),
      report: clip(text.report, REPORTER_MAX_REPORT_LENGTH),
      sourceEventIds: [...selection.sourceEventIds],
      companyIds: [],
      changes: [],
    };
  }
  const primary = primaryChange(summary, selection.event);
  const text = selection.event
    ? eventReport(selection.event, primary)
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
    report: clip(
      `${text.report}${marketIndexSentence(summary)}`,
      REPORTER_MAX_REPORT_LENGTH,
    ),
    sourceEventIds: [...selection.sourceEventIds],
    companyIds,
    changes,
  };
}
