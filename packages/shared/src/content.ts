import {
  DEFAULT_MARKET_RULES,
  validateMarketRules,
  type MarketRules,
} from "./market-rules.js";

export const MAX_CONTENT_ID_LENGTH = 40;
export const MAX_CONTENT_NAME_LENGTH = 80;
export const MAX_CONTENT_DESCRIPTION_LENGTH = 240;
export const MAX_MISSIONS_PER_PACK = 100;
export const MAX_MISSION_CONTENT_LENGTH = 500;
export const MAX_MISSION_PACKS_PER_TEMPLATE = 20;
export const MAX_CONTENT_VERSION = 1_000_000;

export const DEFAULT_MISSION_PACK_ID = "klassisk";
export const DEFAULT_MISSION_PACK_VERSION = 1;

const contentIdPattern = /^[a-z0-9][a-z0-9-]{0,39}$/;
const disallowedCharacters = /[\p{Cc}\p{Bidi_Control}]/u;

export interface MissionTemplate {
  id: string;
  content: string;
}

export interface MissionPackVersion {
  packId: string;
  version: number;
  name: string;
  missions: MissionTemplate[];
}

export interface MissionPackInput {
  packId: string;
  name: string;
  missions: MissionTemplate[];
}

export interface MissionPackRef {
  packId: string;
  version: number;
}

export interface PartySettings {
  missionPacks: MissionPackRef[];
}

export interface PartyTemplateRef {
  templateId: string;
  version: number;
}

export interface PartyTemplateInput {
  templateId: string;
  name: string;
  description: string;
  marketRules: MarketRules;
  settings: PartySettings;
  missionPacks: MissionPackVersion[];
}

export interface PartyTemplateVersion extends PartyTemplateInput {
  version: number;
}

export const DEFAULT_MISSION_PACK: MissionPackVersion = {
  packId: DEFAULT_MISSION_PACK_ID,
  version: DEFAULT_MISSION_PACK_VERSION,
  name: "Klassisk nyårspack",
  missions: [
    {
      id: "applause",
      content:
        "Föreslå en applåd för någon som gjort något omtänksamt i kväll.",
    },
    {
      id: "story",
      content: "Bjud in någon att berätta ett roligt minne, om personen vill.",
    },
    {
      id: "pitch",
      content: "Presentera ditt påhittade bolag för en gäst som vill lyssna.",
    },
    {
      id: "word",
      content: "Få någon att säga ordet ”norrsken” i ett vanligt samtal.",
    },
    {
      id: "new-year-wish",
      content: "Fråga en frivillig gäst vad de hoppas på under det nya året.",
    },
    {
      id: "company-slogan",
      content:
        "Hitta på en slogan för ditt bolag tillsammans med en frivillig gäst.",
    },
    {
      id: "party-trivia",
      content:
        "Be en gäst som vill delta att dela en ofarlig och oväntad fakta.",
    },
    {
      id: "compliment",
      content: "Ge en gäst en uppriktig komplimang för något de gjort i kväll.",
    },
  ],
};

export const DEFAULT_PARTY_SETTINGS: PartySettings = {
  missionPacks: [
    { packId: DEFAULT_MISSION_PACK_ID, version: DEFAULT_MISSION_PACK_VERSION },
  ],
};

export function validateContentId(
  value: unknown,
  label = "Identifieraren",
): string {
  if (typeof value !== "string" || !contentIdPattern.test(value)) {
    throw new RangeError(`${label} är ogiltig`);
  }
  return value;
}

export function validateContentVersion(
  value: unknown,
  label = "Versionen",
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_CONTENT_VERSION
  ) {
    throw new RangeError(
      `${label} måste vara ett heltal mellan 1 och ${MAX_CONTENT_VERSION}`,
    );
  }
  return value;
}

function requireExactFields(
  input: unknown,
  fields: readonly string[],
  label: string,
): Record<string, unknown> {
  if (
    input === null ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    !fields.every((field) => Object.hasOwn(input, field)) ||
    Object.keys(input).length !== fields.length
  ) {
    throw new RangeError(`Invalid ${label} fields`);
  }
  return input as Record<string, unknown>;
}

function requireText(
  value: unknown,
  min: number,
  max: number,
  label: string,
): string {
  if (typeof value !== "string" || disallowedCharacters.test(value)) {
    throw new RangeError(`${label} innehåller ogiltiga tecken`);
  }
  const text = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  const length = [...text].length;
  if (length < min || length > max) {
    throw new RangeError(`${label} måste innehålla ${min}–${max} tecken`);
  }
  return text;
}

function validateMission(input: unknown): MissionTemplate {
  const values = requireExactFields(input, ["id", "content"], "mission");
  return {
    id: validateContentId(values.id, "Uppdragets id"),
    content: requireText(
      values.content,
      1,
      MAX_MISSION_CONTENT_LENGTH,
      "Uppdragets text",
    ),
  };
}

