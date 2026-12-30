import { useRef, useState } from "react";

export function commandKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export type CommandFeedback = { text: string; error: boolean };

export function useCommand({
  enabled = true,
  refresh,
  refreshOnError = false,
}: {
  enabled?: boolean;
  refresh?: () => void;
  refreshOnError?: boolean;
} = {}) {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<CommandFeedback>();

  async function runAction(action: () => Promise<void>, success?: string) {
    if (!enabled || running.current) return;
    running.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      await action();
      if (success !== undefined) setFeedback({ text: success, error: false });
      refresh?.();
    } catch (error) {
      setFeedback({
        text:
          error instanceof Error
            ? error.message
            : "Åtgärden kunde inte genomföras.",
        error: true,
      });
      if (refreshOnError) refresh?.();
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return { busy, feedback, setFeedback, runAction };
}
