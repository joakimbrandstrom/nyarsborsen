import {
  DEFAULT_MISSION_PACK,
  DEFAULT_PARTY_SETTINGS,
  validateContentId,
  validateContentVersion,
  validateMissionPackExport,
  validateMissionPackInput,
  validatePartySettings,
  validateTemplateExport,
  validateTemplateInput,
  type MissionPackInput,
  type MissionPackVersion,
  type MissionTemplate,
  type PartySettings,
  type PartyTemplateVersion,
} from "@nyarsborsen/shared";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.js";
import { LobbyError } from "../lobby/errors.js";

type MissionPackRow = {
  packId: string;
  version: number;
  name: string;
  missionsJson: string;
};

type TemplateRow = {
  templateId: string;
  version: number;
  name: string;
  description: string;
  rulesJson: string;
  settingsJson: string;
  missionPacksJson: string;
};

function readPackRow(row: MissionPackRow): MissionPackVersion {
  return validateMissionPackExport({
    packId: row.packId,
    version: row.version,
    name: row.name,
    missions: JSON.parse(row.missionsJson),
  });
}

function readTemplateRow(row: TemplateRow): PartyTemplateVersion {
  return validateTemplateExport({
    templateId: row.templateId,
    version: row.version,
    name: row.name,
    description: row.description,
    marketRules: JSON.parse(row.rulesJson),
    settings: JSON.parse(row.settingsJson),
    missionPacks: JSON.parse(row.missionPacksJson),
  });
}

function samePack(left: MissionPackVersion, right: MissionPackVersion) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function sameTemplate(left: PartyTemplateVersion, right: PartyTemplateVersion) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function listMissionPackVersions(
  db: DatabaseSync,
): MissionPackVersion[] {
  const rows = db
    .prepare(
      `SELECT pack_id AS packId, version, name, missions_json AS missionsJson
       FROM mission_pack_versions ORDER BY pack_id, version`,
    )
    .all() as MissionPackRow[];
  const packs = new Map<string, MissionPackVersion>();
  const builtin = validateMissionPackExport(DEFAULT_MISSION_PACK);
  packs.set(`${builtin.packId}@${builtin.version}`, builtin);
  for (const row of rows) {
    const pack = readPackRow(row);
    packs.set(`${pack.packId}@${pack.version}`, pack);
  }
  return [...packs.values()].sort(
    (left, right) =>
      left.packId.localeCompare(right.packId) || left.version - right.version,
  );
}

export function getMissionPackVersion(
  db: DatabaseSync,
  packId: string,
  version: number,
): MissionPackVersion | undefined {
  const row = db
    .prepare(
      `SELECT pack_id AS packId, version, name, missions_json AS missionsJson
       FROM mission_pack_versions WHERE pack_id = ? AND version = ?`,
    )
    .get(packId, version) as MissionPackRow | undefined;
  if (row) return readPackRow(row);
  const builtin = validateMissionPackExport(DEFAULT_MISSION_PACK);
  if (builtin.packId === packId && builtin.version === version) return builtin;
  return undefined;
}

function nextPackVersion(db: DatabaseSync, packId: string): number {
  const row = db
    .prepare(
      "SELECT MAX(version) AS version FROM mission_pack_versions WHERE pack_id = ?",
    )
    .get(packId) as { version: number | null };
  let latest = row.version ?? 0;
  if (packId === DEFAULT_MISSION_PACK.packId) {
    latest = Math.max(latest, DEFAULT_MISSION_PACK.version);
  }
  return latest + 1;
}

