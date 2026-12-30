import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { PartyRepository, SessionRecord } from "../db/repository.js";
import { LobbyError } from "./errors.js";

export type SessionRole = "host" | "player";

function hash(value: string) {
  return createHash("sha256").update(value).digest();
}

export function requireHostSecret(
  expected: string | undefined,
  provided: unknown,
): void {
  if (!expected) {
    throw new LobbyError(
      503,
      "host_disabled",
      "Värdåtkomst måste konfigureras på servern.",
    );
  }
  if (
    typeof provided !== "string" ||
    provided.length > 1024 ||
    !timingSafeEqual(hash(expected), hash(provided))
  ) {
    throw new LobbyError(401, "invalid_host_secret", "Fel värdlösenord.");
  }
}

export function issueSession(
  db: DatabaseSync,
  partyId: string,
  role: SessionRole,
  participantId: string | null,
  createdAt: string,
): string {
  const token = randomBytes(32).toString("base64url");
  db.prepare(
    "INSERT INTO sessions (token_hash, party_id, role, participant_id, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(hash(token).toString("hex"), partyId, role, participantId, createdAt);
  return token;
}

export function requireAnyHostSession(
  db: DatabaseSync,
  authorization: string | undefined,
): void {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization ?? "")?.[1];
  const session =
    token &&
    (db
      .prepare("SELECT role FROM sessions WHERE token_hash = ?")
      .get(hash(token).toString("hex")) as { role: string } | undefined);
  if (!session) {
    throw new LobbyError(
      401,
      "invalid_session",
      "Sessionen saknas eller är ogiltig.",
    );
  }
  if (session.role !== "host") {
    throw new LobbyError(
      403,
      "wrong_role",
      "Sessionen har inte åtkomst till den här vyn.",
    );
  }
}

export function requireRoleSession<Role extends SessionRole>(
  repository: PartyRepository,
  authorization: string | undefined,
  role: Role,
): SessionRecord & { role: Role } {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization ?? "")?.[1];
  const session = token && repository.getSession(hash(token).toString("hex"));
  if (!session) {
    throw new LobbyError(
      401,
      "invalid_session",
      "Sessionen saknas eller är ogiltig.",
    );
  }
  if (session.role !== role) {
    throw new LobbyError(
      403,
      "wrong_role",
      "Sessionen har inte åtkomst till den här vyn.",
    );
  }
  return session as SessionRecord & { role: Role };
}
