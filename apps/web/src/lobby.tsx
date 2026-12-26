import type { MarketNews } from "@nyarsborsen/shared/live";
import type {
  LobbyHost,
  LobbyPlayer,
  PublicParty,
} from "@nyarsborsen/shared/lobby";
import { useState, type FormEvent } from "react";
import { HostControls } from "./host-controls.js";
import { HostMissions } from "./host-missions.js";
import { useLiveSnapshot, type LivePhase } from "./live.js";
import { PlayerMarket } from "./player-market.js";
import { PlayerMissionsPanel } from "./player-missions.js";

type Role = "host" | "player";
type Session = { partyId: string; joinCode: string; token: string };
const parties = "/api/parties";

function partyPath(partyId: string, suffix: string): string {
  return `${parties}/${encodeURIComponent(partyId)}/${suffix}`;
}

async function request<T>(
  path: string,
  body?: unknown,
  token?: string,
): Promise<T> {
  const headers = new Headers();
  if (body !== undefined) headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);

  let response: Response;
  try {
    response = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
      headers,
    });
  } catch {
    throw new Error("Börsen går inte att nå. Försök igen.");
  }

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.message ?? "Begäran kunde inte slutföras.");
  }
  return data as T;
}

function forSession(session: Session) {
  return <T,>(path: string, payload: unknown) =>
    request<T>(partyPath(session.partyId, path), payload, session.token);
}

function readSession(role: Role, code: string): Session | null {
  try {
    const saved = JSON.parse(
      localStorage.getItem(`nyarsborsen.${role}`) ?? "null",
    );
    if (
      saved &&
      typeof saved.partyId === "string" &&
      typeof saved.joinCode === "string" &&
      typeof saved.token === "string" &&
      (!code || saved.joinCode === code)
    ) {
      return saved as Session;
    }
  } catch {
    // The browser may block persistent storage.
  }
  return null;
}

function useSession<T extends { party: PublicParty }>(role: Role, code = "") {
  const [session, setSession] = useState(() => readSession(role, code));
  const [seed, setSeed] = useState<T>();
  const [message, setMessage] = useState("");

  function accept(response: T, token: string) {
    const active = {
      partyId: response.party.id,
      joinCode: response.party.joinCode,
      token,
    };
    try {
      localStorage.setItem(`nyarsborsen.${role}`, JSON.stringify(active));
    } catch {
      // The session still works until the user reloads.
    }
    setSeed(response);
    setSession(active);
  }

  function forget() {
    try {
      localStorage.removeItem(`nyarsborsen.${role}`);
    } catch {
      // The active session can still be cleared from this page.
    }
    setSession(null);
    setSeed(undefined);
    setMessage("");
  }

  return { session, seed, message, setMessage, accept, forget };
}

const marketLabels: Record<PublicParty["state"], string> = {
  lobby: "Börsen väntar på öppning",
  open: "Handeln är öppen",
  halted: "Handeln är pausad",
  closed: "Handeln är stängd",
  archived: "Börsen är arkiverad",
};

