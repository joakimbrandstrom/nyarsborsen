import type { PartyTemplateVersion } from "@nyarsborsen/shared";
import type {
  LobbyHost,
  LobbyPlayer,
  PublicParty,
} from "@nyarsborsen/shared/lobby";
import { useEffect, useState, type FormEvent } from "react";
import { HostContent } from "./host-content.js";
import { HostControls } from "./host-controls.js";
import { HostMissions } from "./host-missions.js";
import { HostMusic } from "./host-music.js";
import {
  forgetSavedSession,
  readSession,
  saveSession,
  savedSessions,
  sessionAfterStorageChange,
  type Role,
  type RoleSession,
} from "./session-store.js";
import { useLiveSnapshot, type LivePhase } from "./live.js";
import { partyParamFrom } from "./party-param.js";
import {
  InsiderTipsPanel,
  PublicOptionalEvents,
} from "./optional-event-board.js";
import { PlayerAlerts } from "./player-alerts.js";
import { PlayerMarket } from "./player-market.js";
import { PlayerMissionsPanel } from "./player-missions.js";
import { PlayerShareholderMeetings } from "./player-shareholder-meetings.js";

const parties = "/api/parties";

// The party the current view targets. Normally the URL parameter, but after
// creating a party from a scoped link it moves to the new party without a
// reload; a failed replaceState keeps the new party as the target even
// though the address stays stale. History navigation (popstate) hands
// control back to the address. An explicit party switch leaves the scope
// entirely until the next page load or history navigation.
let scopedPartyOverride: string | null = null;
let scopeLeftExplicitly = false;

// Dispatched after the session's party changes without a reload (history
// replaceState), carrying the new party id so views can follow the session
// even when the address could not be updated.
export const URL_CHANGE_EVENT = "nyarsborsen:urlchange";

/** Reads the party parameter from the live scope, not a startup snapshot. */
export function currentPartyParam(): string {
  if (scopeLeftExplicitly) return "";
  if (scopedPartyOverride !== null) return scopedPartyOverride;
  return partyParamFrom(window.location.search);
}

/** Points the current scope at a party, or back at the address with null. */
export function setScopedParty(partyId: string | null): void {
  scopedPartyOverride = partyId;
  scopeLeftExplicitly = false;
}

/**
 * Explicitly leaves the party scope, e.g. when the user switches party. The
 * scoped-link mismatch protection stops applying; saved sessions are kept.
 */
export function leaveScopedParty(): void {
  scopedPartyOverride = null;
  scopeLeftExplicitly = true;
}

/** Lets the navigation follow the current scope after an in-page change. */
function dispatchScopeChange(): void {
  window.dispatchEvent(new Event(URL_CHANGE_EVENT));
}

const roleRoutes: Record<Role, string> = { host: "/host", player: "/play" };

const ADDRESS_STALE_NOTICE =
  "Adressen kunde inte uppdateras till det nya sällskapet. Navigeringen pekar ändå på det nya sällskapet. Adressen förblir på det gamla sällskapet även efter omladdning.";

/**
 * Points the active scope, the navigation and the address at the accepted
 * party without reloading, so a reload and the TV link keep the new party.
 * Returns false when the browser refused the address rewrite; the session
 * stays usable and the caller should warn about the stale address.
 */
function adoptAcceptedParty(partyId: string, route: string): boolean {
  let rescoped = true;
  try {
    const url = new URL(route, window.location.origin);
    url.searchParams.set("party", partyId);
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  } catch {
    rescoped = false;
  }
  setScopedParty(partyId);
  window.dispatchEvent(
    new CustomEvent(URL_CHANGE_EVENT, { detail: { party: partyId } }),
  );
  return rescoped;
}

// A party-scoped link names one party. Resolve the submitted join code
// publicly before any join or recovery mutation so a code from another party
// is rejected with a Swedish error instead of opening the wrong party.
async function requirePartyScopedLink(joinCode: unknown): Promise<void> {
  const scopedParty = currentPartyParam();
  if (!scopedParty) return;
  const code = (typeof joinCode === "string" ? joinCode : "")
    .trim()
    .toUpperCase();
  const party = await request<{ id: string }>(
    `${parties}/by-code/${encodeURIComponent(code)}`,
  );
  if (party.id !== scopedParty) {
    throw new Error("Spelkoden tillhör ett annat sällskap än länken.");
  }
}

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

