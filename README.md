# Nyårsbörsen

A live, fictional stock market for a New Year's Eve party. Each guest is a
listed company, and their share price is driven by real-world party games,
approved secret missions and other events. Guests trade virtual shares on
their phones; the TV displays the live exchange and news.

No real money, deposits, cash-outs, financial products or drinking requirements.
A social toast or any optional activity works equally well with alcohol-free
drinks. No scoring or reward depends on drinking alcohol or the amount consumed.

## Product

- [Game rules and product specification](docs/PRODUCT.md)
- [Technical direction and release plan](docs/ARCHITECTURE.md)
- [Agent contribution instructions](AGENTS.md)

GitHub Issues are the implementation backlog. Start with the P0 issues and
follow their dependency references. The goal is a playable MVP before adding
optional market mechanics. The app should work on a local network without
external service dependencies during the party.

## Self-host on a trusted LAN

On a Mac, start Docker Desktop and open a terminal in the repository. On a
homelab, install and start Docker Engine with Docker Compose v2, then open a
shell in the repository. Both use the same commands.

```sh
cp .env.example .env
chmod 600 .env
```

Set `HOST_SECRET` in `.env` to a strong passphrase you choose. Compose starts
on `127.0.0.1:3000` for a rehearsal on the Docker host. To serve phones and a
TV, use the Docker host's LAN IPv4 address. On Mac, find it under System
Settings → Network. On Linux, use `ip -4 addr`. This example uses
`192.168.1.25` and assumes you have set the passphrase.

```dotenv
NYARSBORSEN_BIND_IP=192.168.1.25
NYARSBORSEN_PORT=3000
PUBLIC_BASE_URL=http://192.168.1.25:3000
```

Match the address and port in `PUBLIC_BASE_URL` to the published address and
port. Keep this address fixed for the duration of a party so the QR remains
reachable. Keep the router free of public port forwards for the published port
and use the local web app on a network you trust.

```sh
docker compose up --build --detach --wait
docker compose ps
```

Open `/health` on the configured origin to check readiness. Open `/host` on
the same origin, enter the passphrase, and create a party. Use its TV link
on the TV browser and scan the TV QR with a phone. To join manually, open
`/play` on the same origin and enter the six-character code. The app serves
the UI, API, and live updates from this one LAN address.

If phones can use Wi-Fi but cannot open `/health`, check the URL, the host
firewall, and the devices' network. Guest Wi-Fi often isolates devices from
the host even when they have internet access. Put the host, phones, and TV
on a trusted network that allows local device-to-device connections, or
adjust your guest network policy for the host and published port. Keep the
host awake during play. Build and rehearse before the party so the image
and dependencies are already available when internet access is limited.

Run `docker compose stop` for a graceful shutdown. Resume with
`docker compose up --detach --wait`. The named `party-data` volume keeps the
SQLite database across restarts, container replacement, and an ordinary
`docker compose down`. Retain that volume to keep the party records.

The automated deployment smoke uses Node.js 24 and Docker Compose v2. It
creates and cleans up an isolated project with a fictional party. If Docker
is outside the script's standard search path, set `DOCKER_BIN` to its
executable path.

```sh
node scripts/compose-smoke.mjs
```

## Local development

Use Node.js 24 and npm. From a clean checkout, install the locked dependencies
and start development with:

```sh
npm ci && npm run dev
```

Open http://localhost:5173/tv, http://localhost:5173/play or
http://localhost:5173/host. The dev server proxies `/api` and `/health` to the backend on
port 3001.

To run the production build locally:

```sh
npm run build && npm start
```

Fastify serves the built UI and `/health` on http://127.0.0.1:3000.
Set `HOST` or `PORT` to change the Fastify bind address or port. Both development
and production use `data/nyarsborsen.sqlite` by default. Set `DB_PATH` to use
another database file. Relative paths resolve from the repository root. The
server creates the parent directory and applies migrations before accepting
requests.

## Party templates and mission packs

