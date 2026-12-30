import {
  activityCategoryLabel,
  isActivityCategory,
  isOptionalEventType,
  OPTIONAL_EVENT_TEMPLATES,
  PRESS_CONFERENCE_MS,
  PRESS_CONFERENCE_SECONDS,
  type ActivityCategoryId,
  type HostOptionalEvent,
  type InsiderTip,
  type OptionalEventPreview,
  type OptionalEventQuoteChange,
  type OptionalEventSettlement,
  type OptionalEventState,
  type OptionalEventType,
  type PublicOptionalEvent,
} from "@nyarsborsen/shared";
import type { MarketNews } from "@nyarsborsen/shared/live";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.js";
import { LobbyError } from "../lobby/errors.js";
import { requireFields, requireName } from "../lobby/validation.js";
import { applyQuoteEventInTransaction, previewQuoteChanges } from "./events.js";
import { readMarketRules } from "./rules.js";

type OptionalEventRow = {
  id: string;
  type: OptionalEventType;
  state: OptionalEventState;
  title: string;
  participantId: string | null;
  participantName: string | null;
  category: string | null;
  companyId: string | null;
  companyIdsJson: string;
  startedAt: string;
  endsAt: string | null;
  durationSeconds: number | null;
  createdAt: string;
  createdRevision: number;
  launchReason: string;
  launchKey: string;
  launchRequestJson: string;
  finalizedAt: string | null;
  finalizedRevision: number | null;
  finalizeAction: "settled" | "cancelled" | "skipped" | null;
  finalizeReason: string | null;
  finalizeKey: string | null;
  finalizeRequestJson: string | null;
  resultJson: string | null;
  settlementEventId: string | null;
};

type PartyRow = {
  state: string;
  revision: number;
  rulesJson: string;
};

type StoredSettlement = Omit<OptionalEventSettlement, "event">;

const eventSelect = `
  oe.id, oe.type, oe.state, oe.title,
  oe.participant_id AS participantId, p.name AS participantName,
  oe.category, oe.company_id AS companyId,
  oe.company_ids_json AS companyIdsJson,
  oe.started_at AS startedAt, oe.ends_at AS endsAt,
  oe.duration_seconds AS durationSeconds,
  oe.created_at AS createdAt, oe.created_revision AS createdRevision,
  oe.launch_reason AS launchReason, oe.launch_key AS launchKey,
  oe.launch_request_json AS launchRequestJson,
  oe.finalized_at AS finalizedAt, oe.finalized_revision AS finalizedRevision,
  oe.finalize_action AS finalizeAction, oe.finalize_reason AS finalizeReason,
  oe.finalize_key AS finalizeKey, oe.finalize_request_json AS finalizeRequestJson,
  oe.result_json AS resultJson, oe.settlement_event_id AS settlementEventId
`;

const eventFrom = `
  optional_events oe
  LEFT JOIN participants p
    ON p.party_id = oe.party_id AND p.id = oe.participant_id
`;

function parseCompanyIds(row: OptionalEventRow): string[] {
  const parsed: unknown = JSON.parse(row.companyIdsJson);
  return Array.isArray(parsed)
    ? parsed.filter((value): value is string => typeof value === "string")
    : [];
}

function publicCompanyIds(row: OptionalEventRow): string[] {
  if (row.type === "insider") return [];
  if (row.type === "press_conference") {
    return row.companyId ? [row.companyId] : [];
  }
  return parseCompanyIds(row);
}

function projectPublic(row: OptionalEventRow): PublicOptionalEvent {
  const template = OPTIONAL_EVENT_TEMPLATES[row.type];
  return {
    id: row.id,
    type: row.type,
    state: row.state,
    title: row.type === "insider" ? template.label : row.title,
    description: template.description,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    endsAt: row.type === "press_conference" ? row.endsAt : null,
    settledAt: row.state === "settled" ? row.finalizedAt : null,
    revision: row.createdRevision,
    companyIds: publicCompanyIds(row),
  };
}

