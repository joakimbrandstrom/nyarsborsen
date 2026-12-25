import { LobbyError } from "../lobby/errors.js";
import { MarketError } from "./rules.js";

export function withMarketErrors<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof RangeError) {
      throw new LobbyError(
        400,
        "invalid_impact",
        "Kursändringen ligger utanför börsens regler.",
      );
    }

    if (error instanceof MarketError) {
      const messages = {
        party_missing: "Sällskapet finns inte.",
        company_missing: "Bolaget finns inte.",
        market_inactive: "Börsen måste vara igång.",
        invalid_event: "Kurshändelsen är ogiltig.",
        revision_conflict: "Börsläget har ändrats. Förhandsgranska igen.",
        request_conflict: "Bekräftelsekoden har redan använts.",
        rules_locked: "Börsreglerna är låsta.",
      } satisfies Record<MarketError["code"], string>;
      const status = error.code.endsWith("_missing")
        ? 404
        : error.code === "invalid_event"
          ? 400
          : 409;
      throw new LobbyError(status, error.code, messages[error.code]);
    }

    throw error;
  }
}
