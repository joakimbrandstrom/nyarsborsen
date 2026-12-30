import {
  MARKET_IMPACT_KEYS,
  OPTIONAL_EVENT_TEMPLATES,
  OPTIONAL_EVENT_TYPES,
  type MarketImpact,
  type MarketRules,
  type MissionPackInput,
  type MissionPackVersion,
  type PartyTemplateInput,
  type PartyTemplateVersion,
} from "@nyarsborsen/shared";
import type { HostSnapshot } from "@nyarsborsen/shared/live";
import { useEffect, useRef, useState } from "react";
import "./host-content.css";

type ContentRequest = <Result>(
  path: string,
  payload?: unknown,
) => Promise<Result>;
type PartyRequest = <Result>(path: string, payload: unknown) => Promise<Result>;

interface HostContentProps {
  snapshot: HostSnapshot;
  enabled: boolean;
  request: PartyRequest;
  contentRequest: ContentRequest;
  refresh: () => void;
}

type MissionDraft = { id: string; content: string };
type PackDraft = { packId: string; name: string; missions: MissionDraft[] };

const impactLabels: Record<MarketImpact, string> = {
  first: "Förstaplats",
  second: "Andraplats",
  last: "Sistaplats",
  personal_record: "Personligt rekord",
  duel: "Duellvinst",
  mission_approved: "Godkänt uppdrag",
  mission_exposed: "Avslöjat uppdrag",
};

