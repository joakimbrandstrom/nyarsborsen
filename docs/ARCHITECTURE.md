# Architecture and release plan

## Application scaffold

The npm workspaces use Node.js 24 and TypeScript project references. Vite serves
the React UI during development and Fastify serves the production bundle and
health endpoint from one origin. Shared route and response types live in
`packages/shared`. GitHub Actions runs ESLint, Prettier, TypeScript, Vitest and
the production build.

## Persistence

The server uses Node.js 24's `node:sqlite` with foreign keys, a five-second
busy timeout and WAL on disk. Startup applies versioned schema migrations
atomically before listening. The server keeps a single database connection and
closes it on shutdown. Shutdown stops accepting new connections, ends live
streams, closes connections without an active request (including accepted
sockets that never sent a request), and lets in-flight requests and their
transactions finish before closing the database. Handler work that continues
after a client disconnects is still awaited before the database closes.
Handler tracking awaits returned promises; synchronous handlers returning
`reply`, including `sendFile` routes, complete immediately, while
callback-style handlers that do async work without returning a promise are not
tracked. Async handlers must return the response payload rather than `reply`:
returning Fastify's thenable reply from an async handler makes the returned
promise adopt the reply and can wait indefinitely if response sending is
deferred or aborted. Shutdown has no forced deadline: a stalled active client,
an unfinished response, or a handler that never settles can keep the process
open indefinitely. This behavior predates the preconnected-socket fix;
adding a force-close deadline or aborting active requests requires an explicit
product decision. A connection that has not yet produced a parsed request when
shutdown starts may be disconnected. Because the client cannot know whether
such a request was never processed or was interrupted before completion,
clients must not blindly retry non-idempotent operations; where supported they
must use explicit idempotency keys and re-read role-scoped state after
reconnecting. Domain writes can use a synchronous `BEGIN IMMEDIATE` transaction.
Tests use isolated SQLite files or in-memory databases.

## Quote engine

Store money in integer minor units and impacts in integer basis points. The
default bounds are −50% to +50% per event, with a 1 SEK quote floor and optional
last-place penalties disabled. Rules may set narrower or wider bounds within
−100% to +100%. Starting amounts and rules are editable in the lobby and lock
when trading first opens. Quote calculations use exact integer arithmetic with
half-up rounding and reject valuations above the supported per-share ceiling
of 10,000,000 virtual SEK.

Each quote settlement advances the party revision once, captures all resulting
price points and stores a request key for safe retries. Corrections append a
new event and can reference a prior committed event. Preview computes the same
changes without writing and confirmation can require its revision. Game and
mission workflows can settle their results and prices in one transaction.

## NYÅRS10 market index

Schema migration 16 adds `market_index_openings` and `market_index_members`.
When a lobby party first opens the market, the server snapshots the locked
roster's company IDs, frozen initial quotes and opening revision/timestamp in
the same writer transaction as the status event. Membership rows are immutable
and cannot be added after the opening snapshot; existing parties opened before
this migration are backfilled from their current company roster and earliest
committed opening status. Each party and each new game has its own index rows.

The index is derived on read for every public, player and host snapshot and
exposed as the read-only `marketIndex` field (or `null` in the lobby/empty
state). It is the equal-weight arithmetic mean of each frozen member's
`officialQuote / initialQuote` multiplied by 100. `calculateMarketIndexScore`
uses exact `BigInt` rational arithmetic and rounds the level and signed
percentage change half-up to two decimals. History starts with the opening
point at 100 and appends one point per committed `market_events` revision that
has `price_points`, applying all changes in that event atomically before
computing the value. Previews, trades, activity/status/dividend/meeting events
without quote points and repeated idempotent settlements never append points;
closing freezes the last committed value across restart, and a restarted game
starts at 100 with no inherited membership. The TV header shows the index value,
signed change and a compact step-style trend on the committed timestamp axis,
and reacts to the existing public snapshot stream. The optional reporter reads
the public index fact from the snapshot and exposes it in its bounded prompt
summary with the `market:index` source ID and numeric grounding; the index has
no write path into quotes, dividends, trading, portfolios or awards.

## Game settlement

Host commands open or halt the market and record a public reason. Activities
can be announced before settlement. Starting an activity atomically enforces
the activity halt, so result preview, confirmation and settlement are allowed
while the market is effectively halted without a separate host pause.
Result outcomes are explicitly selected per company, with placements from 1st
through 10th plus personal record, duel, custom and the legacy last-place
penalty. Sharing a rank applies the same configured impact to each tied
company. Duplicate company assignments and placements beyond the party's
participant count are rejected, while partial rankings and ties are accepted
without inferring unrecorded outcomes. A result preview reads the current
quotes and revision and returns each selected outcome, base impact, scaled
effective impact, last-place choice and old/new quote. Confirmation requires
that revision, and records the settlement, outcomes, effective impacts, quote
changes and history together under a single writer transaction while the
market is halted. Corrections can reference a prior market event and follow
the same preview and confirmation protocol. The market can reopen after settlement.

