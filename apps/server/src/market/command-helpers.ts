import { LobbyError } from "../lobby/errors.js";
import { requireName } from "../lobby/validation.js";

export function optionalRevision(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new LobbyError(
      400,
      "invalid_revision",
      "Börsläget är ogiltigt. Försök igen.",
    );
  }
  return value;
}

export function optionalReason(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" && value.trim() === "") return undefined;
  return requireName(value, 240, "Anledningen");
}

export function clip(value: string, limit: number): string {
  const normalized = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  return [...normalized].slice(0, limit).join("");
}

export function requireReferenceId(
  value: unknown,
  errorCode: string,
  message: string,
): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 128 ||
    /[\p{Cc}\p{Bidi_Control}]/u.test(value)
  ) {
    throw new LobbyError(400, errorCode, message);
  }
  return value;
}

export function requireRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new LobbyError(
      400,
      "invalid_revision",
      "Bekräftelsen saknar en giltig börsrevision.",
    );
  }
  return value;
}
