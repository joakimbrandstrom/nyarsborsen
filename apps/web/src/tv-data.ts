import type { PublicCompany } from "@nyarsborsen/shared/lobby";
import type { MarketHistory, Standing } from "@nyarsborsen/shared/live";

const wholeNumber = new Intl.NumberFormat("sv-SE");
const signedPercent = new Intl.NumberFormat("sv-SE", {
  style: "percent",
  signDisplay: "exceptZero",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function tvMoney(minor: number | string): string {
  const amount = BigInt(minor);
  const fraction = (amount % 100n).toString().padStart(2, "0");
  return `${wholeNumber.format(amount / 100n)},${fraction}`;
}

export function companyCeoName(company: {
  name: string;
  ceoName?: string;
}): string {
  return company.ceoName?.trim() || company.name;
}

export function standingInvestorName(standing: {
  companyName: string;
  investorName?: string;
}): string {
  return standing.investorName?.trim() || standing.companyName;
}

export function investorAwardNames(results: {
  awards: { investor: string[]; investorNames?: string[] };
  standings: {
    companyId: string;
    companyName: string;
    investorName?: string;
  }[];
  companies: { id: string; name: string; ceoName?: string }[];
}): string[] {
  const standingsByCompany = new Map(
    results.standings.map((standing) => [standing.companyId, standing]),
  );
  const companiesById = new Map(
    results.companies.map((company) => [company.id, company]),
  );
  const expectedNames = results.awards.investor.map((companyId) => {
    const standing = standingsByCompany.get(companyId);
    if (standing) return standingInvestorName(standing);
    const company = companiesById.get(companyId);
    return company ? companyCeoName(company) : companyId;
  });
  const storedNames = results.awards.investorNames;
  return Array.isArray(storedNames) &&
    storedNames.length === expectedNames.length &&
    storedNames.every(
      (name, index) =>
        typeof name === "string" && name === expectedNames[index],
    )
    ? (storedNames as string[])
    : expectedNames;
}

export interface AwardWinner {
  name: string;
  detail?: string;
}

export function companyAwardWinners(
  companyIds: readonly string[],
  companies: readonly { id: string; name: string; ceoName?: string }[],
): AwardWinner[] {
  const companiesById = new Map(
    companies.map((company) => [company.id, company]),
  );
  return companyIds.flatMap((companyId) => {
    const company = companiesById.get(companyId);
    return company
      ? [{ name: company.name, detail: `Vd: ${companyCeoName(company)}` }]
      : [];
  });
}

export function priceMove(before: number, after: number) {
  const ratio = (after - before) / before;
  return { ratio, label: signedPercent.format(ratio) };
}

export function marketMovers(companies: readonly PublicCompany[]) {
  return companies
    .map((company) => ({
      company,
      move: priceMove(company.initialQuote, company.quote),
    }))
    .filter(({ move }) => move.ratio !== 0)
    .sort(
      (left, right) => Math.abs(right.move.ratio) - Math.abs(left.move.ratio),
    )
    .slice(0, 3);
}

export function rankStandings(standings: readonly Standing[]) {
  let rank = 0;
  let previous: string | undefined;
  return standings.map((standing, index) => {
    if (standing.netValue !== previous) rank = index + 1;
    previous = standing.netValue;
    return { ...standing, rank };
  });
}

export function sparkline(
  points: MarketHistory["points"],
  fallback: number,
  width: number,
  height: number,
): [number, number][] {
  const quotes = points.map(({ quote }) => quote);
  if (quotes.length < 2) quotes.unshift(fallback);
  if (quotes.length < 2) quotes.push(fallback);
  const low = Math.min(...quotes);
  const range = Math.max(...quotes) - low;
  const inset = 3;

  return quotes.map((quote, index) => [
    inset + (index * (width - 2 * inset)) / (quotes.length - 1),
    range === 0
      ? height / 2
      : height - inset - ((quote - low) * (height - 2 * inset)) / range,
  ]);
}