function storeMissionPackVersion(
  db: DatabaseSync,
  pack: MissionPackVersion,
  createdAt: string,
): MissionPackVersion {
  const existing = getMissionPackVersion(db, pack.packId, pack.version);
  if (existing) {
    if (!samePack(existing, pack)) {
      throw new LobbyError(
        409,
        "content_conflict",
        "En annan version av uppdragspaketet finns redan.",
      );
    }
    return existing;
  }
  db.prepare(
    `INSERT INTO mission_pack_versions
      (pack_id, version, name, missions_json, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    pack.packId,
    pack.version,
    pack.name,
    JSON.stringify(pack.missions),
    createdAt,
  );
  return pack;
}

export function saveMissionPackVersion(
  db: DatabaseSync,
  input: unknown,
): MissionPackVersion {
  const draft: MissionPackInput = validateMissionPackInput(input);
  return transaction(db, () => {
    const pack: MissionPackVersion = {
      packId: draft.packId,
      version: nextPackVersion(db, draft.packId),
      name: draft.name,
      missions: draft.missions,
    };
    return storeMissionPackVersion(db, pack, new Date().toISOString());
  });
}

export function importMissionPackVersion(
  db: DatabaseSync,
  input: unknown,
): MissionPackVersion {
  const pack = validateMissionPackExport(input);
  return transaction(db, () =>
    storeMissionPackVersion(db, pack, new Date().toISOString()),
  );
}

export function listTemplateVersions(db: DatabaseSync): PartyTemplateVersion[] {
  const rows = db
    .prepare(
      `SELECT template_id AS templateId, version, name, description,
        rules_json AS rulesJson, settings_json AS settingsJson,
        mission_packs_json AS missionPacksJson
       FROM party_template_versions ORDER BY template_id, version`,
    )
    .all() as TemplateRow[];
  return rows.map(readTemplateRow);
}

export function getTemplateVersion(
  db: DatabaseSync,
  templateId: string,
  version: number,
): PartyTemplateVersion | undefined {
  const row = db
    .prepare(
      `SELECT template_id AS templateId, version, name, description,
        rules_json AS rulesJson, settings_json AS settingsJson,
        mission_packs_json AS missionPacksJson
       FROM party_template_versions WHERE template_id = ? AND version = ?`,
    )
    .get(templateId, version) as TemplateRow | undefined;
  return row && readTemplateRow(row);
}

export function requireTemplateVersion(
  db: DatabaseSync,
  templateIdInput: unknown,
  versionInput: unknown,
): PartyTemplateVersion {
  let templateId: string;
  let version: number;
  try {
    templateId = validateContentId(templateIdInput, "Mallens id");
    version = validateContentVersion(versionInput);
  } catch {
    throw new LobbyError(400, "invalid_template", "Mallen är ogiltig.");
  }
  const template = getTemplateVersion(db, templateId, version);
  if (!template) {
    throw new LobbyError(400, "invalid_template", "Mallen finns inte.");
  }
  return template;
}

function nextTemplateVersion(db: DatabaseSync, templateId: string): number {
  const row = db
    .prepare(
      "SELECT MAX(version) AS version FROM party_template_versions WHERE template_id = ?",
    )
    .get(templateId) as { version: number | null };
  return (row.version ?? 0) + 1;
}

function storeTemplateVersion(
  db: DatabaseSync,
  template: PartyTemplateVersion,
  createdAt: string,
): PartyTemplateVersion {
  for (const pack of template.missionPacks) {
    storeMissionPackVersion(db, pack, createdAt);
  }
  const existing = getTemplateVersion(
    db,
    template.templateId,
    template.version,
  );
  if (existing) {
    if (!sameTemplate(existing, template)) {
      throw new LobbyError(
        409,
        "content_conflict",
        "En annan version av mallen finns redan.",
      );
    }
    return existing;
  }
  db.prepare(
    `INSERT INTO party_template_versions
      (template_id, version, name, description, rules_json, settings_json,
       mission_packs_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    template.templateId,
    template.version,
    template.name,
    template.description,
    JSON.stringify(template.marketRules),
    JSON.stringify(template.settings),
    JSON.stringify(template.missionPacks),
    createdAt,
  );
  return template;
}

export function saveTemplateVersion(
  db: DatabaseSync,
  input: unknown,
): PartyTemplateVersion {
  const draft = validateTemplateInput(input);
  return transaction(db, () => {
    const template: PartyTemplateVersion = {
      ...draft,
      version: nextTemplateVersion(db, draft.templateId),
    };
    return storeTemplateVersion(db, template, new Date().toISOString());
  });
}

export function importTemplateVersion(
  db: DatabaseSync,
  input: unknown,
): PartyTemplateVersion {
  const template = validateTemplateExport(input);
  return transaction(db, () =>
    storeTemplateVersion(db, template, new Date().toISOString()),
  );
}

export function readPartySettings(settingsJson: string): PartySettings {
  if (settingsJson === "{}") {
    return validatePartySettings(DEFAULT_PARTY_SETTINGS);
  }
  return validatePartySettings(JSON.parse(settingsJson));
}

function requireMissionPacksAvailable(
  db: DatabaseSync,
  settings: PartySettings,
) {
  for (const { packId, version } of settings.missionPacks) {
    if (!getMissionPackVersion(db, packId, version)) {
      throw new LobbyError(
        400,
        "invalid_settings",
        "Uppdragspaketet finns inte eller är ogiltigt.",
      );
    }
  }
}

export function resolveMissionCatalog(
  db: DatabaseSync,
  settings: PartySettings,
): MissionTemplate[] {
  const missions = new Map<string, MissionTemplate>();
  for (const { packId, version } of settings.missionPacks) {
    const pack = getMissionPackVersion(db, packId, version);
    if (!pack) {
      throw new Error(`Missing mission pack ${packId}@${version}`);
    }
    for (const mission of pack.missions) {
      if (!missions.has(mission.id)) missions.set(mission.id, mission);
    }
  }
  return [...missions.values()];
}

export function writePartySettings(
  db: DatabaseSync,
  partyId: string,
  input: unknown,
): PartySettings {
  const settings = validatePartySettings(input);
  return transaction(db, () => {
    const party = db
      .prepare(
        "SELECT state, settings_json AS settingsJson FROM parties WHERE id = ?",
      )
      .get(partyId) as { state: string; settingsJson: string } | undefined;
    if (!party) {
      throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");
    }
    if (party.state !== "lobby") {
      throw new LobbyError(
        409,
        "settings_locked",
        "Inställningarna låses när handeln öppnar.",
      );
    }
    requireMissionPacksAvailable(db, settings);
    const current = readPartySettings(party.settingsJson);
    if (JSON.stringify(current) !== JSON.stringify(settings)) {
      db.prepare(
        "UPDATE parties SET settings_json = ?, revision = revision + 1 WHERE id = ?",
      ).run(JSON.stringify(settings), partyId);
    }
    return settings;
  });
}

export function applyTemplateToParty(
  db: DatabaseSync,
  partyId: string,
  templateIdInput: unknown,
  templateVersionInput: unknown,
): PartyTemplateVersion {
  const template = requireTemplateVersion(
    db,
    templateIdInput,
    templateVersionInput,
  );
  return transaction(db, () => {
    const party = db
      .prepare("SELECT state FROM parties WHERE id = ?")
      .get(partyId) as { state: string } | undefined;
    if (!party) {
      throw new LobbyError(404, "party_missing", "Sällskapet finns inte.");
    }
    if (party.state !== "lobby") {
      throw new LobbyError(
        409,
        "rules_locked",
        "Börsreglerna kan bara ändras innan börsen öppnar.",
      );
    }
    requireMissionPacksAvailable(db, template.settings);
    db.prepare(
      `UPDATE parties
       SET rules_json = ?, settings_json = ?, template_id = ?,
         template_version = ?, revision = revision + 1
       WHERE id = ? AND state = 'lobby'`,
    ).run(
      JSON.stringify(template.marketRules),
      JSON.stringify(template.settings),
      template.templateId,
      template.version,
      partyId,
    );
    db.prepare(
      "UPDATE companies SET initial_quote = ?, quote = ? WHERE party_id = ?",
    ).run(
      template.marketRules.initialQuote,
      template.marketRules.initialQuote,
      partyId,
    );
    db.prepare(
      "UPDATE price_points SET quote = ? WHERE party_id = ? AND revision = 0",
    ).run(template.marketRules.initialQuote, partyId);
    db.prepare(
      "UPDATE cash_entries SET delta = ? WHERE party_id = ? AND kind = 'starting_cash'",
    ).run(template.marketRules.initialCash, partyId);
    return template;
  });
}
