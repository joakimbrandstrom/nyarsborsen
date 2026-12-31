import { readFileSync } from "node:fs";
import {
  DEFAULT_MARKET_RULES,
  DEFAULT_MISSION_PACK,
  validateMissionPackExport,
  type PartyTemplateVersion,
} from "@nyarsborsen/shared";
import type { HostSnapshot } from "@nyarsborsen/shared/live";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import type { PlayerMission } from "@nyarsborsen/shared/missions";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";

const endpoint = "/api/parties";
const contentEndpoint = "/api/content";
const hostSecret = "fictional-content-host-credential";
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

type Host = LobbyHost & { token: string };
type Player = LobbyPlayer & { token: string };

const fixturePack = JSON.parse(
  readFileSync(
    new URL(
      "../../../fixtures/mission-packs/klassisk-sv.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as unknown;

function collectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      keys.add(key);
      collectKeys(item, keys);
    }
  }
  return keys;
}

describe("party templates and reusable mission packs", () => {
  let db: ReturnType<typeof openDatabase>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    app = createApp(undefined, db, { hostSecret });
  });

  afterEach(async () => {
    await app.close();
  });

  async function createParty(
    name: string,
    extra: Record<string, unknown> = {},
  ) {
    const response = await app.inject({
      method: "POST",
      url: endpoint,
      payload: { name, hostSecret, ...extra },
    });
    return response;
  }

  async function hostParty(name = "Vinterbörsen") {
    const response = await createParty(name);
    expect(response.statusCode).toBe(201);
    return response.json<Host>();
  }

  async function joinParty(host: Host, name = "Snöflingan") {
    const response = await app.inject({
      method: "POST",
      url: `${endpoint}/join`,
      payload: {
        joinCode: host.party.joinCode,
        name,
        companyName: `${name} AB`,
      },
    });
    expect(response.statusCode).toBe(201);
    return response.json<Player>();
  }

  function contentPost(path: string, token: string, payload?: unknown) {
    return app.inject({
      method: "POST",
      url: `${contentEndpoint}${path}`,
      headers: auth(token),
      payload,
    });
  }

  function hostPost(host: Host, path: string, payload?: unknown) {
    return app.inject({
      method: "POST",
      url: `${endpoint}/${host.party.id}/${path}`,
      headers: auth(host.token),
      payload,
    });
  }

  function templateInput(overrides: Record<string, unknown> = {}) {
    return {
      templateId: "vinterklassiker",
      name: "Vinterklassikern",
      description: "En trygg grund för kvällens börs.",
      marketRules: {
        ...DEFAULT_MARKET_RULES,
        initialQuote: 15_000,
        initialCash: 500_000,
        floor: 200,
        minImpactBps: -3_000,
        maxImpactBps: 3_000,
        impacts: {
          ...DEFAULT_MARKET_RULES.impacts,
          first: 2_500,
        },
        dividendsEnabled: true,
        optionalEvents: {
          insider: true,
          press_conference: false,
          duel: true,
          alliance: false,
          general_meeting: false,
        },
      },
      settings: {
        missionPacks: [{ packId: "klassisk", version: 1 }],
      },
      missionPacks: [validateMissionPackExport(fixturePack)],
      ...overrides,
    };
  }

  it("imports, exports and versions safe Swedish mission packs without private data", async () => {
    const host = await hostParty();
    const fixture = validateMissionPackExport(fixturePack);
    expect(fixture).toEqual(DEFAULT_MISSION_PACK);
    expect([...collectKeys(fixture)].sort()).toEqual([
      "content",
      "id",
      "missions",
      "name",
      "packId",
      "version",
    ]);
    expect(JSON.stringify(fixture)).not.toMatch(
      /participant|session|joinCode|partyId|state/,
    );

    const catalog = await app.inject(`${contentEndpoint}/mission-packs`);
    expect(catalog.statusCode).toBe(200);
    expect(catalog.json<{ packs: unknown[] }>().packs).toContainEqual(fixture);

    const imported = await contentPost(
      "/mission-packs/import",
      host.token,
      fixturePack,
    );
    expect(imported.statusCode).toBe(200);
    expect(imported.json<{ pack: unknown }>().pack).toEqual(fixture);
    expect(
      (
        await contentPost("/mission-packs/import", host.token, fixturePack)
      ).json<{ pack: unknown }>().pack,
    ).toEqual(fixture);

    const edited = {
      packId: "klassisk",
      name: "Klassisk nyårspack",
      missions: [
        ...fixture.missions,
        {
          id: "shared-toast",
          content:
            "Föreslå en gemensam skål med valfri dryck för kvällens värd.",
        },
      ],
    };
    const preview = await contentPost(
      "/mission-packs/preview",
      host.token,
      edited,
    );
    expect(preview.statusCode).toBe(200);
    expect(preview.json<{ pack: unknown }>().pack).toMatchObject({
      packId: "klassisk",
      missions: expect.arrayContaining([
        expect.objectContaining({ id: "shared-toast" }),
      ]),
    });

    const saved = await contentPost("/mission-packs", host.token, edited);
    expect(saved.statusCode).toBe(200);
    expect(saved.json<{ pack: { version: number } }>().pack.version).toBe(2);

    const exportedFirst = await app.inject(
      `${contentEndpoint}/mission-packs/klassisk/versions/1/export`,
    );
    expect(exportedFirst.statusCode).toBe(200);
    expect(exportedFirst.json()).toEqual(fixture);
    const exportedSecond = await app.inject(
      `${contentEndpoint}/mission-packs/klassisk/versions/2/export`,
    );
    expect(
      exportedSecond.json<{ missions: unknown[] }>().missions,
    ).toHaveLength(fixture.missions.length + 1);

    const malformed = [
      {
        ...fixture,
        version: 3,
        missions: [{ ...fixture.missions[0], state: "approved" }],
      },
      {
        ...fixture,
        version: 3,
        missions: [{ ...fixture.missions[0], participantId: "participant" }],
      },
      { ...fixture, version: 3, partyId: "party" },
      { ...fixture, version: 3, missions: [] },
      {
        ...fixture,
        version: 3,
        missions: [fixture.missions[0], fixture.missions[0]],
      },
      { ...fixture, version: 0 },
    ];
    for (const payload of malformed) {
      const response = await contentPost(
        "/mission-packs/import/preview",
        host.token,
        payload,
      );
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: "invalid_content" });
    }
    const conflict = await contentPost("/mission-packs/import", host.token, {
      ...fixture,
      version: 2,
      name: "Annan version",
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ error: "content_conflict" });

    const player = await joinParty(host);
    expect(
      (await contentPost("/mission-packs", player.token, edited)).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${contentEndpoint}/mission-packs`,
          payload: edited,
        })
      ).statusCode,
    ).toBe(401);
  });

  it("versions templates, previews rules and rejects invalid event bounds or malformed imports", async () => {
    const host = await hostParty();
    const input = templateInput();

    const preview = await contentPost("/templates/preview", host.token, input);
    expect(preview.statusCode).toBe(200);
    expect(preview.json<{ template: unknown }>().template).toMatchObject({
      templateId: input.templateId,
      marketRules: input.marketRules,
      settings: input.settings,
    });

    const first = await contentPost("/templates", host.token, input);
    expect(first.statusCode).toBe(200);
    expect(
      first.json<{ template: PartyTemplateVersion }>().template.version,
    ).toBe(1);

    const second = await contentPost("/templates", host.token, {
      ...input,
      description: "Andra versionen.",
    });
    expect(second.statusCode).toBe(200);
    expect(
      second.json<{ template: PartyTemplateVersion }>().template.version,
    ).toBe(2);

    const firstExport = await app.inject(
      `${contentEndpoint}/templates/vinterklassiker/versions/1/export`,
    );
    expect(firstExport.statusCode).toBe(200);
    const exported = firstExport.json<PartyTemplateVersion>();
    expect(exported.description).toBe(input.description);
    expect(exported.marketRules).toEqual(input.marketRules);
    expect([...collectKeys(exported)].sort()).toEqual(
      [
        "alliance",
        "content",
        "description",
        "dividendsEnabled",
        "duel",
        "eighth",
        "fifth",
        "first",
        "floor",
        "fourth",
        "general_meeting",
        "id",
        "impacts",
        "initialCash",
        "insider",
        "initialQuote",
        "last",
        "lastPlacePenalty",
        "marketRules",
        "maxImpactBps",
        "maxMissionsPerPlayer",
        "optionalEvents",
        "minImpactBps",
        "missionPacks",
        "mission_approved",
        "mission_exposed",
        "missions",
        "name",
        "ninth",
        "packId",
        "personal_record",
        "press_conference",
        "second",
        "settings",
        "seventh",
        "sixth",
        "templateId",
        "tenth",
        "third",
        "version",
      ].sort(),
    );
    expect(firstExport.body).not.toMatch(/participant|session|joinCode/);
    expect(firstExport.body).not.toContain(host.token);

    const invalidInputs = [
      templateInput({
        marketRules: {
          ...input.marketRules,
          floor: input.marketRules.initialQuote + 1,
        },
      }),
      templateInput({
        marketRules: { ...input.marketRules, minImpactBps: 100 },
      }),
      templateInput({
        marketRules: { ...input.marketRules, maxImpactBps: -1 },
      }),
      templateInput({
        marketRules: {
          ...input.marketRules,
          maxImpactBps: 2_000,
          impacts: { ...input.marketRules.impacts, first: 2_001 },
        },
      }),
      templateInput({
        settings: { missionPacks: [{ packId: "klassisk", version: 2 }] },
      }),
      templateInput({
        missionPacks: [
          {
            ...validateMissionPackExport(fixturePack),
            version: 1,
            missions: [
              { ...DEFAULT_MISSION_PACK.missions[0], state: "approved" },
            ],
          },
        ],
      }),
      { ...input, partyId: "party" },
      { ...input, templateId: "Invalid Id" },
    ];
    for (const payload of invalidInputs) {
      const response = await contentPost(
        "/templates/preview",
        host.token,
        payload,
      );
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: "invalid_content" });
    }

    const importedPack = {
      packId: "importerat",
      version: 1,
      name: "Importerat paket",
      missions: [
        {
          id: "importerat-uppdrag",
          content: "Föreslå en gemensam applåd för en frivillig gäst.",
        },
      ],
    };
    const importable = {
      templateId: "importerad-mall",
      version: 3,
      name: "Importerad mall",
      description: "Säker export och import.",
      marketRules: input.marketRules,
      settings: {
        missionPacks: [{ packId: "importerat", version: 1 }],
      },
      missionPacks: [importedPack],
    };
    const importPreview = await contentPost(
      "/templates/import/preview",
      host.token,
      importable,
    );
    expect(importPreview.statusCode).toBe(200);
    const imported = await contentPost(
      "/templates/import",
      host.token,
      importable,
    );
    expect(imported.statusCode).toBe(200);
    expect(
      imported.json<{ template: PartyTemplateVersion }>().template,
    ).toEqual(importable);
    expect(
      (await contentPost("/templates/import", host.token, importable)).json<{
        template: PartyTemplateVersion;
      }>().template,
    ).toEqual(importable);
    expect(
      (
        await contentPost("/templates/import", host.token, {
          ...importable,
          name: "Krock",
        })
      ).statusCode,
    ).toBe(409);

    const malformedImports = [
      { ...importable, version: 4, partyId: "party" },
      {
        ...importable,
        version: 4,
        missionPacks: [{ ...importedPack, version: 2, state: "approved" }],
      },
      { ...importable, version: 4, settings: { missionPacks: [] } },
    ];
    for (const payload of malformedImports) {
      expect(
        (await contentPost("/templates/import/preview", host.token, payload))
          .statusCode,
      ).toBe(400);
    }
    expect(
      (
        await contentPost("/templates/import", host.token, {
          ...importable,
          templateId: "krock-paket",
          version: 1,
          settings: { missionPacks: [{ packId: "klassisk", version: 1 }] },
          missionPacks: [
            {
              ...validateMissionPackExport(fixturePack),
              name: "Annan klassisk",
            },
          ],
        })
      ).statusCode,
    ).toBe(409);
  });

  it("initializes a new party from a template without mutating locked active market rules", async () => {
    const host = await hostParty();
    const input = templateInput();
    expect(
      (await contentPost("/templates", host.token, input)).statusCode,
    ).toBe(200);

    const created = await createParty("Mallbörsen", {
      templateId: input.templateId,
      templateVersion: 1,
    });
    expect(created.statusCode).toBe(201);
    const templated = created.json<Host>();
    expect(templated.party.marketRules).toEqual(input.marketRules);
    expect(templated.settings).toEqual(input.settings);
    expect(templated.template).toEqual({
      templateId: input.templateId,
      version: 1,
    });
    const player = await joinParty(templated);
    expect(player.player.company.quote).toBe(input.marketRules.initialQuote);
    const startingCash = db
      .prepare(
        "SELECT delta FROM cash_entries WHERE party_id = ? AND participant_id = ? AND kind = 'starting_cash'",
      )
      .get(templated.party.id, player.player.id);
    expect(startingCash?.delta).toBe(input.marketRules.initialCash);

    const missionResponse = await app.inject({
      method: "POST",
      url: `${endpoint}/${templated.party.id}/missions/assign`,
      headers: auth(player.token),
    });
    expect(missionResponse.statusCode).toBe(200);
    expect(
      DEFAULT_MISSION_PACK.missions.map(({ content }) => content),
    ).toContain(missionResponse.json<PlayerMission>().content);

    const invalidTemplate = await createParty("Felbörsen", {
      templateId: input.templateId,
      templateVersion: 99,
    });
    expect(invalidTemplate.statusCode).toBe(400);
    expect(invalidTemplate.json()).toMatchObject({ error: "invalid_template" });

    const opened = await hostPost(templated, "market/status", {
      state: "open",
      idempotencyKey: "open-template-party",
    });
    expect(opened.statusCode).toBe(200);
    const before = db
      .prepare(
        `SELECT rules_json AS rulesJson, settings_json AS settingsJson,
           template_id AS templateId, template_version AS templateVersion
         FROM parties WHERE id = ?`,
      )
      .get(templated.party.id);
    const beforeSnapshot = (
      await app.inject({
        url: `${endpoint}/${templated.party.id}/snapshot/host`,
        headers: auth(templated.token),
      })
    ).json<HostSnapshot>();
    expect(beforeSnapshot.template).toEqual({
      templateId: input.templateId,
      version: 1,
    });

    const different = await contentPost("/templates", host.token, {
      ...input,
      templateId: "andra-mallen",
      marketRules: { ...input.marketRules, initialQuote: 20_000, floor: 250 },
    });
    expect(different.statusCode).toBe(200);

    const locked = await hostPost(templated, "apply-template", {
      templateId: "andra-mallen",
      templateVersion: 1,
    });
    expect(locked.statusCode).toBe(409);
    expect(locked.json()).toMatchObject({ error: "rules_locked" });
    const lockedSettings = await hostPost(templated, "settings", {
      missionPacks: [{ packId: "klassisk", version: 2 }],
    });
    expect(lockedSettings.statusCode).toBe(409);
    expect(lockedSettings.json()).toMatchObject({ error: "settings_locked" });

    expect(() =>
      db
        .prepare("UPDATE parties SET rules_json = ? WHERE id = ?")
        .run(
          JSON.stringify({ ...input.marketRules, initialQuote: 20_000 }),
          templated.party.id,
        ),
    ).toThrow(/locked/);
    expect(() =>
      db.prepare("UPDATE parties SET settings_json = ? WHERE id = ?").run(
        JSON.stringify({
          missionPacks: [{ packId: "klassisk", version: 2 }],
        }),
        templated.party.id,
      ),
    ).toThrow(/locked/);

    expect(
      db
        .prepare(
          `SELECT rules_json AS rulesJson, settings_json AS settingsJson,
             template_id AS templateId, template_version AS templateVersion
           FROM parties WHERE id = ?`,
        )
        .get(templated.party.id),
    ).toEqual(before);
    const afterSnapshot = (
      await app.inject({
        url: `${endpoint}/${templated.party.id}/snapshot/host`,
        headers: auth(templated.token),
      })
    ).json<HostSnapshot>();
    expect(afterSnapshot.party.marketRules).toEqual(
      beforeSnapshot.party.marketRules,
    );
    expect(afterSnapshot.settings).toEqual(beforeSnapshot.settings);
    expect(afterSnapshot.template).toEqual(beforeSnapshot.template);
  });

  it("applies templates and per-party mission settings in the lobby and leaves existing archives untouched", async () => {
    const host = await hostParty();
    const customPack = {
      packId: "egen-klassiker",
      version: 1,
      name: "Egen klassiker",
      missions: [
        {
          id: "egen-applaus",
          content:
            "Föreslå en gemensam applåd för kvällens värd, helt alkoholfritt.",
        },
      ],
    };
    const input = templateInput({
      templateId: "egen-mall",
      settings: { missionPacks: [{ packId: "egen-klassiker", version: 1 }] },
      missionPacks: [customPack],
    });
    expect(
      (await contentPost("/templates", host.token, input)).statusCode,
    ).toBe(200);

    const lobby = await hostParty("Lobbybörsen");
    const lobbyPlayer = await joinParty(lobby);
    expect(lobbyPlayer.player.company.quote).toBe(10_000);
    const applied = await hostPost(lobby, "apply-template", {
      templateId: "egen-mall",
      templateVersion: 1,
    });
    expect(applied.statusCode).toBe(200);
    const appliedHost = applied.json<Host>();
    expect(appliedHost.party.marketRules).toEqual(input.marketRules);
    expect(appliedHost.settings).toEqual(input.settings);
    expect(appliedHost.template).toEqual({
      templateId: "egen-mall",
      version: 1,
    });
    expect(
      db
        .prepare(
          "SELECT initial_quote AS initialQuote, quote FROM companies WHERE party_id = ? AND id = ?",
        )
        .get(lobby.party.id, lobbyPlayer.player.company.id),
    ).toEqual({
      initialQuote: input.marketRules.initialQuote,
      quote: input.marketRules.initialQuote,
    });
    expect(
      db
        .prepare(
          "SELECT quote FROM price_points WHERE party_id = ? AND company_id = ? AND revision = 0",
        )
        .get(lobby.party.id, lobbyPlayer.player.company.id)?.quote,
    ).toBe(input.marketRules.initialQuote);
    expect(
      db
        .prepare(
          "SELECT delta FROM cash_entries WHERE party_id = ? AND participant_id = ? AND kind = 'starting_cash'",
        )
        .get(lobby.party.id, lobbyPlayer.player.id)?.delta,
    ).toBe(input.marketRules.initialCash);

    expect(
      (await hostPost(lobby, "market/rules", input.marketRules)).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          url: `${endpoint}/${lobby.party.id}/snapshot/host`,
          headers: auth(lobby.token),
        })
      ).json<HostSnapshot>().template,
    ).toEqual({ templateId: "egen-mall", version: 1 });

    const editedRules = {
      ...input.marketRules,
      initialQuote: 16_000,
    };
    const editedRulesResponse = await hostPost(
      lobby,
      "market/rules",
      editedRules,
    );
    expect(editedRulesResponse.statusCode).toBe(200);
    expect(editedRulesResponse.json()).toEqual(editedRules);
    const storedAfterRulesEdit = db
      .prepare(
        `SELECT template_id AS templateId, template_version AS templateVersion,
           settings_json AS settingsJson
         FROM parties WHERE id = ?`,
      )
      .get(lobby.party.id) as {
      templateId: string | null;
      templateVersion: number | null;
      settingsJson: string;
    };
    expect(storedAfterRulesEdit.templateId).toBeNull();
    expect(storedAfterRulesEdit.templateVersion).toBeNull();
    expect(JSON.parse(storedAfterRulesEdit.settingsJson)).toEqual(
      input.settings,
    );
    const afterRulesSnapshot = (
      await app.inject({
        url: `${endpoint}/${lobby.party.id}/snapshot/host`,
        headers: auth(lobby.token),
      })
    ).json<HostSnapshot>();
    expect(afterRulesSnapshot.template).toBeNull();
    expect(afterRulesSnapshot.settings).toEqual(input.settings);
    expect(afterRulesSnapshot.party.marketRules).toEqual(editedRules);

    const mission = await app.inject({
      method: "POST",
      url: `${endpoint}/${lobby.party.id}/missions/assign`,
      headers: auth(lobbyPlayer.token),
    });
    expect(mission.json<PlayerMission>().content).toBe(
      customPack.missions[0]?.content,
    );
    const singleMission = mission.json<PlayerMission>();
    const swapped = await app.inject({
      method: "POST",
      url: `${endpoint}/${lobby.party.id}/missions/${singleMission.id}/swap`,
      headers: auth(lobbyPlayer.token),
    });
    expect(swapped.statusCode).toBe(200);
    expect(swapped.json<PlayerMission>().state).toBe("swapped");
    const rerolled = await app.inject({
      method: "POST",
      url: `${endpoint}/${lobby.party.id}/missions/assign`,
      headers: auth(lobbyPlayer.token),
    });
    expect(rerolled.statusCode).toBe(200);
    expect(rerolled.json<PlayerMission>().content).toBe(
      customPack.missions[0]?.content,
    );

    const defaultParty = await hostParty("Standardbörsen");
    const defaultPlayer = await joinParty(defaultParty);
    const defaultMission = await app.inject({
      method: "POST",
      url: `${endpoint}/${defaultParty.party.id}/missions/assign`,
      headers: auth(defaultPlayer.token),
    });
    expect(
      DEFAULT_MISSION_PACK.missions.map(({ content }) => content),
    ).toContain(defaultMission.json<PlayerMission>().content);

    expect(
      (await hostPost(lobby, "settings", { missionPacks: [] })).statusCode,
    ).toBe(400);
    expect(
      (
        await hostPost(lobby, "settings", {
          missionPacks: [{ packId: "saknas", version: 1 }],
        })
      ).statusCode,
    ).toBe(400);
    const savedSettings = await hostPost(lobby, "settings", {
      missionPacks: [{ packId: "klassisk", version: 1 }],
    });
    expect(savedSettings.statusCode).toBe(200);
    expect(savedSettings.json<Host>().settings).toEqual({
      missionPacks: [{ packId: "klassisk", version: 1 }],
    });

    const archived = await hostParty("Arkivbörsen");
    await joinParty(archived);
    expect(
      (
        await hostPost(archived, "market/status", {
          state: "open",
          idempotencyKey: "open-archive-party",
        })
      ).statusCode,
    ).toBe(200);
    const revision = (
      await app.inject(`${endpoint}/${archived.party.id}/public`)
    ).json<{ revision: number }>().revision;
    expect(
      (
        await hostPost(archived, "market/close", {
          expectedRevision: revision,
          idempotencyKey: "close-archive-party",
        })
      ).statusCode,
    ).toBe(200);
    const closedRevision = (
      await app.inject(`${endpoint}/${archived.party.id}/public`)
    ).json<{ revision: number }>().revision;
    expect(
      (
        await hostPost(archived, "archive", {
          expectedRevision: closedRevision,
          idempotencyKey: "archive-party",
        })
      ).statusCode,
    ).toBe(200);
    const archivedRow = db
      .prepare(
        `SELECT state, rules_json AS rulesJson, settings_json AS settingsJson,
           template_id AS templateId, template_version AS templateVersion,
           revision
         FROM parties WHERE id = ?`,
      )
      .get(archived.party.id);
    const archivedPublic = await app.inject(
      `${endpoint}/${archived.party.id}/public`,
    );

    const importedPack = await contentPost(
      "/mission-packs/import",
      host.token,
      {
        packId: "arkiv-paket",
        version: 1,
        name: "Arkivpaket",
        missions: [
          {
            id: "arkiv-uppdrag",
            content: "Berätta ett roligt minne om en frivillig vill.",
          },
        ],
      },
    );
    expect(importedPack.statusCode).toBe(200);
    const lockedArchive = await hostPost(archived, "apply-template", {
      templateId: "egen-mall",
      templateVersion: 1,
    });
    expect(lockedArchive.statusCode).toBe(409);
    expect(lockedArchive.json()).toMatchObject({ error: "rules_locked" });
    expect(
      db
        .prepare(
          `SELECT state, rules_json AS rulesJson, settings_json AS settingsJson,
             template_id AS templateId, template_version AS templateVersion,
             revision
           FROM parties WHERE id = ?`,
        )
        .get(archived.party.id),
    ).toEqual(archivedRow);
    expect(
      await app.inject(`${endpoint}/${archived.party.id}/public`),
    ).toMatchObject({ body: archivedPublic.body });
  });
});