const quoteFormatter = new Intl.NumberFormat("sv-SE", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function showQuote(quote: number): string {
  return `${quoteFormatter.format(quote / 100)} virtuella SEK`;
}

function ConnectionStatus({
  phase,
  error,
}: {
  phase: LivePhase;
  error?: string;
}) {
  if (error) return <p role="alert">{error}</p>;
  const labels: Record<LivePhase, string> = {
    connecting: "Ansluter till börsen…",
    connected: "Direktansluten",
    reconnecting: "Återansluter till börsen…",
    unavailable: "Börsen är inte tillgänglig.",
  };
  return <p role="status">{labels[phase]}</p>;
}

function MarketNewsFeed({ news }: { news: MarketNews[] }) {
  if (!news.length) return null;
  return (
    <section className="lobby-panel">
      <h2>Börsnyheter</h2>
      <ul>
        {news.slice(0, 5).map((item) => (
          <li key={item.id}>{item.reason}</li>
        ))}
      </ul>
    </section>
  );
}

function JoinDetails({ party }: { party: PublicParty }) {
  return (
    <section className="lobby-panel">
      <h2>Gå med i {party.name}</h2>
      <img
        className="join-qr"
        src={partyPath(party.id, "join-qr")}
        width={224}
        height={224}
        alt="Skanna QR-koden för att gå med i sällskapet"
      />
      <p>
        Spelkod <strong className="join-code">{party.joinCode}</strong>
      </p>
      <a href={party.joinUrl}>{party.joinUrl}</a>
    </section>
  );
}

export function HostLobby() {
  const { session, seed, message, setMessage, accept, forget } =
    useSession<LobbyHost>("host");
  const live = useLiveSnapshot(
    session?.partyId ?? null,
    "host",
    session?.token,
  );
  const data =
    live.phase === "unavailable" ? undefined : (live.snapshot ?? seed);
  const [recover, setRecover] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setMessage("");
    setBusy(true);
    try {
      const { token, ...snapshot } = await request<
        LobbyHost & { token: string }
      >(recover ? `${parties}/host-session` : parties, fields);
      accept(snapshot, token);
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function updateRoster(locked: boolean) {
    if (!session) return;
    setMessage("");
    setBusy(true);
    try {
      await request<LobbyHost>(
        partyPath(session.partyId, "roster"),
        { locked },
        session.token,
      );
      live.refresh();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (data) {
    const { party, participants } = data;
    const tvUrl = new URL("/tv", party.joinUrl);
    tvUrl.searchParams.set("party", party.id);
    return (
      <div className="lobby-stack">
        <JoinDetails party={party} />
        <a href={tvUrl.toString()}>Öppna sällskapets börstavla</a>
        <ConnectionStatus phase={live.phase} error={live.error} />
        <p>{marketLabels[party.state]}</p>
        <section className="lobby-panel">
          <h2>Deltagare</h2>
          <p>
            {party.rosterLocked ? "Anmälan är stängd." : "Anmälan är öppen."}
          </p>
          {participants.length > 0 ? (
            <ul>
              {participants.map((player) => (
                <li key={player.id}>
                  {player.name} · {player.companyName}
                </li>
              ))}
            </ul>
          ) : (
            <p>Inga deltagare ännu.</p>
          )}
          <div className="lobby-actions">
            <button type="button" disabled={busy} onClick={live.refresh}>
              Uppdatera deltagarlistan
            </button>
            {party.state === "lobby" && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void updateRoster(!party.rosterLocked)}
              >
                {party.rosterLocked ? "Öppna anmälan" : "Lås deltagarlistan"}
              </button>
            )}
          </div>
        </section>
        {live.snapshot && session && (
          <HostMissions
            key={session.partyId}
            snapshot={live.snapshot}
            enabled={live.phase === "connected"}
            refresh={live.refresh}
            request={forSession(session)}
          />
        )}
        {live.snapshot && session && (
          <HostControls
            key={session.partyId}
            snapshot={live.snapshot}
            enabled={live.phase === "connected"}
            refresh={live.refresh}
            request={forSession(session)}
          />
        )}
        {message && <p role="alert">{message}</p>}
        <button type="button" onClick={forget}>
          Byt sällskap
        </button>
      </div>
    );
  }

  if (session) {
    return (
      <section className="lobby-panel">
        <ConnectionStatus phase={live.phase} error={live.error} />
        <button type="button" onClick={forget}>
          Byt sällskap
        </button>
      </section>
    );
  }

  return (
    <section className="lobby-panel">
      <h2>{recover ? "Öppna befintligt sällskap" : "Skapa sällskap"}</h2>
      <form className="lobby-form" onSubmit={(event) => void submit(event)}>
        {recover ? (
          <label>
            Spelkod{" "}
            <input
              name="joinCode"
              required
              maxLength={6}
              autoCapitalize="characters"
            />
          </label>
        ) : (
          <>
            <label>
              Sällskapets namn <input name="name" required maxLength={80} />
            </label>
            <label>
              Adress på nätverket
              <input
                name="publicBaseUrl"
                type="url"
                placeholder={window.location.origin}
              />
              <small>
                Lämna fältet tomt för att använda serverns inställning.
              </small>
            </label>
          </>
        )}
        <label>
          Värdlösenord{" "}
          <input
            name="hostSecret"
            type="password"
            autoComplete="current-password"
            required
          />
        </label>
        <button type="submit" disabled={busy}>
          {recover ? "Öppna sällskap" : "Skapa sällskap"}
        </button>
      </form>
      {message && <p role="alert">{message}</p>}
      <button
        type="button"
        onClick={() => {
          setMessage("");
          setRecover(!recover);
        }}
      >
        {recover ? "Skapa ett nytt sällskap" : "Öppna ett befintligt sällskap"}
      </button>
    </section>
  );
}

const initialJoinCode =
  new URLSearchParams(window.location.search)
    .get("code")
    ?.trim()
    .toUpperCase() ?? "";

export function PlayerLobby() {
  const { session, seed, message, setMessage, accept, forget } =
    useSession<LobbyPlayer>("player", initialJoinCode);
  const live = useLiveSnapshot(
    session?.partyId ?? null,
    "player",
    session?.token,
  );
  const data =
    live.phase === "unavailable" ? undefined : (live.snapshot ?? seed);
  const [recover, setRecover] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setMessage("");
    setBusy(true);
    try {
      if (recover) {
        const token = String(fields.token ?? "").trim();
        if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
          throw new Error(
            "Ange återställningskoden som visades när du gick med.",
          );
        }
        const snapshot = await request<LobbyPlayer>(
          `${parties}/recover`,
          { joinCode: fields.joinCode },
          token,
        );
        accept(snapshot, token);
      } else {
        const { token, ...snapshot } = await request<
          LobbyPlayer & { token: string }
        >(`${parties}/join`, fields);
        accept(snapshot, token);
      }
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (data && session) {
    return (
      <div className="lobby-stack player-view">
        <section className="lobby-panel">
          <h2>{data.party.name}</h2>
          <p>
            {data.player.name} · {data.player.company.name}
          </p>
          <p>Kurs {showQuote(data.player.company.quote)}</p>
          <p>{marketLabels[data.party.state]}</p>
          <ConnectionStatus phase={live.phase} error={live.error} />
        </section>
        {live.snapshot && (
          <PlayerMarket
            key={`${session.partyId}.${live.snapshot.player.id}`}
            snapshot={live.snapshot}
            phase={live.phase}
            token={session.token}
            refresh={live.refresh}
          />
        )}
        {live.snapshot && (
          <PlayerMissionsPanel
            key={`${session.partyId}.${live.snapshot.player.id}`}
            snapshot={live.snapshot}
            enabled={live.phase === "connected"}
            refresh={live.refresh}
            request={forSession(session)}
          />
        )}
        <section className="lobby-panel">
          <details>
            <summary>Visa min privata återställningskod</summary>
            <p>Spelkod {data.party.joinCode}</p>
            <p>
              Spara koden för att kunna återgå till ditt bolag på en annan
              enhet.
            </p>
            <code className="recovery-code">{session.token}</code>
          </details>
          {message && <p role="alert">{message}</p>}
          <button type="button" onClick={forget}>
            Byt sällskap
          </button>
        </section>
      </div>
    );
  }

  if (session) {
    return (
      <section className="lobby-panel">
        <ConnectionStatus phase={live.phase} error={live.error} />
        <button type="button" onClick={forget}>
          Byt sällskap
        </button>
      </section>
    );
  }

  return (
    <section className="lobby-panel">
      <h2>{recover ? "Återgå till ditt bolag" : "Gå med i sällskapet"}</h2>
      <form className="lobby-form" onSubmit={(event) => void submit(event)}>
        <label>
          Spelkod
          <input
            name="joinCode"
            required
            maxLength={6}
            autoCapitalize="characters"
            defaultValue={initialJoinCode}
          />
        </label>
        {recover ? (
          <label>
            Privat återställningskod
            <input name="token" type="password" required autoComplete="off" />
          </label>
        ) : (
          <>
            <label>
              Spelarnamn <input name="name" required maxLength={50} />
            </label>
            <label>
              Bolagsnamn <input name="companyName" required maxLength={60} />
            </label>
          </>
        )}
        <button type="submit" disabled={busy}>
          {recover ? "Återgå" : "Gå med"}
        </button>
      </form>
      {message && <p role="alert">{message}</p>}
      <button
        type="button"
        onClick={() => {
          setMessage("");
          setRecover(!recover);
        }}
      >
        {recover ? "Gå med som ny spelare" : "Jag har redan gått med"}
      </button>
    </section>
  );
}

export function TvLobby() {
  const partyId = new URLSearchParams(window.location.search).get("party");
  const { snapshot, phase, error } = useLiveSnapshot(partyId, "public");
  if (!partyId) return <p>Öppna sällskapets börstavla via länken i värdvyn.</p>;
  if (!snapshot) return <ConnectionStatus phase={phase} error={error} />;
  const { party, news } = snapshot;

  return (
    <div className="lobby-stack">
      <ConnectionStatus phase={phase} error={error} />
      <p>{marketLabels[party.state]}</p>
      {party.rosterLocked ? (
        <p>Anmälan till {party.name} är stängd.</p>
      ) : (
        <JoinDetails party={party} />
      )}
      <section className="lobby-panel">
        <h2>Anmälda bolag</h2>
        {party.companies.length ? (
          <ul>
            {party.companies.map((company) => (
              <li key={company.id}>
                {company.name} · {showQuote(company.quote)}
              </li>
            ))}
          </ul>
        ) : (
          <p>Inga bolag ännu.</p>
        )}
      </section>
      <MarketNewsFeed news={news} />
    </div>
  );
}
