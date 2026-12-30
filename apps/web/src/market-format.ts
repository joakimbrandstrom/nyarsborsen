import type { MarketImpact } from "@nyarsborsen/shared";

export const impactLabels: Record<MarketImpact, string> = {
  first: "Förstaplats",
  second: "Andraplats",
  third: "Tredjeplats",
  fourth: "Fjärdeplats",
  fifth: "Femteplats",
  sixth: "Sjätteplats",
  seventh: "Sjundeplats",
  eighth: "Åttondeplats",
  ninth: "Niondeplats",
  tenth: "Tiondeplats",
  last: "Sistaplats",
  personal_record: "Personligt rekord",
  duel: "Duellvinst",
  mission_approved: "Godkänt uppdrag",
  mission_exposed: "Avslöjat uppdrag",
};

export const minorUnits = new Intl.NumberFormat("sv-SE", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const wholeNumber = new Intl.NumberFormat("sv-SE");

export function formatMinor(value: number | string | bigint): string {
  const amount = BigInt(value);
  const negative = amount < 0n;
  const absolute = negative ? -amount : amount;
  return `${negative ? "−" : ""}${wholeNumber.format(absolute / 100n)},${String(absolute % 100n).padStart(2, "0")}`;
}

export const eventTime = new Intl.DateTimeFormat("sv-SE", {
  hour: "2-digit",
  minute: "2-digit",
});
