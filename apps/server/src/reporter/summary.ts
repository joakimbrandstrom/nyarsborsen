import type { PublicSnapshot } from "@nyarsborsen/shared/live";

export interface ReporterSummaryCompany {
  id: string;
  name: string;
  quoteMinor: number;
  initialQuoteMinor: number;
  quoteSek: string;
  initialQuoteSek: string;
  changePercent: number;
  bought: string;
  sold: string;
}

export interface ReporterSummaryEventChange {
  companyId: string;
  companyName: string;
  beforeMinor: number;
  quoteMinor: number;
  beforeSek: string;
  afterSek: string;
  changePercent: number;
}

export interface ReporterSummaryEvent {
  id: string;
  kind: string;
  createdAt: string;
  publicReason: string;
  winnerCompanyIds: string[];
  winnerCompanyNames: string[];
  changes: ReporterSummaryEventChange[];
}

export interface ReporterSummaryLeader {
  companyId: string;
  companyName: string;
  changePercent: number;
}

export interface ReporterSummaryMarketIndex {
  name: string;
  value: number;
  changePercent: number;
  memberCount: number;
}

export interface ReporterSummaryFinalEntry {
  rank: number;
  investorName: string;
  companyName: string;
  netValueSek: string;
}

export interface ReporterSummaryFinal {
  companyCount: number;
  leaderboard: ReporterSummaryFinalEntry[];
  awards: {
    investorNames: string[];
    growthCompanyNames: string[];
    missionCompanyNames: string[];
    mostApprovedMissions: number;
  };
}

export interface ReporterSummary {
  partyId: string;
  revision: number;
  lifecycle: {
    state: PublicSnapshot["party"]["state"];
    tradingOpen: boolean;
    activeActivityName: string | null;
  };
  companies: ReporterSummaryCompany[];
  recentEvents: ReporterSummaryEvent[];
  marketLeader: ReporterSummaryLeader | null;
  topMovers: ReporterSummaryLeader[];
  aggregateTrading: {
    totalBought: string;
    totalSold: string;
    companiesWithTrades: number;
  };
  announcedActivities: { id: string; name: string }[];
  marketIndex: ReporterSummaryMarketIndex | null;
  final: ReporterSummaryFinal | null;
  sourceIds: string[];
}

export interface ReporterPromptSummary {
  lifecycle: ReporterSummary["lifecycle"];
  companies: {
    id: string;
    name: string;
    quoteSek: string;
    initialQuoteSek: string;
    changeSinceStartPercent: number;
    boughtTotal: string;
    soldTotal: string;
  }[];
  recentEvents: {
    id: string;
    kind: string;
    createdAt: string;
    publicReason: string;
    winnerCompanyNames: string[];
    changes: {
      companyId: string;
      companyName: string;
      beforeSek: string;
      afterSek: string;
      changePercent: number;
    }[];
  }[];
  marketLeader: ReporterSummaryLeader | null;
  topMovers: ReporterSummaryLeader[];
  aggregateTrading: ReporterSummary["aggregateTrading"];
  announcedActivities: { id: string; name: string }[];
  marketIndex: ReporterSummaryMarketIndex | null;
  final: ReporterSummaryFinal | null;
  sourceIds: string[];
}

const recentEventLimit = 8;
const eventChangeLimit = 6;
const topMoverLimit = 3;

export function formatSek(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const absolute = Math.abs(Math.trunc(minor));
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, "0");
  return `${sign}${whole},${fraction}`;
}

export function percentChange(before: number, after: number): number {
  if (!Number.isFinite(before) || before <= 0) return 0;
  return Math.round(((after - before) / before) * 100 * 100) / 100;
}

function formatMinorString(value: string): string {
  try {
    const amount = BigInt(value);
    const negative = amount < 0n;
    const absolute = negative ? -amount : amount;
    const whole = absolute / 100n;
    const fraction = String(absolute % 100n).padStart(2, "0");
    return `${negative ? "-" : ""}${whole},${fraction}`;
  } catch {
    return value;
  }
}