The host result editor consumes the existing preview and settlement endpoints
without changing their validation or market rules. It groups participants by
explicit rank, supports partial rankings, shared placements, unranked
participants and corrections before a single preview/confirmation, and keeps
custom exact impacts and last-place choices explicit per participant.

Schema migration 13 rebuilds `game_results` to allow `third` through `tenth`
and stores each new row's effective `impact_bps`, `last_place` flag and
`last_place_choice` (`rank` or `penalty`) while preserving historical rows with
null impact metadata. The default rule set includes configurable rank impacts
(1st +20%, 2nd +10%, 3rd +8%, 4th +6%, 5th +5%, 6th +4%, 7th +3%, 8th +2%,
9th +1%, 10th 0%) for new parties. Party rules saved before these keys existed
are still accepted: legacy seven-key impact objects fill new rank keys with a
neutral 0% so locked rules and existing parties are not silently changed. A
party created without a template now stores its explicit default rules JSON;
stored `{}` legacy parties resolve to neutral rank defaults. Historical
`first`, `second` and `last` results remain unchanged.

The optional last-place penalty remains based on the actual result and is not
synonymous with 10th place. When a ranked company is also marked last, the
caller must explicitly choose either the placement impact or the last-place
penalty; the server rejects an omitted choice with `last_place_choice_required`
and never stacks both effects. Legacy `outcome: "last"` requests keep their
existing behavior.

The host result screen preselects normal for new activity results and states
that custom percentages ignore difficulty. Activity difficulty applies only at
preview and settlement time: easy scales preset outcomes (1st–10th, an enabled
last-place penalty, personal record and duel) by 0.25, normal by 0.5 and hard
by 1. Manually entered custom percentages are exact and receive no scale.
Scaled preset impacts are rounded to the nearest whole basis point, half away
from zero, before the existing exact integer quote calculation and half-up
minor-unit rounding. Preview, settlement and the immutable event audit use that
same integer basis point impact; effective impacts are validated against the
configured bounds and are never silently clamped. Explicit selected difficulty
is stored in the event request key, so retries must match the committed
difficulty, outcomes and rounded impacts. A caller that omits difficulty keeps
the previous 1x behavior and legacy request shape for compatibility, including
replaying previously settled requests; omission is interpreted as hard/1×.
Previously committed results, price points and game result rows are not migrated
or recalculated. Public game news includes the committed placements and
effective impacts alongside the backwards-compatible first-place winner list.

## Optional Spotify Jam invitation

Schema migration 14 adds a `party_music` table keyed by party, storing an
optional invitation URL and a visibility flag. The row is independent of
market state and is not copied when a host starts a new game or creates a
successor party through the restart flow. Host-only
`POST /api/parties/:partyId/music` adds, replaces, hides, shows or removes the
invitation; configuration changes advance the party revision so live player
snapshots update. The public party projection and player snapshot
include the invitation only while it is enabled and configured, and the
current host projection always exposes the configuration for editing. The
former public `GET /api/parties/:partyId/music-qr` endpoint was removed
together with the TV panel; no view renders a music QR.

URL validation is performed synchronously without outbound requests or
redirects. It requires an explicit `https://open.spotify.com` authority with a
non-root path and rejects non-HTTPS schemes, credentials, any explicit port,
other hosts or subdomains, control/whitespace characters and overlong input.
Validation errors do not echo the submitted URL, and the server does not log
invitation URLs. The TV dashboard renders no Jam panel or music QR; the player
view opens the same link through the browser's normal external-navigation
flow. The feature has no database coupling to quotes,
trades, activities or final results and remains disabled when no row exists.

## Trading and portfolios

Each participant is both the CEO of one company and a separate personal
investor. Company quotes and performance belong to the company while cash and
holdings belong to the participant's investor portfolio; self-trading remains
forbidden. The player-scoped portfolio endpoint values whole-share holdings
against current quotes. The trading endpoint checks the submitted quote and
quote revision against the committed company quote. It records a trade, cash
entry and holding change in one transaction at that quote. An idempotency key
is scoped to the player and party. Retrying the same trade returns its original
receipt, and reusing a key for a different trade is rejected. Portfolio
valuation uses exact integer arithmetic, with position value and net value
encoded as decimal strings in minor units.

## Portfolio returns and leaderboard movement

Public snapshot standings carry derived `returnBps` and `rankMovement` fields
in addition to the existing public investor/company names and integer
`netValue`. `returnBps` is an exact base-10 integer string of basis points
(hundredths of a percent) computed server-side by shared
`portfolioReturnBps` from the authoritative net value and the party's locked
`marketRules.initialCash`, rounded half away from zero; it is null when
starting cash is zero. `rankMovement` is computed by shared
`leaderboardRankMovements` using competition ranking (equal net values share a
rank and the next rank skips) on both current standings and the baseline.
Movement is baseline rank minus current rank, with explicit up, down and flat
directions plus position count and previous rank.