In the authenticated host view, "Mallar och uppdrag" lets the host save
versioned Swedish mission packs and party templates, preview rules and mission
content, import or export JSON, and choose which mission packs a party uses
before the market opens. The market rules also set the maximum number of secret
missions each participant can receive per game (default 5). A template can be
selected when creating a party or applied while the party is still in the
lobby. Opening the market locks rules and party settings; applying a template
or changing settings afterwards is rejected and leaves the active market
unchanged.

The reusable fixture pack at `fixtures/mission-packs/klassisk-sv.json` contains
only Swedish mission ids and text, with no participant, session or party data.
It can be imported through the host view for rehearsal. Reusable content is
stored in its own immutable version tables, separate from party, session and
game history. The reusable content catalog and export endpoints
(`/api/content/...`) are public read-only content with no participant, session,
party or game data. Writes, previews and imports require an authenticated host
session, and `HOST_SECRET` is required to create parties and host sessions; the
library is writable only by the trusted party host.

## Ranked activity results

Activity results can record explicit placements from 1st through 10th with
configurable impacts per rank, ties and an optional separate last-place
penalty. New-party defaults are 1st +20%, 2nd +10%, 3rd +8%, 4th +6%, 5th +5%,
6th +4%, 7th +3%, 8th +2%, 9th +1% and 10th 0%; they are editable before the
market opens and locked afterwards. Only applicable placements for the roster
need to be recorded, last place is never inferred from 10th place and never
stacks with a rank impact, and existing parties without rank-specific rules
keep them neutral at 0% unless configured or entered as a custom percentage.
Historical results and already-locked rules are not changed.

## NYÅRS10 market index

The TV header includes a compact fictional **NYÅRS10** equal-weight index with
its rounded value, signed percentage change and committed trend. It starts at
100 when the market opens over the locked company roster (also with fewer than
ten companies), uses each company's official quote divided by its own initial
quote, and records a historical point only for actual committed quote events
grouped by settlement/revision. Trading, previews and non-price events never
move the index. Halting keeps the latest value, closing freezes the final value
across server restart, and starting a new game creates a fresh isolated index.
The index is a read-only public snapshot fact (also available to the optional
reporter) and never affects quotes, dividends, trading, portfolio valuations or
awards. Empty lobby state omits the badge, and the last snapshot stays visible
while a disconnected TV reconnects.

## TV activity and result presentation

The TV derives its content mode from the committed public snapshot: lobby,
trading, activity or final awards. While an activity is active it automatically
halts trading and the TV switches to a prominent Swedish activity view with the
activity name, the reason trading is paused and essential market status. The
host can use **Visa marknadsöversikt** on the TV to look at the normal stock
board without changing the market state and **Visa aktivitet** to return.

Once results are committed, the public snapshot includes an authoritative
`activeActivityResult` for the active settled activity, never preview data. The
TV briefly reveals the winner or shared winners, recorded placements with their
actual committed price changes and impacts, highlights the top three and shows
remaining placements compactly. The reveal has a clear **Dölj resultat** action,
respects `prefers-reduced-motion`, suppresses the reporter overlay (and the news
ticker) so announcements do not cover results, and automatically returns to the
activity view after a configurable duration. The default is 12 seconds; add
`revealMs` (1000–120000 milliseconds) to the TV URL to configure it, for example
`/tv?party=...&revealMs=8000`. Presentation timers and local dismiss or replay
controls never call host endpoints, reopen the market or close an activity.

The active reveal stores one record per party in `sessionStorage`, keyed by
`activityId:eventId`, so duplicate snapshots, reconnect and reload do not extend
or replay a dismissed or expired reveal indefinitely. A fresh tab or restarted
TV with no matching record suppresses results older than the reveal window
(with a small clock-skew allowance) and stores an expired record instead of
replaying stale results. Modes are always re-derived from authoritative
snapshots, so reload and reconnect restore an active activity or trading state,
a cancelled or closed activity returns to trading, and a closed market shows
the final award ceremony instead of stale activity results. The lobby,
ten-company trading layout and final ceremony are unchanged.

The host result editor presents a compact ranked board for up to ten
participants. Cards can be dragged to rank slots or moved with accessible
tap/button alternatives and placement selectors on phones and keyboards.
Participants may stay unranked, several may share a placement with an explicit
tied-placement badge, and assignments can be removed or corrected before
confirmation. Each rank shows its configured and difficulty-scaled impact
inline; custom exact percentages and the explicit last-place choice remain
available. Preview and confirmation stay a single consolidated step for all
effective price changes, and settlement keeps the activity halt in place until
the host closes the activity.

