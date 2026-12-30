import type { MissionPackVersion } from "@nyarsborsen/shared";

export function missionPackKey(pack: { packId: string; version: number }) {
  return `${pack.packId}@${pack.version}`;
}

export function latestMissionPacks(packs: readonly MissionPackVersion[]) {
  const latest = new Map<string, MissionPackVersion>();
  for (const pack of packs) {
    const current = latest.get(pack.packId);
    if (!current || pack.version > current.version) {
      latest.set(pack.packId, pack);
    }
  }
  return [...latest.values()];
}

export function settingsPackChoices(
  packs: readonly MissionPackVersion[],
  selectedKeys: readonly string[],
) {
  const choices = new Map(
    latestMissionPacks(packs).map((pack) => [missionPackKey(pack), pack]),
  );
  for (const key of selectedKeys) {
    if (choices.has(key)) continue;
    const selected = packs.find((pack) => missionPackKey(pack) === key);
    if (selected) choices.set(key, selected);
  }
  return [...choices.values()].sort(
    (left, right) =>
      left.name.localeCompare(right.name, "sv-SE") ||
      right.version - left.version,
  );
}

function packIdForKey(
  packs: readonly MissionPackVersion[],
  key: string,
): string {
  const pack = packs.find((item) => missionPackKey(item) === key);
  return pack?.packId ?? key.split("@")[0] ?? key;
}

export function toggleSettingsPackSelection(
  selectedKeys: readonly string[],
  packs: readonly MissionPackVersion[],
  key: string,
  checked: boolean,
): string[] {
  if (!checked) return selectedKeys.filter((item) => item !== key);
  const packId = packIdForKey(packs, key);
  return [
    ...selectedKeys.filter((item) => packIdForKey(packs, item) !== packId),
    key,
  ];
}