Schema migration 15 adds `activity_leaderboard_snapshots`, keyed by party and
activity with a unique committed party revision, immutable triggers and only
`companyId`/`netValue` public entries. `closeGame` inserts the snapshot in the
same transaction as closing a settled activity when the party is not closed or
archived. Announcements, starts, settlements, cancellations, browser refreshes
and reconnects never insert snapshots, so the reference point is the latest
completed activity by committed revision. Existing databases migrate with an
empty table, so they show no movement indicator until an activity completes.
The latest snapshot is validated against the current roster and integer net
values; an absent, malformed or different-roster baseline yields null
movement instead of invented indicators.

`FinalResults` stored JSON keeps its existing frozen shape for compatibility.
The public snapshot projection enriches stored final standings with derived
return and movement values from the locked starting cash and immutable baseline.
Closing an activity after permanent market closure skips snapshot capture so
the authoritative final standings and their indicators remain frozen. No
trading, valuation or award calculation changes; the public projection still
never exposes holdings, cash ledger entries, trades or participant IDs.

## Activity-driven trading halts

Schema migration 11 extends `games` with immutable activity lifecycle fields
(`started_at`, `closed_at`, `cancelled_at`) and idempotent request keys for
start, close and cancel. A partial unique index enforces at most one active
activity per party (`started_at IS NOT NULL`, `closed_at IS NULL`, and not
`cancelled`). `parties.state` remains the independent market lifecycle and
manual-hold state; `readEffectiveMarketState` centralizes effective trade
eligibility on the server by combining that stored state with any active
activity. An active activity projects the public market state as `halted`,
blocks both buy and sell trades, and exposes `marketStatus`/`activeActivity`
in public, player and host snapshots. Because the check is transactionally
re-evaluated from SQLite on every trade, concurrent requests and stale clients
cannot trade once the start transaction commits. Starting, closing and
cancelling an activity run in `BEGIN IMMEDIATE` writer transactions, advance
the party revision and append immutable status news for the live stream.
They are retry-safe through stored idempotency keys and request JSON, and the
state recovers after restart with no in-memory lifecycle state.

Announced activities leave trading open. Starting an activity halts trading in
the same committed transition. Previewing, settling and recording results keep
the activity active and trading halted; settling does not remove the activity
halt. Closing a settled activity (or explicitly cancelling one) removes only
that activity halt. Trading reopens automatically only when the market was
open before the activity and no independent manual halt was left in place.
A manual halt before or during an activity remains in force after the activity
closes, and a permanently closed market never reopens. Any manual attempt to
reopen trading while an activity is active is rejected with a 409 Swedish
explanation. The TV and player views show "Handel pausad – aktivitet pågår"
with the public activity name while the activity halt is effective, disable
buy/sell controls, and reconcile from the next snapshot after reconnect or
restart.

Host endpoints under `/api/parties/:partyId/games/:gameId` add `start`, `close`
and `cancel` commands. The existing preview and settlement endpoints require
the effective market state to be halted, so result entry works during an
activity-driven halt as well as a manual halt. Existing manual status commands,
corrections and optional-event halt checks use the same effective state.

## TV activity and result presentation

The public snapshot exposes `activeActivity` and, only while that activity is
active and its result is settled, `activeActivityResult`. The latter is read
from the committed game settlement event, `game_results` and price points for
that game; it contains the activity and event IDs, winner company IDs, recorded
placements with effective impacts and actual old/new quote changes. It is null
for announced activities, previews, cancelled or closed activities, and after
final results are stored, so the TV never derives a reveal from preview data,
unrelated news or another party's result.

The TV derives its content mode (lobby, trading, activity or final) from the
authoritative snapshot on every load and reconnect, not from local counters or
timers. Activity mode shows the activity title, halt reason and market status; a
local overview toggle shows the normal board without calling host endpoints.
Committed results produce a brief Swedish reveal with shared winners, sorted
placements, actual committed price changes and top-three highlighting, plus a
compact remaining list and a clear dismiss action. The reveal duration is
client-side configurable via the TV `revealMs` query parameter (default 12 s,
bounded 1–120 s). `sessionStorage` holds one reveal record per party keyed by
`activityId:eventId`, so duplicate snapshots and reconnect do not extend it and
reload after dismissal or expiry does not replay stale results indefinitely.
When a tab has no matching record, a committed result older than the reveal
window (with a small clock-skew allowance) is suppressed and an expired record
is stored instead of replaying stale results; a manual replay button is user
action only. Timers and
local presentation controls never mutate market state or call activity
lifecycle endpoints. Reporter overlays are suppressed during activity and
result presentations and the news ticker is hidden during result reveal so
competing announcements do not obscure results; reduced motion disables
animations. Lobby and final award ceremony rendering remain unchanged, and
final results take precedence over any active settled activity when the market
closes.

## Virtual dividends