function projectHost(row: OptionalEventRow): HostOptionalEvent {
  return {
    ...projectPublic(row),
    participantId: row.participantId,
    participantName: row.participantName,
    category: isActivityCategory(row.category) ? row.category : null,
    companyId: row.companyId,
    finalizedAt: row.finalizedAt,
    finalizedRevision: row.finalizedRevision,
    finalizeReason: row.finalizeReason,
  };
}

export function createOptionalEventReader(db: DatabaseSync) {
  const publicEvents = db.prepare(`
    SELECT ${eventSelect} FROM ${eventFrom}
    WHERE oe.party_id = ?
    ORDER BY oe.created_revision DESC, oe.id DESC
    LIMIT 100
  `);
  const newsEvents = db.prepare(`
    SELECT ${eventSelect} FROM ${eventFrom}
    WHERE oe.party_id = ?
    ORDER BY oe.created_revision DESC, oe.id DESC
    LIMIT 50
  `);
  const tips = db.prepare(`
    SELECT id AS eventId, category, created_at AS createdAt, state,
      CASE WHEN state = 'settled' THEN finalized_at ELSE NULL END AS settledAt
    FROM optional_events
    WHERE party_id = ? AND type = 'insider' AND participant_id = ?
    ORDER BY created_at DESC, id DESC
    LIMIT 50
  `);

  return {
    public(partyId: string): PublicOptionalEvent[] {
      return (publicEvents.all(partyId) as OptionalEventRow[])
        .toReversed()
        .map(projectPublic);
    },
    host(partyId: string): HostOptionalEvent[] {
      return (publicEvents.all(partyId) as OptionalEventRow[])
        .toReversed()
        .map(projectHost);
    },
    insiderTips(partyId: string, participantId: string): InsiderTip[] {
      const rows = tips.all(partyId, participantId) as {
        eventId: string;
        category: string;
        createdAt: string;
        state: OptionalEventState;
        settledAt: string | null;
      }[];
      return rows.flatMap((row) => {
        if (!isActivityCategory(row.category)) return [];
        return [
          {
            eventId: row.eventId,
            category: row.category,
            categoryLabel: activityCategoryLabel(row.category),
            createdAt: row.createdAt,
            state: row.state,
            settledAt: row.settledAt,
          },
        ];
      });
    },
    news(partyId: string): MarketNews[] {
      const items: MarketNews[] = [];
      for (const row of newsEvents.all(partyId) as OptionalEventRow[]) {
        items.push({
          id: `optional-launch:${row.id}`,
          revision: row.createdRevision,
          kind: "optional",
          reason: row.launchReason,
          createdAt: row.createdAt,
          optionalEventId: row.id,
          changes: [],
        });
        if (
          row.finalizeAction !== null &&
          row.finalizedAt !== null &&
          row.finalizedRevision !== null &&
          !(row.state === "settled" && row.settlementEventId !== null)
        ) {
          items.push({
            id: `optional-final:${row.id}`,
            revision: row.finalizedRevision,
            kind: "optional",
            reason:
              row.finalizeReason ??
              (row.state === "skipped"
                ? "Evenemanget hoppades över."
                : "Evenemanget avslutades."),
            createdAt: row.finalizedAt,
            optionalEventId: row.id,
            changes: [],
          });
        }
      }
      return items;
    },
  };
}

function invalidEvent(message = "Evenemanget är ogiltigt."): never {
  throw new LobbyError(400, "invalid_optional_event", message);
}

function requireKey(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,112}$/.test(value)) {
    throw new LobbyError(
      400,
      "invalid_request_key",
      "Bekräftelsen saknar en giltig kod.",
    );
  }
  return value;
}

function optionalRevision(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new LobbyError(
      400,
      "invalid_revision",
      "Förhandsgranska evenemanget innan du bekräftar.",
    );
  }
  return value;
}

function requireSettlementRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new LobbyError(
      400,
      "invalid_revision",
      "Förhandsgranska resultatet innan du bekräftar.",
    );
  }
  return value;
}

function optionalReason(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" && value.trim() === "") return undefined;
  return requireName(value, 240, "Anledningen");
}

function clip(value: string, limit: number): string {
  const normalized = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  return [...normalized].slice(0, limit).join("");
}

function insiderLaunchReason(): string {
  return "Insiderinformation har lämnats ut.";
}

function insiderFinalReason(
  action: "settled" | "cancelled" | "skipped",
): string {
  if (action === "cancelled") return "Insiderinformationen avbröts.";
  if (action === "skipped") return "Insiderinformationen hoppades över.";
  return "Insiderinformationen avslutades.";
}

type CompanyRow = { id: string; name: string; ownerId: string };
type ParticipantRow = { id: string; name: string; company: CompanyRow };

export function createOptionalEvents(db: DatabaseSync) {
  const eventById = db.prepare(
    `SELECT ${eventSelect} FROM ${eventFrom} WHERE oe.party_id = ? AND oe.id = ?`,
  );
  const companyById = db.prepare(
    "SELECT id, name, owner_id AS ownerId FROM companies WHERE party_id = ? AND id = ?",
  );
  const companyByOwner = db.prepare(
    "SELECT id, name, owner_id AS ownerId FROM companies WHERE party_id = ? AND owner_id = ?",
  );
  const participantById = db.prepare(
    "SELECT id, name FROM participants WHERE party_id = ? AND id = ?",
  );
  const partyById = db.prepare(
    "SELECT state, revision, rules_json AS rulesJson FROM parties WHERE id = ?",
  );

  function getParty(partyId: string): PartyRow {
    const party = partyById.get(partyId) as PartyRow | undefined;
    if (!party)
      throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");
    return party;
  }

  function requireMutableParty(party: PartyRow, label: string): void {
    if (party.state === "closed" || party.state === "archived") {
      throw new LobbyError(
        409,
        "market_closed",
        `Börsen är stängd för ${label}.`,
      );
    }
  }

  function getEventRow(partyId: string, eventId: string): OptionalEventRow {
    const event = eventById.get(partyId, eventId) as
      OptionalEventRow | undefined;
    if (!event) {
      throw new LobbyError(
        404,
        "optional_event_missing",
        "Evenemanget finns inte.",
      );
    }
    return event;
  }

  function requireCompany(partyId: string, companyId: unknown): CompanyRow {
    if (typeof companyId !== "string" || !companyId) {
      invalidEvent("Välj ett bolag.");
    }
    const company = companyById.get(partyId, companyId) as
      CompanyRow | undefined;
    if (!company) {
      throw new LobbyError(404, "company_missing", "Bolaget finns inte.");
    }
    return company;
  }

  function requireParticipant(
    partyId: string,
    participantId: unknown,
  ): ParticipantRow {
    if (typeof participantId !== "string" || !participantId) {
      invalidEvent("Välj en spelare.");
    }
    const participant = participantById.get(partyId, participantId) as
      { id: string; name: string } | undefined;
    const company = companyByOwner.get(partyId, participantId) as
      CompanyRow | undefined;
    if (!participant || !company) {
      throw new LobbyError(404, "participant_missing", "Spelaren finns inte.");
    }
    return { id: participant.id, name: participant.name, company };
  }

  function resolveTargetCompany(
    partyId: string,
    body: Record<string, unknown>,
  ): CompanyRow {
    if (body.companyId !== undefined) {
      return requireCompany(partyId, body.companyId);
    }
    if (body.participantId !== undefined) {
      return requireParticipant(partyId, body.participantId).company;
    }
    return invalidEvent("Välj ett bolag.");
  }

  function resolveTargetParticipant(
    partyId: string,
    body: Record<string, unknown>,
  ): ParticipantRow {
    if (body.participantId !== undefined) {
      const participant = requireParticipant(partyId, body.participantId);
      if (
        body.companyId !== undefined &&
        body.companyId !== participant.company.id
      ) {
        invalidEvent("Spelaren och bolaget stämmer inte överens.");
      }
      return participant;
    }
    if (body.companyId !== undefined) {
      const company = requireCompany(partyId, body.companyId);
      return requireParticipant(partyId, company.ownerId);
    }
    return invalidEvent("Välj en spelare.");
  }

  function resolveEventCompanies(
    partyId: string,
    body: Record<string, unknown>,
  ): CompanyRow[] {
    let ids: string[];
    if (body.companyIds !== undefined) {
      if (
        !Array.isArray(body.companyIds) ||
        body.companyIds.some((value) => typeof value !== "string")
      ) {
        return invalidEvent("Välj minst två bolag.");
      }
      ids = body.companyIds as string[];
    } else if (body.participantIds !== undefined) {
      if (
        !Array.isArray(body.participantIds) ||
        body.participantIds.some((value) => typeof value !== "string")
      ) {
        return invalidEvent("Välj minst två bolag.");
      }
      ids = (body.participantIds as string[]).map(
        (participantId) =>
          requireParticipant(partyId, participantId).company.id,
      );
    } else {
      return invalidEvent("Välj minst två bolag.");
    }
    if (ids.length < 2 || ids.length > 20) {
      return invalidEvent("Välj mellan 2 och 20 bolag.");
    }
    if (new Set(ids).size !== ids.length) {
      return invalidEvent("Varje bolag får bara väljas en gång.");
    }
    return ids.map((id) => requireCompany(partyId, id));
  }

  function defaultTitle(
    type: OptionalEventType,
    companies: readonly CompanyRow[],
  ): string {
    const names = companies.map(({ name }) => name);
    if (type === "insider") return OPTIONAL_EVENT_TEMPLATES.insider.label;
    if (type === "press_conference") {
      return clip(
        `${OPTIONAL_EVENT_TEMPLATES.press_conference.label}: ${names[0] ?? "Bolaget"}`,
        140,
      );
    }
    if (type === "duel") {
      return clip(`Duell: ${names.join(" mot ")}`, 140);
    }
    return clip(`Allians: ${names.join(", ")}`, 140);
  }

  function launchReasonFor(
    type: OptionalEventType,
    title: string,
    companies: readonly CompanyRow[],
  ): string {
    if (type === "insider") return insiderLaunchReason();
    if (type === "press_conference") {
      return clip(
        `Presskonferens: ${companies[0]?.name ?? "bolaget"} har ${PRESS_CONFERENCE_SECONDS} sekunder.`,
        240,
      );
    }
    return clip(`${title} har inletts.`, 240);
  }

  function defaultFinalReason(
    event: OptionalEventRow,
    action: "settled" | "cancelled" | "skipped",
  ): string {
    if (event.type === "insider") return insiderFinalReason(action);
    if (action === "skipped") return clip(`${event.title} hoppades över.`, 240);
    if (action === "cancelled") return clip(`${event.title} avbröts.`, 240);
    if (event.type === "press_conference") {
      return clip(`${event.title} avslutades.`, 240);
    }
    return clip(`Resultat för ${event.title}.`, 240);
  }

  type ParsedImpact = {
    companyId: string;
    impactBps: number;
    outcome?: "duel" | "custom";
  };

  function parseImpacts(
    event: OptionalEventRow,
    body: Record<string, unknown>,
    rules: ReturnType<typeof readMarketRules>,
  ): ParsedImpact[] {
    const hasChanges = body.changes !== undefined;
    const hasOutcomes = body.outcomes !== undefined;
    if (hasChanges && hasOutcomes) {
      return invalidEvent("Ange antingen kursändringar eller resultat.");
    }
    if (event.type === "insider" || event.type === "press_conference") {
      for (const value of [body.changes, body.outcomes]) {
        if (value === undefined) continue;
        if (!Array.isArray(value)) {
          return invalidEvent("Det här evenemanget påverkar inte kursen.");
        }
        if (value.length > 0) {
          return invalidEvent("Det här evenemanget påverkar inte kursen.");
        }
      }
      return [];
    }
    if (!hasChanges && !hasOutcomes) {
      return invalidEvent("Ange minst ett resultat för evenemanget.");
    }

    const eventCompanies = new Set(parseCompanyIds(event));
    const parsed: ParsedImpact[] = [];
    const raw = hasChanges ? body.changes : body.outcomes;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) {
      return invalidEvent("Ange mellan 1 och 20 resultat.");
    }
    for (const item of raw) {
      const values = requireFields(item);
      const { companyId } = values;
      if (
        typeof companyId !== "string" ||
        !companyId ||
        !eventCompanies.has(companyId)
      ) {
        return invalidEvent(
          "Kursändringen får bara gälla bolag i det valda evenemanget.",
        );
      }
      if (parsed.some((entry) => entry.companyId === companyId)) {
        return invalidEvent(
          "Varje bolag får bara ha ett resultat per evenemang.",
        );
      }
      if (hasChanges) {
        if (
          typeof values.impactBps !== "number" ||
          !Number.isSafeInteger(values.impactBps)
        ) {
          return invalidEvent("Ange en giltig kursändring.");
        }
        parsed.push({ companyId, impactBps: values.impactBps });
      } else {
        if (values.outcome === "duel") {
          parsed.push({
            companyId,
            outcome: "duel",
            impactBps: rules.impacts.duel,
          });
        } else if (values.outcome === "custom") {
          if (
            typeof values.impactBps !== "number" ||
            !Number.isSafeInteger(values.impactBps)
          ) {
            return invalidEvent("Ange en giltig kursändring.");
          }
          parsed.push({
            companyId,
            outcome: "custom",
            impactBps: values.impactBps,
          });
        } else {
          return invalidEvent("Välj ett giltigt resultat för evenemanget.");
        }
      }
    }
    for (const impact of parsed) {
      if (
        impact.impactBps < rules.minImpactBps ||
        impact.impactBps > rules.maxImpactBps
      ) {
        return invalidEvent(
          "Kursändringen ligger utanför sällskapets gränser.",
        );
      }
    }
    return parsed;
  }

  function requireEnabled(
    rules: ReturnType<typeof readMarketRules>,
    type: OptionalEventType,
  ): void {
    if (!rules.optionalEvents[type]) {
      throw new LobbyError(
        409,
        "optional_event_disabled",
        "Evenemanget är avstängt för sällskapet.",
      );
    }
  }

  function finalizeRow(
    partyId: string,
    eventId: string,
    action: "settled" | "cancelled" | "skipped",
    {
      finalizedAt,
      finalizedRevision,
      reason,
      key,
      requestJson,
      resultJson,
      settlementEventId,
    }: {
      finalizedAt: string;
      finalizedRevision: number;
      reason: string;
      key: string;
      requestJson: string;
      resultJson: string | null;
      settlementEventId: string | null;
    },
  ): void {
    const result = db
      .prepare(
        `UPDATE optional_events SET
           state = ?, finalized_at = ?, finalized_revision = ?,
           finalize_action = ?, finalize_reason = ?, finalize_key = ?,
           finalize_request_json = ?, result_json = ?, settlement_event_id = ?
         WHERE party_id = ? AND id = ? AND state = 'active'`,
      )
      .run(
        action,
        finalizedAt,
        finalizedRevision,
        action,
        reason,
        key,
        requestJson,
        resultJson,
        settlementEventId,
        partyId,
        eventId,
      );
    if (result.changes !== 1) {
      throw new LobbyError(
        409,
        "optional_event_not_active",
        "Evenemanget är inte aktivt.",
      );
    }
  }

  function parseStoredSettlement(event: OptionalEventRow): StoredSettlement {
    if (!event.resultJson) {
      throw new Error("Missing stored optional event settlement");
    }
    return JSON.parse(event.resultJson) as StoredSettlement;
  }

  function settlementResponse(
    event: OptionalEventRow,
    settlement: StoredSettlement,
  ): OptionalEventSettlement {
    return { ...settlement, event: projectHost(event) };
  }

  return {
    list(partyId: string): HostOptionalEvent[] {
      getParty(partyId);
      return createOptionalEventReader(db).host(partyId);
    },

    launch(partyId: string, input: unknown): HostOptionalEvent {
      const body = requireFields(input);
      if (!isOptionalEventType(body.type)) {
        return invalidEvent("Välj en giltig evenemangstyp.");
      }
      const type = body.type;
      const key = requireKey(body.idempotencyKey);
      const expectedRevision = optionalRevision(body.expectedRevision);

      return transaction(db, () => {
        const party = getParty(partyId);
        const rules = readMarketRules(party.rulesJson);

        let participantId: string | null = null;
        let companyId: string | null = null;
        let category: ActivityCategoryId | null = null;
        let companies: CompanyRow[] = [];
        let durationSeconds: number | null = null;
        let endsAt: string | null = null;
        const nowMs = Date.now();
        const now = new Date(nowMs).toISOString();

        if (type === "insider") {
          if (!isActivityCategory(body.category)) {
            return invalidEvent("Välj en giltig aktivitetskategori.");
          }
          const target = resolveTargetParticipant(partyId, body);
          participantId = target.id;
          companyId = target.company.id;
          category = body.category;
          companies = [target.company];
        } else if (type === "press_conference") {
          if (
            body.durationSeconds !== undefined &&
            body.durationSeconds !== PRESS_CONFERENCE_SECONDS
          ) {
            return invalidEvent("Presskonferensen är alltid 30 sekunder.");
          }
          const company = resolveTargetCompany(partyId, body);
          companyId = company.id;
          companies = [company];
          durationSeconds = PRESS_CONFERENCE_SECONDS;
          endsAt = new Date(nowMs + PRESS_CONFERENCE_MS).toISOString();
        } else {
          companies = resolveEventCompanies(partyId, body);
        }

        const title =
          type === "insider"
            ? OPTIONAL_EVENT_TEMPLATES.insider.label
            : body.title === undefined
              ? defaultTitle(type, companies)
              : requireName(body.title, 140, "Evenemangets namn");
        const companyIds =
          type === "duel" || type === "alliance"
            ? companies.map(({ id }) => id)
            : [];
        const launchRequest = JSON.stringify({
          type,
          participantId,
          companyId,
          category,
          companyIds,
          durationSeconds,
          title,
          expectedRevision: expectedRevision ?? null,
        });

        const previous = db
          .prepare(
            `SELECT ${eventSelect} FROM ${eventFrom}
             WHERE oe.party_id = ? AND oe.launch_key = ?`,
          )
          .get(partyId, key) as OptionalEventRow | undefined;
        if (previous) {
          if (previous.launchRequestJson !== launchRequest) {
            throw new LobbyError(
              409,
              "request_conflict",
              "Bekräftelsekoden har redan använts för ett annat evenemang.",
            );
          }
          return projectHost(previous);
        }

        requireMutableParty(party, "evenemang");
        requireEnabled(rules, type);
        if (
          expectedRevision !== undefined &&
          party.revision !== expectedRevision
        ) {
          throw new LobbyError(
            409,
            "revision_conflict",
            "Börsläget har ändrats. Försök igen.",
          );
        }

        const id = randomUUID();
        const revision = party.revision + 1;
        const launchReason = launchReasonFor(type, title, companies);
        db.prepare(
          `INSERT INTO optional_events (
             party_id, id, type, state, title, participant_id, category,
             company_id, company_ids_json, started_at, ends_at, duration_seconds,
             created_at, created_revision, launch_reason, launch_key,
             launch_request_json
           ) VALUES (?,?,?,'active',?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          partyId,
          id,
          type,
          title,
          participantId,
          category,
          companyId,
          JSON.stringify(companyIds),
          now,
          endsAt,
          durationSeconds,
          now,
          revision,
          launchReason,
          key,
          launchRequest,
        );
        db.prepare("UPDATE parties SET revision = ? WHERE id = ?").run(
          revision,
          partyId,
        );
        return projectHost(getEventRow(partyId, id));
      });
    },

    preview(
      partyId: string,
      eventId: string,
      input: unknown,
    ): OptionalEventPreview {
      const body = requireFields(input);
      return transaction(db, () => {
        const party = getParty(partyId);
        const event = getEventRow(partyId, eventId);
        if (event.state !== "active") {
          throw new LobbyError(
            409,
            "optional_event_not_active",
            "Evenemanget är inte aktivt.",
          );
        }
        requireMutableParty(party, "evenemang");
        const rules = readMarketRules(party.rulesJson);
        const impacts = parseImpacts(event, body, rules);
        if (impacts.length === 0) {
          return { revision: party.revision, changes: [] };
        }
        if (party.state !== "halted") {
          throw new LobbyError(
            409,
            "market_not_halted",
            "Pausa handeln innan du hanterar resultatet.",
          );
        }
        const { revision, changes } = previewQuoteChanges(db, partyId, impacts);
        return {
          revision,
          changes: changes.map((change, index) => {
            const impact = impacts[index];
            if (!impact) {
              throw new Error("Missing optional event impact for preview");
            }
            return {
              ...change,
              impactBps: impact.impactBps,
              ...(impact.outcome === undefined
                ? {}
                : { outcome: impact.outcome }),
            };
          }),
        };
      });
    },

    settle(
      partyId: string,
      eventId: string,
      input: unknown,
    ): OptionalEventSettlement {
      const body = requireFields(input);
      const key = requireKey(body.idempotencyKey);
      const expectedRevision = requireSettlementRevision(body.expectedRevision);

      return transaction(db, () => {
        const party = getParty(partyId);
        const event = getEventRow(partyId, eventId);
        const rules = readMarketRules(party.rulesJson);
        const impacts = parseImpacts(event, body, rules);
        const requestedReason = optionalReason(body.reason);
        const reason =
          event.type === "insider"
            ? insiderFinalReason("settled")
            : (requestedReason ?? defaultFinalReason(event, "settled"));
        const requestJson = JSON.stringify({
          action: "settled",
          reason: requestedReason ?? null,
          changes: impacts.map(({ companyId, impactBps }) => [
            companyId,
            impactBps,
          ]),
          expectedRevision,
        });

        if (event.state !== "active") {
          if (event.finalizeKey === key) {
            if (
              event.finalizeAction !== "settled" ||
              event.finalizeRequestJson !== requestJson
            ) {
              throw new LobbyError(
                409,
                "request_conflict",
                "Bekräftelsekoden har redan använts för ett annat resultat.",
              );
            }
            return settlementResponse(event, parseStoredSettlement(event));
          }
          if (event.state === "settled") {
            throw new LobbyError(
              409,
              "optional_event_already_settled",
              "Evenemanget är redan fastställt.",
            );
          }
          throw new LobbyError(
            409,
            "optional_event_not_active",
            "Evenemanget är inte aktivt.",
          );
        }

        requireMutableParty(party, "evenemang");
        if (impacts.length > 0 && party.state !== "halted") {
          throw new LobbyError(
            409,
            "market_not_halted",
            "Pausa handeln innan du hanterar resultatet.",
          );
        }
        if (party.revision !== expectedRevision) {
          throw new LobbyError(
            409,
            "revision_conflict",
            "Börsläget har ändrats. Förhandsgranska igen.",
          );
        }

        if (impacts.length > 0) {
          const quoteEvent = applyQuoteEventInTransaction(db, partyId, {
            kind: "optional",
            sourceId: eventId,
            reason,
            changes: impacts,
            expectedRevision,
            idempotencyKey: `optional:settle:${key}`,
          });
          const stored: StoredSettlement = {
            id: quoteEvent.id,
            revision: quoteEvent.revision,
            kind: "optional",
            reason: quoteEvent.reason,
            createdAt: quoteEvent.createdAt,
            changes: quoteEvent.changes,
          };
          finalizeRow(partyId, eventId, "settled", {
            finalizedAt: quoteEvent.createdAt,
            finalizedRevision: quoteEvent.revision,
            reason,
            key,
            requestJson,
            resultJson: JSON.stringify(stored),
            settlementEventId: quoteEvent.id,
          });
          return settlementResponse(getEventRow(partyId, eventId), stored);
        }

        const revision = party.revision + 1;
        const createdAt = new Date().toISOString();
        const stored: StoredSettlement = {
          id: randomUUID(),
          revision,
          kind: "optional",
          reason,
          createdAt,
          changes: [] satisfies OptionalEventQuoteChange[],
        };
        db.prepare("UPDATE parties SET revision = ? WHERE id = ?").run(
          revision,
          partyId,
        );
        finalizeRow(partyId, eventId, "settled", {
          finalizedAt: createdAt,
          finalizedRevision: revision,
          reason,
          key,
          requestJson,
          resultJson: JSON.stringify(stored),
          settlementEventId: null,
        });
        return settlementResponse(getEventRow(partyId, eventId), stored);
      });
    },

    finalizeWithoutAdjustment(
      partyId: string,
      eventId: string,
      action: "cancelled" | "skipped",
      input: unknown,
    ): HostOptionalEvent {
      const body = requireFields(input);
      const key = requireKey(body.idempotencyKey);
      const requestedReason = optionalReason(body.reason);
      const expectedRevision = optionalRevision(body.expectedRevision);
      const requestJson = JSON.stringify({
        action,
        reason: requestedReason ?? null,
        expectedRevision: expectedRevision ?? null,
      });

      return transaction(db, () => {
        const party = getParty(partyId);
        const event = getEventRow(partyId, eventId);
        if (event.state !== "active") {
          if (event.finalizeKey === key) {
            if (
              event.finalizeAction !== action ||
              event.finalizeRequestJson !== requestJson
            ) {
              throw new LobbyError(
                409,
                "request_conflict",
                "Bekräftelsekoden har redan använts.",
              );
            }
            return projectHost(event);
          }
          if (event.state === "settled") {
            throw new LobbyError(
              409,
              "optional_event_already_settled",
              "Evenemanget är redan fastställt.",
            );
          }
          throw new LobbyError(
            409,
            "optional_event_not_active",
            "Evenemanget är inte aktivt.",
          );
        }

        requireMutableParty(party, "evenemang");
        if (
          expectedRevision !== undefined &&
          party.revision !== expectedRevision
        ) {
          throw new LobbyError(
            409,
            "revision_conflict",
            "Börsläget har ändrats. Försök igen.",
          );
        }
        const reason =
          event.type === "insider"
            ? insiderFinalReason(
                action === "cancelled" ? "cancelled" : "skipped",
              )
            : (requestedReason ?? defaultFinalReason(event, action));
        const revision = party.revision + 1;
        const finalizedAt = new Date().toISOString();
        db.prepare("UPDATE parties SET revision = ? WHERE id = ?").run(
          revision,
          partyId,
        );
        finalizeRow(partyId, eventId, action, {
          finalizedAt,
          finalizedRevision: revision,
          reason,
          key,
          requestJson,
          resultJson: null,
          settlementEventId: null,
        });
        return projectHost(getEventRow(partyId, eventId));
      });
    },
  };
}