## Portfolio returns and rank movement

On the TV leaderboard each personal investor's public net portfolio value in
virtual SEK is accompanied by a signed percentage return relative to the
party's configured starting virtual cash (default 10,000.00 virtual SEK).
Returns use exact integer minor-unit arithmetic and are display-only; holdings,
cash breakdowns and individual trades are never exposed publicly. The API
projects the exact return in basis points and the UI formats it with a Swedish
sign and decimal comma.

Rank movement compares the current leaderboard with the committed leaderboard
snapshot from the last completed activity (a settled activity that the host
closes while the market is open or halted). Merely announcing, settling or
cancelling an activity, or reloading the browser, never creates a baseline. If
no completed activity snapshot exists yet, or the baseline is invalid or has a
different roster, rows show no movement indicator. Otherwise each row shows an
accessible neutral (`= 0`), up (`▲ +N`) or down (`▼ −N`) indicator with signed
text alongside the color. Ties use competition ranking on both snapshots:
equal net values share a rank and the next rank skips, and unchanged positions
show neutral. Final standings stay frozen and authoritative after the market
closes; closing an activity afterwards does not change their displayed values
or movement. The compact indicators and returns fit the ten-investor TV layout
at 1920×1080 and 1366×768 and survive live updates, reload and reconnect.

## Optional market events

Optional market events are disabled by default and can be enabled per party in
the host rule panel before opening the market. Supported templates are
private insider activity categories, a 30-second press conference timer, and
voluntary duel or alliance events with host impact preview, skip, cancel and
settlement. Everything is fictional, voluntary and works without alcohol;
existing party rule JSON remains compatible with all optional events disabled.
The local test suite covers the API, privacy projections and migration, and the
release rehearsal remains playable with every optional event off. Virtual
dividends can also be enabled in the same locked rule panel; the host previews
and announces a per-share amount with a fixed record-date holdings snapshot,
then settles the payout once into the virtual cash ledger. Both optional
events and dividends stay off by default, and dividend actions are unavailable
after market close.

Opt-in shareholder meetings (`optionalEvents.general_meeting`, disabled by
default and compatible with older rule JSON) let the host launch a safe,
voluntary and alcohol-free company challenge. A launch snapshots eligible
shareholders with positive holdings in the target company, excluding the target
company's owner, and requires at least two eligible shareholders (zero or one
is rejected with a Swedish 409 error). Each eligible shareholder gets one
private vote; duplicate and ineligible votes are rejected. The target company's
owner can decline without penalty, the host can cancel or close the vote, and
only the aggregate result is revealed after close. A meeting is approved only
when yes votes strictly outnumber no votes; tie votes are not approved and zero
votes are allowed. Individual identities and choices are never projected, but
small electorates and turnout timing can still allow participants to infer
voting patterns. Voting never changes quotes or creates market events; the host
records any actual outcome separately, and recording that outcome never changes
quotes.

## Optional AI market reporter

The fictional market reporter is an optional party enhancement and is disabled
by default for each party. In the host view, **"Börsreportern"** lets the host
enable or disable it, choose the randomized frequency (default 3–8 minutes),
set how long reports are shown (default 20 seconds, configurable 3–120 seconds),
turn on quiet mode, trigger a report immediately and dismiss the current
report on the TV. Automatic reports—including event-triggered reports—respect
the configured shortest interval, so they never appear more often than that;
when no event triggers earlier, the next quiet-period report is scheduled
randomly between the configured shortest and longest interval. Automatic
reports are suppressed during lobby/join, manual halts and active result
entry/reveal, the award ceremony/closed market, and quiet mode. A 30-second
cooldown prevents bursts and manual retries. The scheduler runs once per
party on the server, not per TV connection. Committed reports bump the party
revision so existing realtime clients refresh; a bounded recent history is kept
for reconnects. When the reporter is enabled and the host closes the market,
it generates one closing report (AI when configured, otherwise the deterministic
Swedish template) from the public final standings and awards. The TV shows that
closed-market report first as an original space-opera crawl for the configured
display time, then reveals the final ceremony and leaderboard; the crawl never
appears while the market is lobby/open/halted.