Dividends are an optional market event controlled by the host and disabled by
default in the locked market rules. Schema migration 8 adds the dividend tables
and extends the cash ledger with the dividend kind and reference after the
optional-events migration 7. The host previews a company dividend from
the current positive holdings, then announces it. Announcement persists the
immutable record-date holdings snapshot and amount per share in one
transaction and advances the party revision. Later trades do not affect the
stored snapshot. Settlement runs in one writer transaction: it credits each
snapshotted holder once through a `cash_entries` row with `kind = 'dividend'`
and the dividend ID, marks the dividend settled, and advances the revision.
A unique partial index plus the settled state make retries harmless and prevent
duplicate credits. Dividend preview, announcement and settlement are rejected
when the setting is disabled or after the market closes, and closing waits for
any announced dividend to settle. The public snapshot exposes only announced
dividend summaries and settled dividend news, while the host snapshot includes
the stored holders and totals and the player snapshot includes only that
player's dividend credits.

## Lobby and session scopes

The host enters a server-configured passphrase to create or recover a host
session. Players join an unlocked party using its six-character lobby code and
receive a random opaque recovery token. SQLite stores only token hashes and
associates each session with exactly one party and role. Private API requests
send that token in the Authorization header. The public TV projection
intentionally includes company quotes and lobby details together with public
participant display names: each company carries its CEO name, standings carry
each personal investor's name, investor awards carry the winning investor
names, and company awards show each company with its CEO name. Those names are
approved public party data. The public projection still
excludes session tokens, participant IDs, private mission content unless the
host explicitly reveals it, personal cash and holdings, portfolios and other
parties. The server generates QR images locally from the validated per-party
LAN origin and join code. Refresh restores locally
stored role sessions, and a player can use the recovery token on a second
device with the join code. The browser stores sessions under separate
per-party keys for each role, with the legacy single-session key kept only as
a read fallback until that party is saved again or cleared. A bare link
restores the most recently saved party, and accepting or restoring a session
adopts its party in the URL and navigation without a reload; if the browser
refuses the address rewrite, the session stays usable with a Swedish notice
and the navigation still follows the adopted party. The TV board links to
player and host views with the active party parameter so round trips preserve
it. Party-scoped join and recovery links resolve the submitted join code
through a rate-limited public lookup of the party ID only and reject a code
from another party before any join or recovery mutation. The host retains
"Byt sällskap", which leaves the view without deleting saved sessions; the
ordinary player view has no party-switch button and only removes its
unavailable session after confirmation. Clearing a saved session is an
explicit confirmed per-party action that leaves other parties and roles
intact, and the player warning explains that the private recovery code is
removed. A host link opens the host view directly: a shared browser with a
stored host session exposes host controls without re-entering the password,
so the TV board should run on a dedicated browser or device.

The LAN is trusted against untrusted network participants; the app is not an
internet-facing authentication service. The server binds to loopback by
default, does not trust forwarded IP headers, and rate-limits join requests to
30/minute/IP, player recovery and host authentication to 10/minute/IP each,
public join-code lookups to 60/minute/IP, and other POST commands to
120/minute/IP. Buckets use the canonical matched
Fastify route, not the raw URL spelling. The client IP is the socket peer
address, so clients sharing Docker/NAT or reverse-proxy egress also share a
bucket. Proxy trust is disabled by default; only enable it with an explicit
trusted-proxy configuration so clients cannot spoof forwarded addresses.
Self-hosters can set `RATE_LIMIT_JOIN_PER_MINUTE`,
`RATE_LIMIT_HOST_AUTH_PER_MINUTE`, `RATE_LIMIT_RECOVERY_PER_MINUTE`,
`RATE_LIMIT_MUTATION_PER_MINUTE`, and `RATE_LIMIT_LOOKUP_PER_MINUTE`; unset
values use the defaults above. Each
configured value must be a finite positive safe integer or startup fails.
Increasing limits can accommodate guests sharing a NAT address, but also
increases the attempts allowed from that address. Party-scoped join, host
recovery and player recovery links perform one lookup before the request, so
keep `RATE_LIMIT_LOOKUP_PER_MINUTE` at least as high as the join and recovery
limits when raising them. The public lookup returns only the party ID for a
valid code and is rate-limited to limit probing of the code space; it is not
an authorization boundary. These process-local limits
reset on restart and are not a distributed denial-of-service defense. The
browser keeps bearer tokens in local storage; shared devices must be protected
and cleared after the party. Display strings are rendered as ordinary text by
React, not inserted as HTML. Request credentials and bodies must not be logged.
The default Fastify setup does not enable request logging, and the server's
operational logs contain no host secret or session token.

## Party templates and reusable mission packs

Reusable content is stored separately from party and participant records.
Schema migration 9 adds the versioned template and mission-pack tables plus
per-party settings and template references. Versioned mission pack rows hold
only a stable pack id, version, Swedish name
and mission ids/content; versioned party template rows hold only rules,
per-party mission-pack settings and the embedded pack versions they reference.
Version rows are immutable and stored data rejects unexpected fields, client
or participant identifiers, mission states and private session data. Import,
export and preview validate the same strict contracts as editing; invalid event
bounds, mismatched pack references, malformed JSON and conflicting versions are
rejected before any write.

The server ships a Swedish built-in mission pack as the default for existing
parties; a copy is available in `fixtures/mission-packs/klassisk-sv.json` for
import/export rehearsal. Existing parties with empty settings keep using the
built-in pack and are not rewritten by migration. A party may select mission
packs in the lobby; new mission assignments draw from the selected immutable
pack versions, while already assigned missions keep their stored content.

