export function partyParamFrom(search: string): string {
  return new URLSearchParams(search).get("party")?.trim() ?? "";
}