The TV shows an original lower-third news overlay with the Swedish headline,
report, and relevant public company price movements. It slides in and out,
respects `prefers-reduced-motion` (the closing crawl becomes a static readable
card), is readable on a 16:9 TV, and can be hidden on the TV or dismissed from
the host view. Reporter state—including enabled and quiet settings, frequency,
display time, dismissals, bounded message history, closing report, cooldown and
scheduler baselines, scheduled due times and trigger idempotency receipts—is
kept in memory for this server process only. Restarting the server resets the
reporter to its disabled defaults and clears that state and history; this is
intended and does not affect the game, trading, settlement or awards.

The reporter is an observer only. It reads the committed public snapshot and
has no tools or authority to trade, adjust quotes, approve missions, control
the host panel or mutate game state. Its compact deterministic summary contains
only public facts: the market lifecycle, public company names, quotes and
relative price movements, public event IDs and approved public results,
announced public activities, the public price leader and aggregate bought/sold
totals. Regular reports never include private mission text, unapproved claims,
individual investor holdings or trades, participant identities, recovery
secrets, credentials or other private data. The closing report may use public
final-standings and award display names already shown on the TV leaderboard,
but never private data. Public news `reason` strings from the
committed public snapshot (already shown publicly on the TV and player views)
are included in the compact summary, and therefore would be sent to a
configured model; private mission content is never included. Participant-supplied
names and public event text are treated as untrusted data, never as
instructions.

No external inference is required. Leave the model environment variables unset
to use the deterministic Swedish template (no-LLM demo mode), which is also the
automatic fallback whenever a configured model is unavailable, rate-limited,
times out, returns malformed JSON, or produces text that fails grounding or
safety validation. The server accepts a structured `headline`, `report` and
`sourceEventIds` response, rejects invented numbers, unsupported source IDs,
markup, links, insults, coercive drinking prompts, repetitive text and
injection attempts, and renders all text as plain escaped React text. Numeric
grounding checks that every number in generated text appears somewhere in the
public summary; it is a global fact-set check, not per-company attribution.
Server facts always determine prices, winners, changes and attached company
movements; generated text never does.

To enable an optional self-hosted OpenAI-compatible model, start a local model
server such as Ollama or llama.cpp with an OpenAI-compatible `/v1` endpoint and
set server-side environment variables:

```dotenv
REPORTER_LLM_BASE_URL=http://127.0.0.1:11434/v1
REPORTER_LLM_MODEL=qwen2.5:14b
REPORTER_LLM_API_KEY=
REPORTER_LLM_TIMEOUT_MS=4000
```

To use OpenAI GPT-6 Luna through the official OpenAI API instead, set the
following in your local `.env` or shell (Docker Compose forwards these four
variables to the server):

```dotenv
REPORTER_LLM_BASE_URL=https://api.openai.com/v1
REPORTER_LLM_MODEL=gpt-6-luna
REPORTER_LLM_API_KEY=
REPORTER_LLM_TIMEOUT_MS=10000
```

Set `REPORTER_LLM_API_KEY` to a server-side OpenAI API key locally; never commit
a real key or expose it in frontend configuration. For `gpt-6-luna` requests
the server sends `reasoning_effort: "none"`, `max_completion_tokens: 300`,
`stream: false` and `store: false`, and omits `temperature`. Other/local model
names keep the existing `temperature: 0.6`, `max_tokens: 240` and
`stream: false` format so Ollama, vLLM and other OpenAI-compatible endpoints
remain compatible. Authentication failures, rate limits, timeouts, malformed
or ungrounded model output all fall back to deterministic Swedish reports
without changing the game. Automated tests use fake API responses and never
call the paid OpenAI API.