A template can initialize a new party atomically or be applied to a party still
in the lobby, updating starting quotes, starting cash and revision together.
Opening the market locks both rules and party settings, and the database
triggers reject later template application or settings changes. Creating or
editing reusable content never touches existing parties, archives, sessions or
personal game data. The reusable content catalog and export endpoints are
public read-only content with no participant, session, party or game data.
Writes, previews and imports require an authenticated host session, and the
configured `HOST_SECRET` is required to create parties and host sessions. The
reusable content library is global across parties and writable only by the
trusted party host.

## Private missions

The server ships a fixed Swedish mission catalog and assigns a random task
when an authenticated player opts in. Each participant can receive at most
`maxMissionsPerPlayer` missions per party (default 5, host-configurable in the
market rules before opening), counting every mission record ever assigned to
the participant; assignment and swap are rejected once the limit is reached.
A player can
decline or swap an active task without a quote event. The host can review
claims or record an exposure.
Approval and exposure use the frozen market rules and commit the decision and
quote event together. A retried terminal decision returns the existing result.
The player projection counts approved records for that player.

Player snapshots include only that player's mission records. The host
projection includes the party's review queue. Public news reports only generic
mission price changes. An explicit host reveal of an approved or exposed task
publishes the company ID and task text in a separate snapshot field.

Players see an in-app live region with the current market state, announced
activities and recent public events while the page is open. Settled game
news identifies explicitly recorded first-place companies, including ties;
it does not infer a winner from a price movement. On a local network, the
display requires neither browser push services nor internet access.

## Optional market events

Optional event settings live in `MarketRules.optionalEvents` with `insider`,
`press_conference`, `duel`, `alliance` and `general_meeting` defaulting to
false. `validateMarketRules` accepts legacy party rule JSON that omits this
field, and legacy four-key `optionalEvents` objects default `general_meeting`
to false, so existing stored rules, templates and `{}` keep working. The
settings lock with the rest of the rules when the market opens. The four
optional-event templates and the four shareholder-meeting challenge templates
are fixed and validated server-side; activity categories are a fixed catalog of
category IDs and Swedish labels.

The `optional_events` table stores the event lifecycle, launch/finalize request
keys, public safe reasons, private insider target/category and optional
JSON results. Schema migration 7 creates the table and extends
`market_events` with the `optional` kind and `optional_event_id` foreign key;
the migration runner disables foreign keys around schema migrations and runs
`PRAGMA foreign_key_check` before re-enabling them so the table rebuild
preserves existing events, price points and triggers. Public snapshots include
public-safe optional events and event news but never insider target,
participant ID, category or private quotes; targeted players receive only
their own `insiderTips` with the category, while the host snapshot includes full
host details. Insider tips remain visible only to that targeted player after
the event is settled, cancelled or skipped, labelled with the event's current
state; the category is never copied to other players, public snapshot fields or
public news. Press conference events store `startedAt` and an `endsAt` exactly
30 seconds later; the server owns the deadline and clients only render a
countdown from the snapshot.

Schema migration 10 adds `shareholder_meetings`,
`shareholder_meeting_holders` and `shareholder_meeting_votes` for the opt-in
`optionalEvents.general_meeting` setting. Launch stores an immutable snapshot of
eligible participants with positive holdings in the target company, excluding
the target company's owner, and rejects launches with fewer than two eligible
holders. A single row per `(party, meeting, participant)` prevents duplicate
votes, a database trigger rejects any ballot insert unless the parent meeting is
`open`, and the application rejects ineligible voters and target-company
self-voting. Vote rows store only the vote key, request payload and choice;
individual choices are never copied into public or host snapshot projections.
The player snapshot adds only that participant's own eligibility, owner flag and
`ownVote`; the host snapshot shows eligible voters and turnout count but never
individual choices. Public/player/host meeting queries return open meetings
first and then newest revisions, so an older open meeting is not hidden behind
newer finalized meetings. Small electorates or turnout timing can still allow
participants to infer voting patterns even though identities and choices are
never projected. Meetings move atomically from `open` to `closed`, `cancelled`
or `declined`; the aggregate result JSON is stored and exposed only after
`closed`. A meeting is approved only when yes votes strictly outnumber no votes;
a tie is not approved and zero votes are allowed. The target owner can decline
without penalty using only the server-generated sentence, ignoring any
player-supplied reason, and the host can cancel or close, each with idempotent
request keys and immutable finalized records. Host endpoints under
`/api/parties/:partyId/shareholder-meetings` launch, close, cancel and record a
separate outcome note; player endpoints cast one private vote or decline.
Meeting commands advance the party revision for live snapshots but never write
quotes, price points or `market_events`, and recording a host outcome never
changes quotes. Public/player/host snapshots expose public-safe meeting
summaries and derived meeting news without individual choices; aggregate
results appear only after close.

