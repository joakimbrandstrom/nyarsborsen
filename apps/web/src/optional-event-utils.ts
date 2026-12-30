import {
  OPTIONAL_EVENT_TEMPLATES,
  type OptionalEventState,
  type OptionalEventType,
} from "@nyarsborsen/shared";

export function optionalEventTypeLabel(type: OptionalEventType): string {
  return OPTIONAL_EVENT_TEMPLATES[type].label;
}

export function optionalEventStateLabel(
  state: OptionalEventState,
  type: OptionalEventType,
): string {
  switch (state) {
    case "active":
      return type === "press_conference" ? "Pågår" : "Aktivt";
    case "settled":
      return "Avslutat";
    case "cancelled":
      return "Avbrutet";
    case "skipped":
      return "Överhoppat";
  }
}

export function remainingSeconds(endsAt: string | null, nowMs: number): number {
  if (!endsAt) return 0;
  const end = Date.parse(endsAt);
  if (!Number.isFinite(end)) return 0;
  return Math.max(0, Math.ceil((end - nowMs) / 1_000));
}

export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