`REPORTER_LLM_BASE_URL` must be an http(s) base URL without credentials, query
or fragment (include `/v1` when your local server exposes
`/chat/completions` under it), and both base URL and model must be set to
enable inference. `REPORTER_LLM_TIMEOUT_MS` defaults to 4000 ms and must be an
integer between 100 and 15000 ms; invalid configuration stops server startup.
`REPORTER_LLM_BASE_URL` is trusted operator-supplied server configuration, not
player input. The server does not implement a host allowlist or SSRF guarantee,
so only point it at a local or otherwise trusted model endpoint you control.
The optional API key stays on the server, is sent only to the configured
endpoint and is never logged or exposed to the frontend. Only the compact
public summary (including public news reasons) and reporter instructions are
sent to the configured endpoint; the endpoint is never configurable by
players. External inference stays disabled unless the host operator explicitly
configures it on the server.

Host-only endpoints are `POST /api/parties/:partyId/reporter/settings`,
`POST /api/parties/:partyId/reporter/trigger` and
`POST /api/parties/:partyId/reporter/dismiss`. They require the party host
session; player and foreign-party sessions are rejected. Docker Compose passes
the four optional `REPORTER_LLM_*` variables from `.env` or the host shell into
the container when set. Tests cover fake-clock scheduling and cooldowns, event
selection, party isolation, output validation, injection and malformed model
responses, model failures/timeouts, fallback generation, host authorization,
disabled mode, suppression and reconnect history.

## Party lobby

Set `HOST_SECRET` to a strong passphrase you choose before starting the server.
Open `/host`, enter the same passphrase, and create a party. Use the TV link
shown in the host view. Players can scan the QR code or enter the six-character
code on `/play`. Keep the player recovery code private. Existing players can
recover their session even after the host locks the roster.

The production server can serve guests on a trusted LAN.

```sh
HOST=0.0.0.0 PUBLIC_BASE_URL=http://192.168.1.25:3000 npm start
```

Replace the example address with the server's LAN address and keep
`HOST_SECRET` set in the environment. `PUBLIC_BASE_URL` supplies the default
origin for player QR and TV links. The host may override it when creating a
party. The development default is `http://127.0.0.1:5173`, and the production
default uses the local Fastify port. Players must use the reachable LAN address
on their devices.

## Optional Spotify Jam invitation

The host can configure an optional Spotify Jam invitation. It is shown only in
each mobile player view as a **"Gå med i Spotify Jam"** link; the TV dashboard
does not show a Jam panel, heading or QR code. The feature is disabled by
default and is independent of the market: adding, hiding or removing the
invitation never changes prices, rankings, trading or the ability to play the
game. Spotify is not required.

Manual Jam setup:

1. The host starts or opens a Jam in Spotify's own app (Spotify currently
   requires the host to have Spotify Premium; guests join with their normal
   Spotify app, account and in-person network access). Use Spotify's native
   Jam invitation/share action to copy the invitation link.
2. Open `/host` in Nyårsbörsen, go to **Spotify Jam**, paste the link and save
   it. The host can later replace it, hide or show the invitation, or remove
   the link with confirmation.
3. Guests tap **"Gå med i Spotify Jam"** in their player view. It opens
   Spotify's normal invitation flow; Nyårsbörsen never asks for a Spotify login
   and has no playback, audio-streaming or now-playing control.

The invitation is stored per party and is only configurable with the party's
host session. It is not copied to a new game or to a successor party created
with "Starta nytt spel" after closing the market. While the invitation is
hidden, the public player views do not expose it; removing the link deletes the
stored row. The server accepts only HTTPS links on the explicit host allowlist
`open.spotify.com`, with a non-root path and no credentials, explicit port or
surrounding/control whitespace. It validates the URL without fetching it or
redirecting through the backend, and the invitation URL is not written to
application logs.

To show Spotify's own now-playing view alongside the browser dashboard on the
TV, tile the Spotify desktop app (or another native Spotify client) next to or
over the browser window using the operating system's window tiling, picture-in-
picture or a second TV input. This is a manual display choice only: the app
does not retrieve Spotify metadata, stream audio, control playback or use
undocumented APIs. Spotify's developer policies restrict game integrations;
obtain applicable authorization before considering any future API-based
now-playing feature. If Spotify is unavailable at the party, simply hide or
remove the invitation; the fictional exchange otherwise works unchanged.

