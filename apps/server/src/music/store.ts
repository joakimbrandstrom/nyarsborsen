import type { DatabaseSync } from "node:sqlite";
import type {
  HostPartyMusic,
  PublicPartyMusic,
} from "@nyarsborsen/shared/lobby";
import { transaction } from "../db/database.js";
import { LobbyError } from "../lobby/errors.js";

export const MUSIC_INVITATION_HOSTS = ["open.spotify.com"] as const;
const MAX_MUSIC_INVITATION_URL_LENGTH = 2048;

function invalidMusicUrl(): LobbyError {
  return new LobbyError(
    400,
    "invalid_music_url",
    "Ange en giltig HTTPS-länk från Spotify (open.spotify.com).",
  );
}

export function validateSpotifyJamUrl(value: unknown): string {
  if (typeof value !== "string") throw invalidMusicUrl();
  const raw = value.trim();
  if (
    raw.length === 0 ||
    raw.length > MAX_MUSIC_INVITATION_URL_LENGTH ||
    /[\p{Cc}\p{Bidi_Control}\s]/u.test(raw) ||
    !/^https:\/\//i.test(raw)
  ) {
    throw invalidMusicUrl();
  }

  const authority = raw.slice("https://".length).split(/[/?#]/, 1)[0] ?? "";
  if (
    authority.length === 0 ||
    authority.includes("@") ||
    authority.includes(":") ||
    !(MUSIC_INVITATION_HOSTS as readonly string[]).includes(
      authority.toLowerCase(),
    )
  ) {
    throw invalidMusicUrl();
  }

  const url = URL.parse(raw);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !(MUSIC_INVITATION_HOSTS as readonly string[]).includes(
      url.hostname.toLowerCase(),
    ) ||
    url.pathname === "" ||
    url.pathname === "/"
  ) {
    throw invalidMusicUrl();
  }
  return raw;
}

function rowsFor(db: DatabaseSync) {
  const select = db.prepare(
    `SELECT invitation_url AS invitationUrl, panel_enabled AS panelEnabled
     FROM party_music WHERE party_id = ?`,
  );
  const upsert = db.prepare(`
    INSERT INTO party_music (party_id, invitation_url, panel_enabled, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(party_id) DO UPDATE SET
      invitation_url = excluded.invitation_url,
      panel_enabled = excluded.panel_enabled,
      updated_at = excluded.updated_at
  `);
  const remove = db.prepare("DELETE FROM party_music WHERE party_id = ?");
  const bumpRevision = db.prepare(
    "UPDATE parties SET revision = revision + 1 WHERE id = ?",
  );
  return { select, upsert, remove, bumpRevision };
}

export function readHostPartyMusic(
  db: DatabaseSync,
  partyId: string,
): HostPartyMusic {
  const row = rowsFor(db).select.get(partyId) as
    { invitationUrl: string | null; panelEnabled: 0 | 1 } | undefined;
  return {
    enabled: row?.panelEnabled === 1,
    invitationUrl: row?.invitationUrl ?? null,
  };
}

export function readVisiblePartyMusic(
  db: DatabaseSync,
  partyId: string,
): PublicPartyMusic | null {
  const music = readHostPartyMusic(db, partyId);
  return music.enabled && music.invitationUrl
    ? { invitationUrl: music.invitationUrl }
    : null;
}

export function updatePartyMusic(
  db: DatabaseSync,
  partyId: string,
  input: unknown,
): HostPartyMusic {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new LobbyError(
      400,
      "invalid_music",
      "Kontrollera Spotify Jam-inställningarna.",
    );
  }
  const values = input as Record<string, unknown>;
  if (values.enabled === undefined && values.invitationUrl === undefined) {
    throw new LobbyError(
      400,
      "invalid_music",
      "Kontrollera Spotify Jam-inställningarna.",
    );
  }
  if (values.enabled !== undefined && typeof values.enabled !== "boolean") {
    throw new LobbyError(
      400,
      "invalid_music",
      "Kontrollera Spotify Jam-inställningarna.",
    );
  }
  const requestedUrl =
    values.invitationUrl === undefined
      ? undefined
      : values.invitationUrl === null
        ? null
        : validateSpotifyJamUrl(values.invitationUrl);

  return transaction(db, () => {
    const current = readHostPartyMusic(db, partyId);
    let invitationUrl = current.invitationUrl;
    let enabled = current.enabled;
    if (requestedUrl !== undefined) {
      invitationUrl = requestedUrl;
      if (requestedUrl === null) enabled = false;
    }
    if (typeof values.enabled === "boolean") {
      enabled = values.enabled;
    } else if (requestedUrl !== undefined && requestedUrl !== null) {
      enabled = true;
    }
    if (enabled && !invitationUrl) {
      throw new LobbyError(
        400,
        "music_not_configured",
        "Lägg till en Spotify Jam-länk innan panelen visas.",
      );
    }
    if (invitationUrl === current.invitationUrl && enabled === current.enabled)
      return current;

    const rows = rowsFor(db);
    if (invitationUrl === null && !enabled) {
      rows.remove.run(partyId);
    } else {
      rows.upsert.run(
        partyId,
        invitationUrl,
        Number(enabled),
        new Date().toISOString(),
      );
    }
    rows.bumpRevision.run(partyId);
    return { enabled, invitationUrl };
  });
}