function forSession(session: RoleSession) {
  return <T,>(path: string, payload: unknown) =>
    request<T>(partyPath(session.partyId, path), payload, session.token);
}

function contentForSession(session: RoleSession) {
  return <T,>(path: string, payload?: unknown) =>
    request<T>(`/api/content/${path}`, payload, session.token);
}

function useSession<T extends { party: PublicParty }>(
  role: Role,
  code = "",
  partyId = "",
) {
  const [session, setSession] = useState(() =>
    readSession(role, code, partyId),
  );
  const [seed, setSeed] = useState<T>();
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!session) return;
    const onStorage = (event: StorageEvent) => {
      const next = sessionAfterStorageChange(role, session, event);
      if (next === undefined) return;
      if (next === null) {
        setSeed(undefined);
        setMessage("");
        setSession(null);
      } else if (
        next.token !== session.token ||
        next.joinCode !== session.joinCode
      ) {
        setSeed(undefined);
        setMessage("");
        setSession(next);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [role, session]);

  function accept(response: T, token: string) {
    const active = {
      partyId: response.party.id,
      joinCode: response.party.joinCode,
      token,
    };
    saveSession(role, active);
    // The accepted party becomes the active scope, navigation target and
    // address without reloading. The token is kept even when the address
    // rewrite fails, with a warning about the stale address.
    const rescoped = adoptAcceptedParty(active.partyId, roleRoutes[role]);
    setSeed(response);
    setSession(active);
    if (!rescoped) setMessage(ADDRESS_STALE_NOTICE);
  }

  // Switching parties only leaves the current view: the saved session stays
  // stored so both parties remain reachable. Removing a stored session is a
  // separate explicit per-party action (SavedSessionControls or the
  // confirmed unavailable-session reset).
  function switchParty() {
    setSession(null);
    setSeed(undefined);
    setMessage("");
  }

  // Removes only the active party's saved session, leaving every other saved
  // party and the other role intact.
  function forgetCurrent() {
    if (session) forgetSavedSession(role, session.partyId);
    switchParty();
  }

  return {
    session,
    seed,
    message,
    setMessage,
    accept,
    switchParty,
    forgetCurrent,
  };
}