## LAN security and recovery

This app is designed for a trusted, isolated party LAN, not the public internet.
Keep the server bound to loopback unless guests need LAN access, use a strong
`HOST_SECRET`, and do not forward its port from a router. Anyone with LAN
access can see the public party projection and attempt to join an unlocked
party. Host and player sessions are bearer credentials: the browser stores
them in local storage under separate per-party keys, so protect shared devices
and clear each saved session or the site data when finished. The server stores
only session-token hashes. Use HTTPS if the LAN is not trusted against
eavesdropping.

The TV board links to the player and host views while keeping the active party
and keeps **"Helskärm"**, market/connection status and a compact news ticker in
the header and footer areas. The main TV header deliberately has no sound or
motion toggle buttons, and the dashboard never starts audio on its own. Motion
follows the operating system's `prefers-reduced-motion` setting (with a CSS
fallback) and is not persisted as a TV-only preference. The ten-company and
ten-investor exchange view fits all rows and standings at 1920×1080 and
1366×768 without horizontal scrolling, clipped content or vertical scrolling.
Each company history column plots committed price points on a shared time axis
using step lines on a shared symmetric percentage-change scale from the initial
quote (minimum ±5%), with the initial/reference baseline, a marked last price
and direction; the numeric price and percentage columns remain authoritative.
The host link opens
the host view directly by design: host actions still need
the host password, but on a shared browser with a stored host session the
controls open immediately. Run the TV/audience board on a dedicated browser or
device. The host retains "Byt sällskap", which leaves the current view without
deleting saved sessions; the ordinary player view has no "Byt sällskap" button
and removes its current saved session only through the confirmed
"Återställ spelaranslutning" action when the session is unavailable. Saved
sessions are removed individually through the confirmed "Rensa" action, which
warns players about the private recovery code first.

Joins are limited to 30 requests per minute per client IP; player recovery to
10; host creation and host-session recovery to 10 combined; public join-code
lookups to 60; and other POST commands to 120. Override these per-minute
defaults for trusted self-hosting with:

```sh
RATE_LIMIT_JOIN_PER_MINUTE=30
RATE_LIMIT_HOST_AUTH_PER_MINUTE=10
RATE_LIMIT_RECOVERY_PER_MINUTE=10
RATE_LIMIT_MUTATION_PER_MINUTE=120
RATE_LIMIT_LOOKUP_PER_MINUTE=60
```

Unset variables keep their defaults. Values must be finite positive safe
integers; invalid values stop server startup. Party-scoped join, host recovery
and player recovery links resolve the join code before the request, so when
raising the join or recovery limits for a shared address, also set
`RATE_LIMIT_LOOKUP_PER_MINUTE` at least as high as those limits. The public
lookup reveals only the party ID for a valid code and is rate-limited to limit
code-space probing; it is not an authorization boundary. Docker Compose passes
these overrides from the host shell or Compose interpolation file into the
container.
Requests are classified by Fastify's matched route, including percent-encoded
route spellings. The client
IP is the socket peer address: clients sharing a Docker/NAT or reverse-proxy
address share the same limits. Raise a relevant limit if this blocks a trusted
party, understanding that this also permits more attempts from that shared
address. Fastify proxy trust is disabled by default, so forwarded IP headers
are not used; do not enable proxy trust globally unless the server is reachable
only through explicitly trusted proxies. Limits are in-memory, reset on
restart, and intended to discourage accidental bursts and simple guessing
rather than resist a hostile network. Do not enable request body or
authorization-header logging. The server does not log request credentials;
never put `HOST_SECRET`, recovery tokens or authorization headers in logs,
issue reports or backups.

Take a consistent online backup with the SQLite command-line tool while the
server is running:

```sh
sqlite3 data/nyarsborsen.sqlite ".backup 'data/nyarsborsen-backup.sqlite'"
sqlite3 data/nyarsborsen-backup.sqlite "PRAGMA integrity_check;"
```

The integrity check must print `ok`. The backup contains party names,
participant names, market history and session-token hashes; store it offline
with access limited to the operator. To restore, stop the server, copy the
backup to a new database path, and start against that copy:

