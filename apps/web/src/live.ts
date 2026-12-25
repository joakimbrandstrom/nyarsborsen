import type {
  HostSnapshot,
  PlayerSnapshot,
  PublicSnapshot,
} from "@nyarsborsen/shared/live";
import { useEffect, useRef, useState } from "react";

interface Snapshots {
  public: PublicSnapshot;
  player: PlayerSnapshot;
  host: HostSnapshot;
}

export type LivePhase =
  "connecting" | "connected" | "reconnecting" | "unavailable";

interface LiveState<Snapshot> {
  scope: string;
  phase: LivePhase;
  snapshot?: Snapshot;
  error?: string;
}

const firstRetryMs = 1000;
const maxRetryMs = 8000;
const snapshotTimeoutMs = 10000;

function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function useLiveSnapshot<Role extends keyof Snapshots>(
  partyId: string | null,
  role: Role,
  token?: string,
) {
  type Snapshot = Snapshots[Role];
  const scope = JSON.stringify([partyId, role, token]);
  const [state, setState] = useState<LiveState<Snapshot>>();
  const refreshRef = useRef<{ scope: string; run: () => void }>(null);

  useEffect(() => {
    if (!partyId || (role !== "public" && !token)) return;

    const endpoint = `/api/parties/${encodeURIComponent(partyId)}`;
    const controller = new AbortController();
    const headers =
      token && role !== "public"
        ? { Authorization: `Bearer ${token}` }
        : undefined;
    let stream: EventSource | undefined;
    let streamOpen = false;
    let interrupted = false;
    let streamRetry: number | undefined;
    let snapshotRetry: number | undefined;
    let streamDelay = firstRetryMs;
    let snapshotDelay = firstRetryMs;
    let displayedRevision = -1;
    let announcedRevision = -1;
    let loading = false;
    let refreshRequested = false;

    setState({ scope, phase: "connecting" });

    function update(patch: Partial<Omit<LiveState<Snapshot>, "scope">>) {
      setState((current) =>
        !controller.signal.aborted && current?.scope === scope
          ? { ...current, ...patch }
          : current,
      );
    }

    function close() {
      controller.abort();
      stream?.close();
      window.clearTimeout(streamRetry);
      window.clearTimeout(snapshotRetry);
    }

    function retrySnapshot() {
      if (controller.signal.aborted || snapshotRetry !== undefined) return;
      interrupted = true;
      update({ phase: "reconnecting" });
      snapshotRetry = window.setTimeout(() => {
        snapshotRetry = undefined;
        void readSnapshot();
      }, snapshotDelay);
      snapshotDelay = Math.min(snapshotDelay * 2, maxRetryMs);
    }

    async function readSnapshot() {
      if (loading || controller.signal.aborted || snapshotRetry !== undefined)
        return;
      refreshRequested = false;
      loading = true;
      try {
        const response = await fetch(`${endpoint}/snapshot/${role}`, {
          headers,
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(snapshotTimeoutMs),
          ]),
          cache: "no-store",
        });
        if (
          response.status === 401 ||
          response.status === 403 ||
          response.status === 404
        ) {
          const error =
            response.status === 404
              ? "Sällskapet finns inte."
              : "Sessionen har upphört. Öppna sällskapet igen.";
          if (!controller.signal.aborted) {
            setState({ scope, phase: "unavailable", error });
            close();
          }
          return;
        }
        if (!response.ok) throw new Error("Snapshot request failed");

        const snapshot = (await response.json()) as Snapshot;
        const revision = snapshot?.party?.revision;
        if (
          snapshot?.party?.id !== partyId ||
          !isRevision(revision) ||
          revision < Math.max(displayedRevision, announcedRevision)
        ) {
          retrySnapshot();
          return;
        }

        const phase = streamOpen
          ? "connected"
          : interrupted
            ? "reconnecting"
            : "connecting";
        snapshotDelay = firstRetryMs;
        if (revision > displayedRevision) {
          displayedRevision = revision;
          update({ phase, snapshot });
        } else {
          update({ phase });
        }
      } catch {
        retrySnapshot();
      } finally {
        loading = false;
        if (refreshRequested) void readSnapshot();
      }
    }

    function refresh() {
      window.clearTimeout(snapshotRetry);
      snapshotRetry = undefined;
      refreshRequested = true;
      void readSnapshot();
    }

    function connect() {
      if (controller.signal.aborted) return;
      const source = new EventSource(`${endpoint}/events`);
      stream = source;

      source.onopen = () => {
        streamOpen = true;
        streamDelay = firstRetryMs;
        refresh();
      };

      source.addEventListener("revision", (event: MessageEvent<string>) => {
        let revision: unknown;
        try {
          const message = JSON.parse(event.data) as {
            revision?: unknown;
          } | null;
          revision = message?.revision;
        } catch {
          return;
        }
        if (!isRevision(revision) || revision <= announcedRevision) return;
        announcedRevision = revision;
        if (revision > displayedRevision) void readSnapshot();
      });

      source.onerror = () => {
        if (controller.signal.aborted) return;
        streamOpen = false;
        interrupted = true;
        update({ phase: "reconnecting" });
        // Network errors normally reconnect through EventSource. Retry a closed
        // stream too, since an upstream server may temporarily return an error.
        if (source.readyState === EventSource.CLOSED) {
          streamRetry = window.setTimeout(connect, streamDelay);
          streamDelay = Math.min(streamDelay * 2, maxRetryMs);
        }
      };
    }

    refreshRef.current = { scope, run: refresh };
    connect();
    void readSnapshot();

    return () => {
      close();
      if (refreshRef.current?.scope === scope) refreshRef.current = null;
    };
  }, [partyId, role, scope, token]);

  const current = state?.scope === scope ? state : undefined;
  return {
    snapshot: current?.snapshot,
    phase: current?.phase ?? "connecting",
    error: current?.error,
    refresh: () => {
      if (refreshRef.current?.scope === scope) refreshRef.current.run();
    },
  };
}