const units = new Intl.NumberFormat("sv-SE", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function packKey(pack: { packId: string; version: number }) {
  return `${pack.packId}@${pack.version}`;
}

function latestPacks(packs: MissionPackVersion[]) {
  const latest = new Map<string, MissionPackVersion>();
  for (const pack of packs) {
    const current = latest.get(pack.packId);
    if (!current || pack.version > current.version) {
      latest.set(pack.packId, pack);
    }
  }
  return [...latest.values()].sort((left, right) =>
    left.name.localeCompare(right.name, "sv-SE"),
  );
}

function readRules(form: FormData): MarketRules {
  const minor = (name: string) => Math.round(Number(form.get(name)) * 100);
  return {
    impacts: Object.fromEntries(
      MARKET_IMPACT_KEYS.map((key) => [key, minor(`templateImpact_${key}`)]),
    ) as MarketRules["impacts"],
    initialQuote: minor("templateInitialQuote"),
    initialCash: minor("templateInitialCash"),
    floor: minor("templateFloor"),
    minImpactBps: minor("templateMinImpactBps"),
    maxImpactBps: minor("templateMaxImpactBps"),
    lastPlacePenalty: form.has("templateLastPlacePenalty"),
    dividendsEnabled: form.has("templateDividendsEnabled"),
    optionalEvents: {
      insider: form.has("templateOptionalEvent:insider"),
      press_conference: form.has("templateOptionalEvent:press_conference"),
      duel: form.has("templateOptionalEvent:duel"),
      alliance: form.has("templateOptionalEvent:alliance"),
    },
  };
}

function RuleInputs({ rules }: { rules: MarketRules }) {
  return (
    <>
      <div className="host-grid">
        <label>
          Mallens startkurs (virtuella SEK)
          <input
            name="templateInitialQuote"
            type="number"
            required
            min="0.01"
            step="0.01"
            defaultValue={rules.initialQuote / 100}
          />
        </label>
        <label>
          Mallens startkassa (virtuella SEK)
          <input
            name="templateInitialCash"
            type="number"
            required
            min="0"
            step="0.01"
            defaultValue={rules.initialCash / 100}
          />
        </label>
        <label>
          Mallens kursgolv (virtuella SEK)
          <input
            name="templateFloor"
            type="number"
            required
            min="0.01"
            step="0.01"
            defaultValue={rules.floor / 100}
          />
        </label>
        <label>
          Mallens nedre gräns (procent)
          <input
            name="templateMinImpactBps"
            type="number"
            required
            min="-100"
            max="0"
            step="0.01"
            defaultValue={rules.minImpactBps / 100}
          />
        </label>
        <label>
          Mallens övre gräns (procent)
          <input
            name="templateMaxImpactBps"
            type="number"
            required
            min="0"
            max="100"
            step="0.01"
            defaultValue={rules.maxImpactBps / 100}
          />
        </label>
      </div>
      <fieldset>
        <legend>Mallens ändring per resultat (procent)</legend>
        <div className="host-grid">
          {MARKET_IMPACT_KEYS.map((key) => (
            <label key={key}>
              Mallens {impactLabels[key].toLowerCase()} (procent)
              <input
                name={`templateImpact_${key}`}
                type="number"
                required
                min="-100"
                max="100"
                step="0.01"
                defaultValue={rules.impacts[key] / 100}
              />
            </label>
          ))}
        </div>
        <label className="host-check">
          <input
            name="templateLastPlacePenalty"
            type="checkbox"
            defaultChecked={rules.lastPlacePenalty}
          />{" "}
          Använd sistaplatsavdrag i mallen
        </label>
        <label className="host-check">
          <input
            name="templateDividendsEnabled"
            type="checkbox"
            defaultChecked={rules.dividendsEnabled}
          />{" "}
          Mallens utdelningar (virtuella)
        </label>
      </fieldset>
      <fieldset>
        <legend>Mallens valfria evenemang (avstängda som standard)</legend>
        {OPTIONAL_EVENT_TYPES.map((type) => (
          <label key={type} className="host-check">
            <input
              name={`templateOptionalEvent:${type}`}
              type="checkbox"
              defaultChecked={rules.optionalEvents[type]}
            />{" "}
            Mallens evenemangsval: {type}
          </label>
        ))}
      </fieldset>
    </>
  );
}

function TemplatePreview({
  template,
}: {
  template: PartyTemplateInput | PartyTemplateVersion;
}) {
  return (
    <div className="host-confirm">
      <h3>Förhandsgranskning av mall</h3>
      <p>
        <strong>{template.name}</strong> ({template.templateId})
      </p>
      {template.description && <p>{template.description}</p>}
      <p>
        Startkurs {units.format(template.marketRules.initialQuote / 100)} ·
        Startkassa {units.format(template.marketRules.initialCash / 100)} ·
        Kursgolv {units.format(template.marketRules.floor / 100)} virtuella SEK
      </p>
      <p>
        Tillåten kursändring {template.marketRules.minImpactBps / 100} % till{" "}
        {template.marketRules.maxImpactBps / 100} %
      </p>
      <p>
        Utdelningar:{" "}
        {template.marketRules.dividendsEnabled ? "aktiverade" : "avstängda"}
      </p>
      <ul className="host-records">
        {MARKET_IMPACT_KEYS.filter(
          (key) => key !== "last" || template.marketRules.lastPlacePenalty,
        ).map((key) => (
          <li key={key}>
            {impactLabels[key]}{" "}
            {units.format(template.marketRules.impacts[key] / 100)} %
          </li>
        ))}
      </ul>
      <p>
        Valfria evenemang:{" "}
        {OPTIONAL_EVENT_TYPES.filter(
          (type) => template.marketRules.optionalEvents[type],
        ).length > 0
          ? OPTIONAL_EVENT_TYPES.filter(
              (type) => template.marketRules.optionalEvents[type],
            )
              .map((type) => OPTIONAL_EVENT_TEMPLATES[type].label)
              .join(", ")
          : "avstängda"}
      </p>
      {template.missionPacks.map((pack) => (
        <div key={packKey(pack)}>
          <p>
            <strong>
              {pack.name} ({pack.packId} v{pack.version})
            </strong>
          </p>
          <ul className="host-records">
            {pack.missions.map((mission) => (
              <li key={mission.id}>{mission.content}</li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function HostContent({
  snapshot,
  enabled,
  request,
  contentRequest,
  refresh,
}: HostContentProps) {
  const { party } = snapshot;
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const [packs, setPacks] = useState<MissionPackVersion[]>([]);
  const [templates, setTemplates] = useState<PartyTemplateVersion[]>([]);
  const [packDraft, setPackDraft] = useState<PackDraft>({
    packId: "",
    name: "",
    missions: [{ id: "", content: "" }],
  });
  const [packPreview, setPackPreview] = useState<MissionPackInput>();
  const [templatePreview, setTemplatePreview] = useState<
    PartyTemplateInput | PartyTemplateVersion
  >();
  const [templateFormKey, setTemplateFormKey] = useState(0);
  const [templateMeta, setTemplateMeta] = useState({
    templateId: "",
    name: "",
    description: "",
    rules: party.marketRules,
  });
  const [templatePackKeys, setTemplatePackKeys] = useState<string[]>(() =>
    snapshot.settings.missionPacks.map(packKey),
  );
  const [settingsSelection, setSettingsSelection] = useState<string[]>(() =>
    snapshot.settings.missionPacks.map(packKey),
  );
  const [importKind, setImportKind] = useState<"template" | "mission-pack">(
    "mission-pack",
  );
  const [importText, setImportText] = useState("");
  const [importPreview, setImportPreview] = useState<string>();

  async function loadCatalog() {
    const [packResult, templateResult] = await Promise.all([
      contentRequest<{ packs: MissionPackVersion[] }>("mission-packs"),
      contentRequest<{ templates: PartyTemplateVersion[] }>("templates"),
    ]);
    setPacks(packResult.packs);
    setTemplates(templateResult.templates);
  }

  useEffect(() => {
    void loadCatalog().catch(() => {
      setFeedback({
        text: "Katalogen för mallar och uppdrag kunde inte läsas.",
        error: true,
      });
    });
    // The catalog is reusable content; load it when the host panel opens.
  }, []);

  const settingsKey = JSON.stringify(snapshot.settings);
  useEffect(() => {
    setSettingsSelection(snapshot.settings.missionPacks.map(packKey));
  }, [settingsKey]);

  async function run(action: () => Promise<void>, success?: string) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      await action();
      if (success) setFeedback({ text: success, error: false });
    } catch (error) {
      setFeedback({
        error: true,
        text:
          error instanceof Error
            ? error.message
            : "Åtgärden kunde inte genomföras.",
      });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function buildPackInput(): MissionPackInput {
    return {
      packId: packDraft.packId.trim(),
      name: packDraft.name.trim(),
      missions: packDraft.missions
        .map((mission) => ({
          id: mission.id.trim(),
          content: mission.content.trim(),
        }))
        .filter((mission) => mission.id || mission.content),
    };
  }

  function buildTemplateInput(form: FormData): PartyTemplateInput {
    const selected = templatePackKeys.map((key) =>
      packs.find((pack) => packKey(pack) === key),
    );
    if (selected.length === 0 || selected.some((pack) => !pack)) {
      throw new Error("Välj minst ett giltigt uppdragspaket.");
    }
    const missionPacks = selected as MissionPackVersion[];
    return {
      templateId: templateMeta.templateId.trim(),
      name: templateMeta.name.trim(),
      description: templateMeta.description.trim(),
      marketRules: readRules(form),
      settings: {
        missionPacks: missionPacks.map(({ packId, version }) => ({
          packId,
          version,
        })),
      },
      missionPacks,
    };
  }

  async function downloadContent(path: string, filename: string) {
    const data = await contentRequest<unknown>(path);
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function editPack(pack: MissionPackVersion) {
    setPackDraft({
      packId: pack.packId,
      name: pack.name,
      missions: pack.missions.map((mission) => ({ ...mission })),
    });
    setPackPreview(undefined);
  }

  function editTemplate(template: PartyTemplateVersion) {
    setTemplateMeta({
      templateId: template.templateId,
      name: template.name,
      description: template.description,
      rules: template.marketRules,
    });
    setTemplatePackKeys(
      template.settings.missionPacks.map((ref) => packKey(ref)),
    );
    setTemplateFormKey((value) => value + 1);
    setTemplatePreview(undefined);
  }

  function newTemplate() {
    setTemplateMeta({
      templateId: "",
      name: "",
      description: "",
      rules: party.marketRules,
    });
    setTemplatePackKeys(settingsSelection);
    setTemplateFormKey((value) => value + 1);
    setTemplatePreview(undefined);
  }

  function parseImported() {
    try {
      return JSON.parse(importText) as unknown;
    } catch {
      throw new Error("Importerad data är inte giltig JSON.");
    }
  }

  function contentPath(kind: typeof importKind, suffix: string) {
    return `${kind === "template" ? "templates" : "mission-packs"}/${suffix}`;
  }

  const packForm = useRef<HTMLFormElement>(null);
  const templateForm = useRef<HTMLFormElement>(null);
  const latest = latestPacks(packs);
  const packChoices = packs;

  return (
    <section className="lobby-panel host-content-panel">
      <h2>Mallar och uppdrag</h2>
      {!enabled && (
        <p>Väntar på anslutning för att kunna ändra mallar och uppdrag.</p>
      )}
      {feedback && (
        <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>
      )}

      <h3>Sällskapets inställningar</h3>
      {snapshot.template && (
        <p>
          Mall: {snapshot.template.templateId} v{snapshot.template.version}
        </p>
      )}
      <fieldset disabled={busy || party.state !== "lobby"}>
        <legend>Uppdragspaket för det här sällskapet</legend>
        {latest.map((pack) => {
          const key = packKey(pack);
          return (
            <label className="host-check" key={key}>
              <input
                type="checkbox"
                checked={settingsSelection.includes(key)}
                onChange={(event) =>
                  setSettingsSelection((current) =>
                    event.currentTarget.checked
                      ? [...current, key]
                      : current.filter((item) => item !== key),
                  )
                }
              />{" "}
              {pack.name} ({pack.packId} v{pack.version})
            </label>
          );
        })}
      </fieldset>
      {party.state !== "lobby" && (
        <p>Inställningarna låses när handeln öppnar.</p>
      )}
      <div className="lobby-actions">
        <button
          type="button"
          disabled={!enabled || busy || party.state !== "lobby"}
          onClick={() =>
            void run(async () => {
              const missionPacks = settingsSelection.flatMap((key) => {
                const pack = packs.find((item) => packKey(item) === key);
                return pack
                  ? [{ packId: pack.packId, version: pack.version }]
                  : [];
              });
              await request("settings", { missionPacks });
              refresh();
            }, "Inställningarna sparades.")
          }
        >
          Spara sällskapets inställningar
        </button>
      </div>

      <h3>Uppdragspaket</h3>
      <ul className="host-records">
        {packChoices.map((pack) => (
          <li key={packKey(pack)}>
            <span>
              {pack.name} ({pack.packId} v{pack.version}) ·{" "}
              {pack.missions.length} uppdrag
            </span>
            <div className="lobby-actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => editPack(pack)}
              >
                Redigera
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(() =>
                    downloadContent(
                      `mission-packs/${pack.packId}/versions/${pack.version}/export`,
                      `uppdragspaket-${pack.packId}-v${pack.version}.json`,
                    ),
                  )
                }
              >
                Exportera
              </button>
            </div>
          </li>
        ))}
      </ul>

      <details open>
        <summary>Redigera uppdragspaket</summary>
        <form
          ref={packForm}
          className="lobby-form"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              const { pack } = await contentRequest<{ pack: MissionPackInput }>(
                "mission-packs/preview",
                buildPackInput(),
              );
              setPackPreview(pack);
            }, "Paketet är giltigt.");
          }}
        >
          <label>
            Paketets id (gemener, bindestreck)
            <input
              value={packDraft.packId}
              onChange={(event) =>
                setPackDraft((current) => ({
                  ...current,
                  packId: event.currentTarget.value,
                }))
              }
              required
              maxLength={40}
            />
          </label>
          <label>
            Paketets namn
            <input
              value={packDraft.name}
              onChange={(event) =>
                setPackDraft((current) => ({
                  ...current,
                  name: event.currentTarget.value,
                }))
              }
              required
              maxLength={80}
            />
          </label>
          <fieldset>
            <legend>Uppdrag</legend>
            {packDraft.missions.map((mission, index) => (
              <div className="host-mission-edit" key={index}>
                <label>
                  Id
                  <input
                    value={mission.id}
                    onChange={(event) =>
                      setPackDraft((current) => ({
                        ...current,
                        missions: current.missions.map((item, itemIndex) =>
                          itemIndex === index
                            ? { ...item, id: event.currentTarget.value }
                            : item,
                        ),
                      }))
                    }
                    required
                    maxLength={40}
                  />
                </label>
                <label>
                  Text
                  <input
                    value={mission.content}
                    onChange={(event) =>
                      setPackDraft((current) => ({
                        ...current,
                        missions: current.missions.map((item, itemIndex) =>
                          itemIndex === index
                            ? { ...item, content: event.currentTarget.value }
                            : item,
                        ),
                      }))
                    }
                    required
                    maxLength={500}
                  />
                </label>
                <button
                  type="button"
                  disabled={busy || packDraft.missions.length <= 1}
                  onClick={() =>
                    setPackDraft((current) => ({
                      ...current,
                      missions: current.missions.filter(
                        (_, itemIndex) => itemIndex !== index,
                      ),
                    }))
                  }
                >
                  Ta bort
                </button>
              </div>
            ))}
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                setPackDraft((current) => ({
                  ...current,
                  missions: [...current.missions, { id: "", content: "" }],
                }))
              }
            >
              Lägg till uppdrag
            </button>
          </fieldset>
          <div className="lobby-actions">
            <button type="submit" disabled={!enabled || busy}>
              Förhandsgranska paket
            </button>
            <button
              type="button"
              disabled={!enabled || busy}
              onClick={() =>
                void run(async () => {
                  if (!packForm.current) return;
                  const { pack } = await contentRequest<{
                    pack: MissionPackVersion;
                  }>("mission-packs", buildPackInput());
                  setPackPreview(pack);
                  await loadCatalog();
                }, "Ny version av uppdragspaketet sparades.")
              }
            >
              Spara som ny version
            </button>
          </div>
        </form>
        {packPreview && (
          <div className="host-confirm">
            <h3>Förhandsgranskning av uppdragspaket</h3>
            <p>
              <strong>{packPreview.name}</strong> ({packPreview.packId})
            </p>
            <ul className="host-records">
              {packPreview.missions.map((mission) => (
                <li key={mission.id}>
                  {mission.id}: {mission.content}
                </li>
              ))}
            </ul>
          </div>
        )}
      </details>

      <h3>Mallar</h3>
      {templates.length === 0 ? (
        <p>Inga mallar finns ännu.</p>
      ) : (
        <ul className="host-records">
          {templates.map((template) => (
            <li
              key={packKey({
                packId: template.templateId,
                version: template.version,
              })}
            >
              <span>
                <strong>{template.name}</strong> ({template.templateId} v
                {template.version}) · {template.missionPacks.length} paket
              </span>
              <div className="lobby-actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => editTemplate(template)}
                >
                  Redigera
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(() =>
                      downloadContent(
                        `templates/${template.templateId}/versions/${template.version}/export`,
                        `mall-${template.templateId}-v${template.version}.json`,
                      ),
                    )
                  }
                >
                  Exportera
                </button>
                <button
                  type="button"
                  disabled={!enabled || busy || party.state !== "lobby"}
                  onClick={() =>
                    void run(async () => {
                      await request("apply-template", {
                        templateId: template.templateId,
                        templateVersion: template.version,
                      });
                      refresh();
                    }, "Mallen användes på sällskapet.")
                  }
                >
                  Använd på sällskapet
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {party.state !== "lobby" && (
        <p>Mallar kan bara användas innan handeln öppnar.</p>
      )}

      <details>
        <summary>Redigera mall</summary>
        <form
          key={templateFormKey}
          ref={templateForm}
          className="lobby-form"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              const { template } = await contentRequest<{
                template: PartyTemplateInput;
              }>(
                "templates/preview",
                buildTemplateInput(new FormData(event.currentTarget)),
              );
              setTemplatePreview(template);
            }, "Mallen är giltig.");
          }}
        >
          <label>
            Mallens id (gemener, bindestreck)
            <input
              value={templateMeta.templateId}
              onChange={(event) =>
                setTemplateMeta((current) => ({
                  ...current,
                  templateId: event.currentTarget.value,
                }))
              }
              required
              maxLength={40}
            />
          </label>
          <label>
            Mallens namn
            <input
              value={templateMeta.name}
              onChange={(event) =>
                setTemplateMeta((current) => ({
                  ...current,
                  name: event.currentTarget.value,
                }))
              }
              required
              maxLength={80}
            />
          </label>
          <label>
            Beskrivning
            <input
              value={templateMeta.description}
              onChange={(event) =>
                setTemplateMeta((current) => ({
                  ...current,
                  description: event.currentTarget.value,
                }))
              }
              maxLength={240}
            />
          </label>
          <fieldset>
            <legend>Uppdragspaket i mallen</legend>
            {packChoices.map((pack) => {
              const key = packKey(pack);
              return (
                <label className="host-check" key={key}>
                  <input
                    type="checkbox"
                    checked={templatePackKeys.includes(key)}
                    onChange={(event) =>
                      setTemplatePackKeys((current) =>
                        event.currentTarget.checked
                          ? [...current, key]
                          : current.filter((item) => item !== key),
                      )
                    }
                  />{" "}
                  {pack.name} ({pack.packId} v{pack.version})
                </label>
              );
            })}
          </fieldset>
          <RuleInputs rules={templateMeta.rules} />
          <div className="lobby-actions">
            <button type="submit" disabled={!enabled || busy}>
              Förhandsgranska mall
            </button>
            <button
              type="button"
              disabled={!enabled || busy}
              onClick={() =>
                void run(async () => {
                  if (!templateForm.current) return;
                  const { template } = await contentRequest<{
                    template: PartyTemplateVersion;
                  }>(
                    "templates",
                    buildTemplateInput(new FormData(templateForm.current)),
                  );
                  setTemplatePreview(template);
                  await loadCatalog();
                }, "Ny mallversion sparades.")
              }
            >
              Spara som ny version
            </button>
            <button type="button" disabled={busy} onClick={newTemplate}>
              Ny mall
            </button>
          </div>
        </form>
        {templatePreview && <TemplatePreview template={templatePreview} />}
      </details>

      <details>
        <summary>Importera och exportera</summary>
        <div className="lobby-form">
          <label>
            Typ av innehåll
            <select
              value={importKind}
              onChange={(event) =>
                setImportKind(event.currentTarget.value as typeof importKind)
              }
            >
              <option value="mission-pack">Uppdragspaket</option>
              <option value="template">Mall</option>
            </select>
          </label>
          <label>
            JSON-fil
            <input
              type="file"
              accept="application/json,.json"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) void file.text().then(setImportText);
              }}
            />
          </label>
          <label>
            Importerad JSON
            <textarea
              value={importText}
              onChange={(event) => setImportText(event.currentTarget.value)}
              rows={8}
              spellCheck={false}
            />
          </label>
          <div className="lobby-actions">
            <button
              type="button"
              disabled={!enabled || busy || !importText.trim()}
              onClick={() =>
                void run(async () => {
                  const preview = await contentRequest<unknown>(
                    contentPath(importKind, "import/preview"),
                    parseImported(),
                  );
                  setImportPreview(JSON.stringify(preview, null, 2));
                }, "Importerad data är giltig.")
              }
            >
              Förhandsgranska import
            </button>
            <button
              type="button"
              disabled={!enabled || busy || !importText.trim()}
              onClick={() =>
                void run(async () => {
                  await contentRequest(
                    contentPath(importKind, "import"),
                    parseImported(),
                  );
                  setImportPreview(undefined);
                  setImportText("");
                  await loadCatalog();
                }, "Importen slutfördes.")
              }
            >
              Importera
            </button>
          </div>
          {importPreview && (
            <pre className="host-import-preview">{importPreview}</pre>
          )}
        </div>
      </details>
    </section>
  );
}
