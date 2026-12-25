import { LobbyError } from "./errors.js";

export function requireFields(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new LobbyError(
      400,
      "invalid_body",
      "Formuläret innehåller ogiltiga värden.",
    );
  }
  return body as Record<string, unknown>;
}

export function requireName(
  value: unknown,
  limit: number,
  label: string,
): string {
  if (typeof value !== "string" || /[\p{Cc}\p{Bidi_Control}]/u.test(value)) {
    throw new LobbyError(
      400,
      "invalid_name",
      `${label} innehåller ogiltiga tecken.`,
    );
  }

  const name = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (name.length === 0 || [...name].length > limit) {
    throw new LobbyError(
      400,
      "invalid_name",
      `${label} måste innehålla 1–${limit} tecken.`,
    );
  }
  return name;
}

export function nameKey(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("sv-SE");
}

export function requireJoinCode(value: unknown): string {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!/^[A-Z2-9]{6}$/.test(code)) {
    throw new LobbyError(
      400,
      "invalid_join_code",
      "Ange sällskapets kod med sex tecken.",
    );
  }
  return code;
}

export function requirePublicBaseUrl(value: unknown): string {
  if (typeof value === "string" && value.length <= 512) {
    const url = URL.parse(value);
    if (
      url &&
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash
    ) {
      return url.origin;
    }
  }
  throw new LobbyError(
    400,
    "invalid_public_url",
    "Ange en giltig HTTP- eller HTTPS-adress utan sökväg.",
  );
}