function sumTradeTotal(values: readonly string[]): string {
  let total = 0n;
  for (const value of values) {
    try {
      total += BigInt(value);
    } catch {
      // Ignore malformed aggregates; committed values are digits.
    }
  }
  return total.toString();
}

export function buildReporterSummary(
  snapshot: PublicSnapshot,
): ReporterSummary {
  const companiesById = new Map(
    snapshot.party.companies.map((company) => [company.id, company]),
  );
  const tradeTotals = new Map(
    snapshot.tradeTotals.map((total) => [total.companyId, total]),
  );

  const companies: ReporterSummaryCompany[] = snapshot.party.companies.map(
    (company) => {
      const total = tradeTotals.get(company.id);
      return {
        id: company.id,
        name: company.name,
        quoteMinor: company.quote,
        initialQuoteMinor: company.initialQuote,
        quoteSek: formatSek(company.quote),
        initialQuoteSek: formatSek(company.initialQuote),
        changePercent: percentChange(company.initialQuote, company.quote),
        bought: total?.bought ?? "0",
        sold: total?.sold ?? "0",
      };
    },
  );

  const movers = companies
    .filter(({ changePercent }) => changePercent !== 0)
    .sort(
      (left, right) =>
        Math.abs(right.changePercent) - Math.abs(left.changePercent) ||
        right.changePercent - left.changePercent ||
        left.name.localeCompare(right.name, "sv-SE") ||
        left.id.localeCompare(right.id),
    );
  const topMovers = movers.slice(0, topMoverLimit).map((company) => ({
    companyId: company.id,
    companyName: company.name,
    changePercent: company.changePercent,
  }));
  const leader = companies
    .filter(({ changePercent }) => changePercent > 0)
    .sort(
      (left, right) =>
        right.changePercent - left.changePercent ||
        left.name.localeCompare(right.name, "sv-SE") ||
        left.id.localeCompare(right.id),
    )[0];
  const marketLeader = leader
    ? {
        companyId: leader.id,
        companyName: leader.name,
        changePercent: leader.changePercent,
      }
    : null;

  const recentEvents: ReporterSummaryEvent[] = snapshot.news
    .slice(0, recentEventLimit)
    .map((event) => {
      const eventChanges = event.changes
        .slice(0, eventChangeLimit)
        .flatMap((change) => {
          const company = companiesById.get(change.companyId);
          if (!company) return [];
          return [
            {
              companyId: change.companyId,
              companyName: company.name,
              beforeMinor: change.beforeQuote,
              quoteMinor: change.quote,
              beforeSek: formatSek(change.beforeQuote),
              afterSek: formatSek(change.quote),
              changePercent: percentChange(change.beforeQuote, change.quote),
            },
          ];
        });
      const winnerCompanyIds = event.winnerCompanyIds ?? [];
      return {
        id: event.id,
        kind: event.kind,
        createdAt: event.createdAt,
        publicReason: event.reason,
        winnerCompanyIds,
        winnerCompanyNames: winnerCompanyIds.flatMap((companyId) => {
          const company = companiesById.get(companyId);
          return company ? [company.name] : [];
        }),
        changes: eventChanges,
      };
    });

  const totalBought = sumTradeTotal(companies.map(({ bought }) => bought));
  const totalSold = sumTradeTotal(companies.map(({ sold }) => sold));
  const companiesWithTrades = companies.filter((company) => {
    try {
      return BigInt(company.bought) + BigInt(company.sold) > 0n;
    } catch {
      return false;
    }
  }).length;
  const announcedActivities = snapshot.announcedGames.map(({ id, name }) => ({
    id,
    name,
  }));
  const publicIndex = snapshot.marketIndex ?? null;
  const marketIndex: ReporterSummaryMarketIndex | null = publicIndex
    ? {
        name: publicIndex.name,
        value: publicIndex.value,
        changePercent: publicIndex.changePercent,
        memberCount: publicIndex.memberCompanyIds.length,
      }
    : null;

  const finalResults = snapshot.finalResults;
  const final: ReporterSummaryFinal | null = finalResults
    ? (() => {
        const companyNames = new Map(
          finalResults.companies.map(({ id, name }) => [id, name]),
        );
        const investorNames =
          finalResults.awards.investorNames.length > 0
            ? finalResults.awards.investorNames
            : finalResults.standings
                .filter(({ companyId }) =>
                  finalResults.awards.investor.includes(companyId),
                )
                .map(
                  ({ investorName, companyName }) =>
                    investorName || companyName,
                );
        const awardCompanyNames = (ids: readonly string[]) =>
          ids.flatMap((id) => {
            const name = companyNames.get(id);
            return name ? [name] : [];
          });
        return {
          companyCount: finalResults.companies.length,
          leaderboard: finalResults.standings
            .slice(0, 5)
            .map((standing, index) => ({
              rank: index + 1,
              investorName: standing.investorName || standing.companyName,
              companyName: standing.companyName,
              netValueSek: formatMinorString(standing.netValue),
            })),
          awards: {
            investorNames,
            growthCompanyNames: awardCompanyNames(finalResults.awards.growth),
            missionCompanyNames: awardCompanyNames(
              finalResults.awards.missions,
            ),
            mostApprovedMissions: finalResults.mostApprovedMissions,
          },
        };
      })()
    : null;

  const sourceIds = [
    "market:status",
    "market:quotes",
    ...(marketIndex ? ["market:index"] : []),
    ...(marketLeader ? ["market:leader"] : []),
    "trades:aggregate",
    ...(final ? ["market:final"] : []),
    ...companies.map(({ id }) => `quote:${id}`),
    ...recentEvents.map(({ id }) => id),
    ...announcedActivities.map(({ id }) => `activity:${id}`),
  ];

  return {
    partyId: snapshot.party.id,
    revision: snapshot.party.revision,
    lifecycle: {
      state: snapshot.party.state,
      tradingOpen: snapshot.marketStatus.tradingOpen,
      activeActivityName:
        snapshot.marketStatus.activeActivity?.name ??
        snapshot.activeActivity?.name ??
        null,
    },
    companies,
    recentEvents,
    marketLeader,
    topMovers,
    aggregateTrading: { totalBought, totalSold, companiesWithTrades },
    announcedActivities,
    marketIndex,
    final,
    sourceIds,
  };
}

export function toPromptSummary(
  summary: ReporterSummary,
): ReporterPromptSummary {
  return {
    lifecycle: summary.lifecycle,
    companies: summary.companies.map(
      ({
        id,
        name,
        quoteSek,
        initialQuoteSek,
        changePercent,
        bought,
        sold,
      }) => ({
        id,
        name,
        quoteSek,
        initialQuoteSek,
        changeSinceStartPercent: changePercent,
        boughtTotal: bought,
        soldTotal: sold,
      }),
    ),
    recentEvents: summary.recentEvents.map(
      ({ id, kind, createdAt, publicReason, winnerCompanyNames, changes }) => ({
        id,
        kind,
        createdAt,
        publicReason,
        winnerCompanyNames,
        changes: changes.map(
          ({ companyId, companyName, beforeSek, afterSek, changePercent }) => ({
            companyId,
            companyName,
            beforeSek,
            afterSek,
            changePercent,
          }),
        ),
      }),
    ),
    marketLeader: summary.marketLeader,
    topMovers: summary.topMovers,
    aggregateTrading: summary.aggregateTrading,
    announcedActivities: summary.announcedActivities,
    marketIndex: summary.marketIndex,
    final: summary.final,
    sourceIds: summary.sourceIds,
  };
}