Host-only endpoints under `/api/parties/:partyId/optional-events` list, launch,
preview, settle, cancel and skip events. Launch, cancel and skip are idempotent
by request key and advance the party revision while publishing derived
optional event news. Insider and press-conference settlements are
no-price-change receipts: they still require a fresh `expectedRevision` and an
idempotency key, advance the party revision for event news and return an
idempotent receipt without quote changes. Duel/alliance preview computes the
same exact quote changes as settlement without writing, requires the party to
be halted and only accepts companies participating in that event. Duel/alliance
settlement with price changes uses the existing single-writer quote event path
(`kind = 'optional'`) so quotes, price points, audit request keys and revision
advance atomically with the event finalization; duplicate keys return the
original receipt and a different key cannot settle the event twice. Existing
trading-halt commands, visible reasons and status news continue to work, and
optional event settlement cannot touch unrelated results.

## Optional market reporter

The market reporter is a bounded server-side observer (`apps/server/src/reporter`)
that consumes the existing committed public snapshot. It is disabled per party
by default and is implemented without a schema migration. All reporter
state—enabled/quiet settings, frequency, display time, cooldown and scheduler
baselines, closing report, scheduled due times, trigger idempotency receipts,
dismissals and bounded message history—lives only in a capped in-memory map for
the server process.
Restarting the server intentionally resets the reporter to its disabled
defaults and clears settings, history, dismissals, receipts and baselines; no
game, trading, settlement or award state is changed. This avoids taking the
v13 migration reserved by the parallel issue while keeping the feature optional
and independent of core persistence. Host-only
endpoints under `/api/parties/:partyId/reporter` update settings, trigger a
manual report and dismiss the current message, always after party-scoped host
session authorization. Settings are validated booleans, integer interval seconds (30–3600 s, minimum
not above maximum; default random 180–480 s) and integer display seconds
(3–120 s, default 20 s; legacy settings requests without the field keep the
default). The display time sets each committed message's `expiresAt` and the
closing-crawl duration.
Automatic reports, including event-, leader-, trading- and scheduled triggers,
wait at least the configured minimum interval since the previous report; the
scheduled due time is randomized between the configured minimum and maximum. A
fixed 30-second cooldown additionally applies to automatic and manual commits.

One server-side scheduler ticks the reporter once per process, never per TV or
client. It processes each configured party independently and locks per-party
generation with an in-flight flag so concurrent ticks or manual triggers cannot
duplicate a report. Automatic reports are only generated while the effective
public market is open with no active activity, no manual halt, no final results
and with quiet mode off. Lobby/join, halted/result-entry windows, the award
ceremony/closed market and quiet mode therefore suppress automatic reports;
manual host triggers require the reporter to be enabled and respect cooldown.
The scheduler selects a new noteworthy committed public event (game result,
approved mission price event, correction, dividend/optional event or a
substantial relative price move), a change in the public price leader, major
aggregate traded quantity, or the randomized quiet-period timer. Seen event
IDs, leader and aggregate trade baselines are bounded and updated only after a
committed report or initialized on first eligible tick, so duplicate ticks,
reconnect storms and stale party events do not generate extra messages.

When a party closes (or is archived), the close path notifies the reporter and
the scheduler also detects the closed state as a fallback. If the reporter is
enabled, it generates exactly one closing report from the public final snapshot
(trigger `closing`, source `llm` or `template`) in the background, without
blocking the close transaction. `publicState`/`hostState` expose
`closingReport` and `closingPending`; the unused field is null/false before
close and while disabled. The closing summary adds only public final facts:
final standings (top five with public investor/company names and virtual net
value), public award names, `mostApprovedMissions` and the public market index.
The TV renders the crawl only in final/closed mode, waiting on a starfield while
pending, showing the crawl for the message's `expiresAt` window, then mounting
the final ceremony/leaderboard. Closing reports never enter regular overlay
history and never affect market state.

The compact summary (`reporter/summary.ts`) is deterministic and built only
from the committed public snapshot: lifecycle/trading state, public company
names, quotes, relative movements and aggregate bought/sold totals, bounded
public news events with IDs/public reasons/public winners/changes, announced
public activities, the public price leader and (when closed) public final
standings/awards. Regular reports exclude participant names and IDs; the
closing report includes only public final investor/company display names already
exposed on the TV leaderboard and awards. Both exclude private missions,
unapproved claims, holdings, individual trades, portfolios, revealed mission
text, recovery tokens, credentials and other private data. Public news
`reason` strings from the committed public projection are already public (the
mission news reason is generic, never the private mission text) and are
included in the summary sent to a configured model. Synthetic fact IDs
(`market:status`, `market:quotes`, `market:leader`, `market:final`,
`trades:aggregate`, `quote:<companyId>`, `activity:<gameId>`) and real public
event IDs form the allowed source reference set.