function validateMissions(input: unknown): MissionTemplate[] {
  if (!Array.isArray(input)) {
    throw new RangeError("Uppdragen måste vara en lista");
  }
  if (input.length < 1 || input.length > MAX_MISSIONS_PER_PACK) {
    throw new RangeError(
      `Ett uppdragspaket måste innehålla 1–${MAX_MISSIONS_PER_PACK} uppdrag`,
    );
  }
  const missions = input.map(validateMission);
  const ids = new Set<string>();
  for (const { id } of missions) {
    if (ids.has(id)) {
      throw new RangeError("Uppdragets id används flera gånger i paketet");
    }
    ids.add(id);
  }
  return missions;
}

function validatePackCommon(values: Record<string, unknown>) {
  return {
    packId: validateContentId(values.packId, "Paketets id"),
    name: requireText(values.name, 1, MAX_CONTENT_NAME_LENGTH, "Paketets namn"),
    missions: validateMissions(values.missions),
  };
}

export function validateMissionPackInput(input: unknown): MissionPackInput {
  const values = requireExactFields(
    input,
    ["packId", "name", "missions"],
    "mission pack",
  );
  return validatePackCommon(values);
}

export function validateMissionPackExport(input: unknown): MissionPackVersion {
  const values = requireExactFields(
    input,
    ["packId", "version", "name", "missions"],
    "mission pack",
  );
  return {
    ...validatePackCommon(values),
    version: validateContentVersion(values.version),
  };
}

export function validatePartySettings(input: unknown): PartySettings {
  const values = requireExactFields(input, ["missionPacks"], "party settings");
  if (!Array.isArray(values.missionPacks)) {
    throw new RangeError("Uppdragspaketen måste vara en lista");
  }
  if (
    values.missionPacks.length < 1 ||
    values.missionPacks.length > MAX_MISSION_PACKS_PER_TEMPLATE
  ) {
    throw new RangeError(
      `Välj 1–${MAX_MISSION_PACKS_PER_TEMPLATE} uppdragspaket`,
    );
  }
  const packIds = new Set<string>();
  const missionPacks = values.missionPacks.map((item) => {
    const ref = requireExactFields(
      item,
      ["packId", "version"],
      "mission pack reference",
    );
    const packId = validateContentId(ref.packId, "Paketets id");
    if (packIds.has(packId)) {
      throw new RangeError("Samma uppdragspaket får bara väljas en gång");
    }
    packIds.add(packId);
    return { packId, version: validateContentVersion(ref.version) };
  });
  return { missionPacks };
}

function validateTemplateCommon(values: Record<string, unknown>) {
  const templateId = validateContentId(values.templateId, "Mallens id");
  const name = requireText(
    values.name,
    1,
    MAX_CONTENT_NAME_LENGTH,
    "Mallens namn",
  );
  const description = requireText(
    values.description,
    0,
    MAX_CONTENT_DESCRIPTION_LENGTH,
    "Mallens beskrivning",
  );
  const marketRules = validateMarketRules(values.marketRules);
  const settings = validatePartySettings(values.settings);
  if (!Array.isArray(values.missionPacks)) {
    throw new RangeError("Mallens uppdragspaket måste vara en lista");
  }
  if (
    values.missionPacks.length < 1 ||
    values.missionPacks.length > MAX_MISSION_PACKS_PER_TEMPLATE
  ) {
    throw new RangeError(
      `En mall måste innehålla 1–${MAX_MISSION_PACKS_PER_TEMPLATE} uppdragspaket`,
    );
  }
  const missionPacks = values.missionPacks.map(validateMissionPackExport);
  const packMap = new Map(
    missionPacks.map((pack) => [`${pack.packId}@${pack.version}`, pack]),
  );
  if (packMap.size !== missionPacks.length) {
    throw new RangeError(
      "Samma uppdragspaket får bara finnas en gång i mallen",
    );
  }
  if (packMap.size !== settings.missionPacks.length) {
    throw new RangeError("Mallens uppdragspaket måste matcha inställningarna");
  }
  for (const ref of settings.missionPacks) {
    if (!packMap.has(`${ref.packId}@${ref.version}`)) {
      throw new RangeError(
        "Mallens uppdragspaket måste matcha inställningarna",
      );
    }
  }
  return {
    templateId,
    name,
    description,
    marketRules,
    settings,
    missionPacks,
  };
}

export function validateTemplateInput(input: unknown): PartyTemplateInput {
  const values = requireExactFields(
    input,
    [
      "templateId",
      "name",
      "description",
      "marketRules",
      "settings",
      "missionPacks",
    ],
    "template",
  );
  return validateTemplateCommon(values);
}

export function validateTemplateExport(input: unknown): PartyTemplateVersion {
  const values = requireExactFields(
    input,
    [
      "templateId",
      "version",
      "name",
      "description",
      "marketRules",
      "settings",
      "missionPacks",
    ],
    "template",
  );
  return {
    ...validateTemplateCommon(values),
    version: validateContentVersion(values.version),
  };
}

export const DEFAULT_PARTY_TEMPLATE_RULES = DEFAULT_MARKET_RULES;