function SavedSessionControls({ role }: Readonly<{ role: Role }>) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const saved = savedSessions(role);
  if (saved.length === 0) return null;
  return (
    <ul className="saved-sessions">
      {saved.map(({ partyId, joinCode }) => (
        <li key={partyId}>
          <a href={`${roleRoutes[role]}?party=${encodeURIComponent(partyId)}`}>
            Sparat sällskap (spelkod {joinCode})
          </a>{" "}
          {confirming === partyId ? (
            <>
              {role === "player" && (
                <p className="saved-session-warning">
                  Varning: den privata återställningskoden för detta sällskap
                  raderas. Spara koden först om du vill kunna återgå till ditt
                  bolag.
                </p>
              )}
              <button
                type="button"
                onClick={() => {
                  forgetSavedSession(role, partyId);
                  window.location.reload();
                }}
              >
                Bekräfta rensning
              </button>
              <button type="button" onClick={() => setConfirming(null)}>
                Avbryt
              </button>
            </>
          ) : (
            <button
              type="button"
              aria-label={`Rensa sparat sällskap med spelkod ${joinCode}`}
              onClick={() => setConfirming(partyId)}
            >
              Rensa
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

const marketLabels: Record<PublicParty["state"], string> = {
  lobby: "Börsen väntar på öppning",
  open: "Handeln är öppen",
  halted: "Handeln är pausad",
  closed: "Handeln är stängd",
  archived: "Börsen är arkiverad",
};

function marketLabelFor(party: PublicParty): string {
  return party.marketStatus?.activityHalt && party.marketStatus.activeActivity
    ? "Handel pausad – aktivitet pågår"
    : marketLabels[party.state];
}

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
  // Read the party parameter from the live URL on every render so a
  // replaceState after creating a party is reflected immediately.
  const scopedParty = currentPartyParam();
  const { session, seed, message, setMessage, accept, switchParty } =
    useSession<LobbyHost>("host", "", scopedParty);
  // A restored session adopts its party so navigation, scope and address
  // match it without requiring a new acceptance.
  const [restoredParty] = useState(() => session?.partyId ?? null);
  useEffect(() => {
    if (restoredParty) adoptAcceptedParty(restoredParty, roleRoutes.host);
  }, [restoredParty]);

  // Switching party explicitly leaves the scoped link so any party's code
  // can be entered next; saved sessions and the token stay untouched.
  function handleSwitchParty() {
    leaveScopedParty();
    dispatchScopeChange();
    switchParty();
  }
  const live = useLiveSnapshot(
    session?.partyId ?? null,
    "host",
    session?.token,
  );
  const data =
    live.phase === "unavailable" ? undefined : (live.snapshot ?? seed);
  // A party-scoped link names one party; default to the recovery flow so the
  // host is never asked to create a party by accident.
  const [recover, setRecover] = useState(Boolean(scopedParty));
  const [busy, setBusy] = useState(false);
  const [templates, setTemplates] = useState<PartyTemplateVersion[]>([]);
  const hasSavedHostSession = session
    ? false
    : savedSessions("host").length > 0;

  useEffect(() => {
    if (recover) return;
    let active = true;
    void request<{ templates: PartyTemplateVersion[] }>(
      "/api/content/templates",
    )
      .then((result) => {
        if (active) setTemplates(result.templates);
      })
      .catch(() => {
        if (active) setTemplates([]);
      });
    return () => {
      active = false;
    };
  }, [recover]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const raw = Object.fromEntries(new FormData(event.currentTarget));
    const { template: templateSelection, ...fields } = raw;
    const payload: Record<string, unknown> = { ...fields };
    setMessage("");
    setBusy(true);
    try {
      if (recover) {
        await requirePartyScopedLink(fields.joinCode);
      } else if (typeof templateSelection === "string" && templateSelection) {
        const [templateId, versionText] = templateSelection.split("@");
        payload.templateId = templateId ?? "";
        payload.templateVersion = Number(versionText);
      }
      const { token, ...snapshot } = await request<
        LobbyHost & { token: string }
      >(recover ? `${parties}/host-session` : parties, payload);
      // accept() points the scope, navigation and address at the new party
      // and warns when the browser refused the address rewrite.
      accept(snapshot, token);
      if (!recover) {
        // The new party is the active scope: the next form defaults to
        // opening it as host.
        setRecover(true);
      }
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
        <p>{marketLabelFor(party)}</p>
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
            key={`host-missions:${session.partyId}`}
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
            onNewGame={(nextSnapshot, token) => {
              setMessage("");
              accept(nextSnapshot, token);
              setRecover(true);
            }}
          />
        )}
        {live.snapshot && session && (
          <HostMusic
            key={`host-music:${session.partyId}`}
            snapshot={live.snapshot}
            enabled={live.phase === "connected"}
            refresh={live.refresh}
            request={forSession(session)}
          />
        )}
        {live.snapshot && session && (
          <HostContent
            key={`host-content:${session.partyId}`}
            snapshot={live.snapshot}
            enabled={live.phase === "connected"}
            refresh={live.refresh}
            request={forSession(session)}
            contentRequest={contentForSession(session)}
          />
        )}
        {message && <p role="alert">{message}</p>}
        <button type="button" onClick={handleSwitchParty}>
          Byt sällskap
        </button>
      </div>
    );
  }

  if (session) {
    return (
      <section className="lobby-panel">
        <ConnectionStatus phase={live.phase} error={live.error} />
        <button type="button" onClick={handleSwitchParty}>
          Byt sällskap
        </button>
      </section>
    );
  }

  return (
    <section className="lobby-panel">
      <h2>{recover ? "Öppna befintligt sällskap" : "Skapa sällskap"}</h2>
      {scopedParty && (
        <p>
          Länken pekar på ett bestämt sällskap. Ange sällskapets spelkod för att
          öppna det som värd.
        </p>
      )}
      {hasSavedHostSession && (
        <p>
          <a href="/host">Öppna ditt sparade sällskap i stället</a>
        </p>
      )}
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
            <label>
              Mall (valfri){" "}
              <select name="template" defaultValue="">
                <option value="">Ingen mall</option>
                {templates.map((template) => (
                  <option
                    key={`${template.templateId}@${template.version}`}
                    value={`${template.templateId}@${template.version}`}
                  >
                    {template.name} ({template.templateId} v{template.version})
                  </option>
                ))}
              </select>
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
      <SavedSessionControls role="host" />
    </section>
  );
}

const initialJoinCode =
  new URLSearchParams(window.location.search)
    .get("code")
    ?.trim()
    .toUpperCase() ?? "";

export function PlayerLobby() {
  const { session, seed, message, setMessage, accept, forgetCurrent } =
    useSession<LobbyPlayer>("player", initialJoinCode, currentPartyParam());
  // A restored session adopts its party so navigation, scope and address
  // match it without requiring a new acceptance.
  const [restoredParty] = useState(() => session?.partyId ?? null);
  useEffect(() => {
    if (restoredParty) adoptAcceptedParty(restoredParty, roleRoutes.player);
  }, [restoredParty]);

  // Resetting an unavailable session explicitly leaves the scoped link so
  // the player can join or recover any party afterwards. Other saved
  // sessions are untouched.
  function handleResetUnavailable() {
    leaveScopedParty();
    dispatchScopeChange();
    forgetCurrent();
  }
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
        await requirePartyScopedLink(fields.joinCode);
        const snapshot = await request<LobbyPlayer>(
          `${parties}/recover`,
          { joinCode: fields.joinCode },
          token,
        );
        accept(snapshot, token);
      } else {
        await requirePartyScopedLink(fields.joinCode);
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
        {live.snapshot?.nextGame && (
          <section className="lobby-panel player-next-game">
            <h2>Gå med i nästa spel</h2>
            <p>{live.snapshot.nextGame.name}</p>
            <p>Spelkod {live.snapshot.nextGame.joinCode}</p>
            <a href={live.snapshot.nextGame.joinUrl}>Gå med i nästa spel</a>
            <p>
              Du går med på nytt med en ny session. Det här spelets resultat
              finns kvar.
            </p>
          </section>
        )}
        {live.snapshot && (
          <PlayerAlerts
            snapshot={live.snapshot}
            marketLabel={marketLabelFor(live.snapshot.party)}
          />
        )}
        {live.snapshot && (
          <PublicOptionalEvents
            events={live.snapshot.optionalEvents}
            companies={live.snapshot.party.companies}
            className="player-optional-events"
          />
        )}
        {live.snapshot && <InsiderTipsPanel tips={live.snapshot.insiderTips} />}
        {live.snapshot && (
          <PlayerShareholderMeetings
            key={`player-shareholder-meetings:${session.partyId}.${live.snapshot.player.id}`}
            snapshot={live.snapshot}
            enabled={live.phase === "connected"}
            refresh={live.refresh}
            request={forSession(session)}
          />
        )}
        {(live.snapshot?.party.music ?? data.party.music) && (
          <section className="lobby-panel player-music-panel">
            <h2>Spotify Jam</h2>
            <p>Delta i kvällens gemensamma musik.</p>
            <a
              className="music-join-link"
              href={
                (live.snapshot?.party.music ?? data.party.music)?.invitationUrl
              }
              target="_blank"
              rel="noopener noreferrer"
            >
              Gå med i Spotify Jam
            </a>
            <p>
              Länken öppnar Spotify. Logga in hos Spotify vid behov; du behöver
              inget Spotify-konto i Nyårsbörsen.
            </p>
          </section>
        )}
        <section className="lobby-panel">
          <h2>{data.party.name}</h2>
          <p>
            {data.player.name} · {data.player.company.name}
          </p>
          <p className="current-game-code">Spelkod {data.party.joinCode}</p>
          <p>Kurs {showQuote(data.player.company.quote)}</p>
          {!live.snapshot && <p>{marketLabelFor(data.party)}</p>}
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
            key={`player-missions:${session.partyId}.${live.snapshot.player.id}`}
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
        </section>
      </div>
    );
  }

  if (session) {
    return (
      <section className="lobby-panel">
        <ConnectionStatus phase={live.phase} error={live.error} />
        <details>
          <summary>Visa min privata återställningskod</summary>
          <p>Spelkod {session.joinCode}</p>
          <code className="recovery-code">{session.token}</code>
        </details>
        {live.phase === "unavailable" && (
          <button
            type="button"
            onClick={() => {
              if (
                window.confirm(
                  "Återställningskoden tas bort från den här enheten. Spara den innan du fortsätter. Fortsätta?",
                )
              ) {
                handleResetUnavailable();
              }
            }}
          >
            Återställ spelaranslutning
          </button>
        )}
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
            <div className="lobby-field">
              <label htmlFor="player-name">Spelarnamn</label>
              <input
                id="player-name"
                name="name"
                required
                maxLength={50}
                aria-describedby="player-name-public-notice"
              />
              <p id="player-name-public-notice" className="field-notice">
                Ditt namn visas offentligt på TV:n och är synligt för andra
                deltagare.
              </p>
            </div>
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
      <SavedSessionControls role="player" />
    </section>
  );
}