External inference is disabled by default. When `REPORTER_LLM_BASE_URL` and
`REPORTER_LLM_MODEL` are explicitly configured server-side, an
OpenAI-compatible `/chat/completions` client sends instructions plus the
untrusted JSON summary with a bounded timeout (100–15000 ms, default 4000 ms)
and optional bearer key that never appears in logs or frontend responses.
For `gpt-6-luna` model names (including dated suffixes), the request body sets
`reasoning_effort: "none"`, `max_completion_tokens: 300`, `stream: false` and
`store: false`, and omits `temperature`. Other model names preserve the
existing local-provider payload with `temperature: 0.6`, `max_tokens: 240` and
`stream: false`, without `reasoning_effort`, `max_completion_tokens` or
`store`, so Ollama, vLLM and other OpenAI-compatible endpoints are unchanged.
`REPORTER_LLM_BASE_URL` is a trusted operator-supplied environment trust
boundary: the server does not enforce a host allowlist or SSRF guarantee and
must only be pointed at a local/trusted model endpoint controlled by the
operator. The client disables redirects, rejects oversized `Content-Length`
headers early and reads the response stream with a hard byte cap, cancelling
the stream once exceeded. Startup validates base URL, model, key characters
and timeout bounds. The model
is asked for strict JSON with `headline`, `report` and `sourceEventIds`; the
closing prompt asks for an original, warm space-opera crawl grounded in the
public final data and requires `market:final` as a source.
`reporter/validation.ts` rejects malformed JSON/shapes, control characters,
too-short/too-long text, unsupported source IDs (including a missing trigger
event ID), markup/links, offensive or coercive/drinking content, prompt
injection markers, repetitive text and numbers not present in the public summary.
Digit-space-digit thousand groups such as `1 000` are rejected before numeric
grounding; long digit runs are allowed as numbers. Numeric grounding uses a global set of numbers present in the public
summary, not per-company attribution; source IDs, server-attached company
changes/winners and the deterministic fallback remain the factual boundary.
Any error, rate limit, timeout, malformed or unsafe output falls back to the
deterministic Swedish template (`reporter/template.ts`) assembled from public
facts. Facts, company changes and winners attached to a message always come
from the server summary, never model text, and React renders message text as
plain escaped text. After model generation the service reloads the committed
public snapshot, rebuilds the summary and selection, revalidates any model text
against the fresh facts, and commits the fresh snapshot summary and server
changes.

Generation is asynchronous and isolated from game, trade, settlement and award
transactions. It is awaited only by the reporter's own scheduler tick or the
host's manual trigger request, re-checks current eligibility before committing,
and swallows failures so model latency or downtime cannot block or affect the
core game. A commit advances the party revision in a short transaction and
stores the message with `expiresAt`, `sourceEventIds`, server changes and
`dismissed` in bounded history (20 host messages, 5 public recent messages).
The existing revision-only SSE channel wakes clients to reload snapshots;
public/player snapshots expose the active non-dismissed unexpired message plus
recent history, while host snapshots also expose settings, `llmConfigured` and
the next scheduled time. The TV renders an accessible, dismissible lower-third
overlay with reduced-motion support and local dismissal; host controls can
dismiss the active message server-side so all TVs hide it. No push services or
audio are required.

## Live updates

The one-origin server exposes a revision-only Server-Sent Events stream. It
polls the single SQLite writer's committed revision every 500 ms while
clients are connected. New connections receive the current revision, and
Fastify closes streams during shutdown. Clients reload a role-scoped
snapshot on reconnect and ignore older revisions. Public snapshots include
company quotes, recent news, chart history and aggregate standings. The TV
news ticker selects from that public news projection only: it de-duplicates
by stable event id, aggregates only identical generic mission lines (keeping
the newest revision and timestamp; their reason stays generic and is redacted
again client-side), gives market status changes and activity results a
bounded priority boost (the newest two critical events stay visible while the
remaining slots go to the newest events of any kind) and orders the selected
events newest first, so critical halts and results stay visible without
starving newer routine news. It caps marquee text length and renders zero,
one or many events without duplicate or empty loops (calm empty state, static
single short event, scrolling strip for longer or multiple events). It is
read-only and never alters the market or the AI reporter overlay. Chart
history per company includes every committed price point: the revision-0
initial price point and all quote events, ordered by revision with timestamps.
The TV builds step-style price charts from those points on one shared
timestamp axis across companies and one shared symmetric percentage-change
domain around each company's initial quote (minimum ±5%), with the current
quote appended if the snapshot's latest point differs from it; the numeric
quote and percentage columns remain authoritative. Only
player-scoped snapshots include personal cash and individual holdings.
Public snapshots also include cumulative bought and sold share counts by
company, without individual trade records or trader identities. In a small
party, other participants may still infer who traded from aggregate activity.

## Market closing

The host confirms against the displayed revision. Closing an open or halted
market commits its terminal state, one public event, and an immutable snapshot
of official quotes with CEO names, personal investor standings with investor
names, and all tied award winners including investor names in the same SQLite
transaction. Company growth is ranked by exact ratios and portfolio values are
compared as integers. Previously persisted closed result JSON remains immutable
and is enriched on read from the party's participant and company records, so
old results and idempotent close retries still return complete CEO and investor
names without rewriting stored data. Stored investor award names are accepted
only when they align with the winning investor count and names; otherwise they
are derived from the frozen standings/companies without changing the stored
JSON. The TV displays the stored results with public event history. Only the authenticated host can download the JSON
summary, which uses integer minor units and excludes private mission records.