```sh
cp data/nyarsborsen-backup.sqlite data/nyarsborsen-restore.sqlite
DB_PATH=data/nyarsborsen-restore.sqlite npm start
```

Verify `/health`, then use the existing host session or `HOST_SECRET` and
party code to confirm the restored state. A backup can only restore sessions
and data that existed when it was taken. Keep the original database untouched
until the restored party has been checked.

## Start a new game after closing

After the exchange has closed permanently (or been archived), the closed game's
host view shows **"Starta nytt spel"** with an explicit confirmation. The host
can choose the new game's name and whether the closed game's TV and player
views should show a **"Gå med i nästa spel"** link. The new game has its own
party ID, join code, lobby and clean initial market state; the previous game's
results, rankings, audit history, exports and saved sessions remain untouched.
By default the previous validated rules and reusable content are reused, and
the host can adjust rules, mission packs or templates in the new lobby before
opening the new market. Guests join the new game with a new session and may
reuse their earlier display and company names if they choose. Old join links
and sessions cannot access or mutate the new game. The host-only restart
request is idempotent against double-submit and retries and is rejected before
the market closes.

After closing a market, an authenticated host can archive its party by posting
`expectedRevision` and an `idempotencyKey` to
`/api/parties/:partyId/archive`; this is retry-safe and preserves the results,
history and sessions. Archiving is not deletion. There is intentionally no
per-party delete endpoint because the database enforces immutable audit
history. To discard all parties, stop the server and remove the database and
its SQLite `-wal`/`-shm` sidecars only after creating and verifying an offline
backup. This is a whole-database reset, not selective deletion.

Run the local checks with `npm audit --omit=dev`, `npm run lint`,
`npm run format:check`, `npm run typecheck`, `npm test` and `npm run build`.
CI also runs the browser rehearsal and Docker Compose smoke.

The [release rehearsal runbook](docs/RELEASE-REHEARSAL.md) covers the host,
TV and player acceptance flow, recovery checks, and release checklist. The
browser test uses an isolated SQLite database and fictional participants:

```sh
npx playwright install chromium
npm run test:e2e
```

The automated suite includes
`apps/web/e2e/ten-participant-rehearsal.spec.ts`, which runs host, TV and ten
fictional player browser sessions through onboarding, trading, halts, ranked
results, missions, portfolio returns and rank movement (#88), the NYÅRS10 index
and trend (#89), restart recovery and new-game isolation, and writes refreshed
final TV screenshots under `test-results/`. It is an automated simulation only;
complete the manual LAN/device checklist and record actual device results in
the runbook before claiming release readiness.

For a manual rehearsal, start the app against a disposable database and seed a
fictional lobby. The original seed creates a new party and three sample players;
do not run either seed against a live party database. Set a strong local
rehearsal passphrase in `HOST_SECRET` in your shell first.

```sh
export HOST_SECRET
DEMO_SEED_CONFIRM=I_UNDERSTAND \
NYARSBORSEN_URL=http://127.0.0.1:3000 \
node scripts/seed-demo.mjs
```

For a ten-participant party rehearsal, `scripts/seed-demo-ten.mjs` uses the same
guard and confirmation rules, creates ten fictional companies (including long
display names), opens the market, records a few trades, settles three game
activities so the histories include rising, falling and flat trends, and
leaves an upcoming activity announced:

```sh
export HOST_SECRET
DEMO_SEED_CONFIRM=I_UNDERSTAND \
NYARSBORSEN_URL=http://127.0.0.1:3000 \
node scripts/seed-demo-ten.mjs
```

Use the host, TV and player links printed by the script (or the TV QR/code) on
a disposable rehearsal database. The ten-person seed is for manual rehearsal
and leaves the upcoming activity announced; it does not replace the manual
LAN/device checklist or verify a physical TV and phones.

The seed scripts send `HOST_SECRET` to `NYARSBORSEN_URL`. Plain HTTP is
allowed only for loopback addresses. For a remote HTTPS server, set
`DEMO_SEED_CONFIRM` to `I_UNDERSTAND:<origin>` (for example,
`I_UNDERSTAND:https://rehearsal.example.com`) so the target is explicit.