Once closed, the authenticated host can archive the party with a
revision-checked, idempotent command. Archive is a terminal state transition
that preserves the final results and immutable event history. There is no
per-party delete endpoint: the schema deliberately protects committed audit
records. The operator can perform a whole-database reset offline after backup;
this is not a selective party deletion.

## Starting a new game

After permanent market closure (state `closed` or `archived`), an authenticated
host of that party can start a new independent game with
`POST /api/parties/:partyId/restart`. The request requires the displayed
`expectedRevision` and an `idempotencyKey`, and optionally accepts a new name,
public base URL, validated `marketRules`, party `settings`, reusable template
reference, and `shareNextGame`. The source party must be closed; lobby, open
and halted parties are rejected. The new party is created in the same SQLite
transaction with a fresh party ID, fresh six-character join code, lobby state,
zero revision and only the validated rules, setting references and template
reference copied. No participants, companies, quotes, trades, cash, holdings,
missions, dividends, optional events, shareholder meetings, final results,
sessions or private data are copied. The source party row, final results,
market events, prices, exports and sessions are not mutated.

Schema migration 12 adds `party_restarts`, with the source party as primary key
so one closed game can start at most one successor, and a unique successor ID.
It stores the idempotency key, normalized request JSON, creation time and
`share_next_game` flag. A retry with the same key and normalized request
returns the same successor party with a freshly issued host session for that
successor, so a lost response or server restart cannot create a duplicate
game. Reusing the key with different input or using a different key after a
successor exists is rejected with a conflict. Migration 11 adds the activity
lifecycle fields from issue #60, migration 12 adds this restart-link table, and
migration 13 extends ranked activity results through 10th place.

A requested `shareNextGame` flag (or the host-only
`POST /api/parties/:partyId/next-game-link` command) controls whether the
closed game's public and player snapshots expose the next game's public join
link, name and code. Host snapshots always show the next-game metadata
including the visibility flag. The public link never contains host or player
session tokens or private data. Closed or archived public and player views poll
their snapshot every few seconds so a link visibility change appears without a
manual reload. Old sessions remain scoped to the old party ID; new sessions,
join codes and tokens are scoped to the new party, so old credentials cannot
access or mutate the new game and vice versa.

SQLite online backups should use SQLite's backup API/CLI rather than copying a
live database file, because committed data may still be in the WAL. Verify
backup integrity and restore to a separate database path before replacing or
discarding the source. Backups contain personal display names, game history and
token hashes and therefore need restricted offline storage. See the README
recovery steps.

## Self-hosted image

The multi-stage Node.js image builds the locked npm workspaces and ships the
compiled Fastify server, static UI, and runtime dependencies. Compose runs
Node directly as an unprivileged user, checks the local HTTP health
endpoint, and mounts its named SQLite volume at `/data`. The host
publishes the port on loopback by default. A trusted LAN deployment can
select its host IP and port independently of the internal port.

## Proposed defaults

This is a starting point for Codex; keep it simple for a one-night party.

- React + TypeScript frontend (Vite), original responsive UI.
- Node.js/TypeScript backend with Fastify, Server-Sent Events and shared
  contracts for runtime-validated snapshots.
- SQLite persistent database, migrations, foreign keys, transactional writes.
- Monorepo with apps/web, apps/server, packages/shared (or equivalent).
- One deployable container with static frontend + API and realtime endpoint on
  the same origin; persistent volume. Docker Compose for a Mac or homelab.
- Use stable dependencies, reproducible lockfile, health endpoint and local
  demo seed. No third-party hosted backend, external auth or cloud required.
- Separate /host, /play and /tv routes. Scope credentials to session and role.
  Host secret via environment/config, random opaque player recovery token;
  QR join code never grants host access. TV projection is read-only and redacts
  secrets. No telemetry or unnecessary personal data.
- Prefer server-owned state and typed commands. Commit database transaction
  before broadcasting updated revision; handle reconnect with fresh snapshot,
  version tracking, idempotency keys and clear status messages. All state
  changes validate on server; never trust browser calculations.
- Single active writer and transactions for quotes, cash, holdings and
  settlement. Integer minor-unit accounting with safe bounds. Use explicit
  ledger/audit history with testable invariants rather than in-memory state.
- Local network access from guests' phones; explicit optional LAN bind address
  and configurable public base URL for QR codes. Avoid exposing host to WAN.
  Document guest Wi-Fi/device isolation and trusted local-network assumptions.
- CI: lint, type checking, unit/integration tests, build, browser smoke tests.
  Ensure runbook supports a backup/restore and an end-of-evening archive.

## Release sequence

1. P0 foundation: scaffold, schema, session/identity, domain rules.
2. P0 core: exchange, game result settlement, player/host/TV views,
   missions, realtime news and market closing.
3. P0 release gate: hardening, LAN deployment, rehearsal and recovery.
4. P1 optional: presentation polish and rehearsal of the implemented opt-in
   optional events, virtual dividends and shareholder meetings/voting (#18).
   Do not block MVP on these.
