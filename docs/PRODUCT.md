# Product specification — Nyårsbörsen

## Experience
The exchange runs all evening, alongside regular physical party games.
The host can record outcomes without digitizing those games. Players scan a QR
code to join from a phone, choose a participant name and a fictional company
name, then receive a starting portfolio. The TV displays the live stock market,
price history, market movers, news, market state, and final awards. It publicly
identifies each company together with its CEO name and identifies investor
rankings and investor awards by the participant's investor name. These public
display names are intentionally disclosed within the party and on the TV; they
must never expose credentials, private portfolios or mission text. Phones show
personal portfolios, trading, private missions and relevant news. The host
has a separate authenticated control panel. A host may also join as a player
using a separate role/session, if desired; admin powers never grant trading
advantages.

The player view shows in-app updates for the market state, announced activities
and recent public events, including the explicitly recorded placements,
shared ties and stock-price impacts of settled activities. While an activity
is active, the TV and player views immediately show the Swedish status
"Handel pausad – aktivitet pågår" together with the public activity name where
available, and buy/sell controls are disabled with clear feedback until the
halt is released. Updates are visible while the app is open; they are not
background push notifications. The ordinary player view does not offer a
one-tap party switch. A player can reset an unavailable session after
confirmation; the host retains the party-switch control.

The TV presents the evening's phase from authoritative party and activity
state. Between activities it shows the normal ten-company trading board,
standings and news. A compact TV header shows the fictional equal-weight
NYÅRS10 market index with its value, signed percentage change and committed
trend. When an activity starts and trading halts, it switches to a
prominent Swedish activity presentation with the activity name, the reason for
the halt and essential market status; the TV can temporarily show the market
overview without changing game state. After results are committed, the TV
briefly reveals the winner or shared winners, recorded placements, actual
committed price impacts, the highlighted top three and remaining placements
compactly, and never shows preview data. The reveal has a clear dismiss action,
respects reduced motion, suppresses competing reporter and news overlays, and
automatically returns to the activity view after a configurable duration;
presentation timers never reopen trading or close an activity. Duplicate
updates, reload and reconnect derive the mode from the authoritative snapshot
and do not replay stale results indefinitely; a fresh tab or restarted TV does
not replay a result whose reveal window has already passed. Closing the market
or ending the game keeps the final award ceremony intact.

## Default rules (configurable before market opening)
- Each participant is the CEO of one company, initialized at 100.00 virtual
  SEK, and separately a personal investor. Company performance and the
  personal investor portfolio remain separate even though one participant
  holds both roles.
- Each player starts with 10,000.00 virtual SEK in cash and zero shares as a
  personal investor.
- Buy and sell whole shares of other participants. No self-trading, shorting,
  margin, borrowing, real money, payouts, or actual securities.
- Use an abstract market maker with unlimited virtual share supply for the
  first version; execute at the current official quote. Trades do not affect
  that quote. No player-to-player order matching in the MVP.
- Share prices rise or fall only from approved performance events and explicit
  game mechanics. Activities can record explicit placements from 1st through
  10th; suggested new-party defaults are 1st +20%, 2nd +10%, 3rd +8%, 4th +6%,
  5th +5%, 6th +4%, 7th +3%, 8th +2%, 9th +1% and 10th 0%. These percentages
  are configurable before the market opens, not fixed business rules. Only
  placements that actually apply need to be recorded, do not require ten
  participants and never infer unrecorded outcomes. With fewer participants
  only applicable ranks can be selected. Ties are explicit and may share a
  placement. Other suggested defaults are an optional last-place penalty
  −10%, approved secret mission +1%, exposed mission −5%, personal record
  +10% and duel victory +5%. Each participant can receive at most five secret
  missions per game by default; the host can configure this limit in the
  market rules before opening. Last place follows the actual activity result and
  is not synonymous with 10th place. The last-place penalty is optional and
  never silently stacks with a rank impact; when both apply, the host explicitly
  chooses which impact applies in the preview, while legacy last-place results
  keep their existing behavior. Existing parties without rank-specific rules
  treat 1st–10th as neutral 0% by default or use the existing explicit custom
  percentage workflow; locked rules and historical settlements are not changed.
  Each activity has a host-selected difficulty that scales preset result
  effects, including ranked placements and an enabled last-place penalty:
  easy ×0.25, normal ×0.5 and hard ×1. The host result screen preselects normal
  for new results, while API callers that omit difficulty keep the legacy
  hard/1× behavior for compatibility. Scaled preset impacts are rounded to the
  nearest whole basis point, half away from zero; preview, settlement and the
  immutable audit record all use that same integer impact. Manually entered
  custom percentages remain exact and are not scaled, and the host result form
  states explicitly that custom percentages ignore difficulty. There is no
  automatic stacking: the host previews every effective effect before confirming
  the settlement, showing the selected placement, company and CEO, base impact,
  scaled effect and old/new stock quote. The host result form is a compact
  ranked-results editor for up to ten participants, with drag-and-drop ordering
  plus accessible tap and keyboard alternatives. The host can move participants
  between ranks, leave some unranked, explicitly share a placement, remove or
  correct assignments and never has last place inferred. Each rank displays its
  configured and scaled impact inline, and the editor shows each configured
  percentage with an example of its price effect. After confirmation the public
  activity news shows the recorded placements and impacts.
- Calculate percentage changes sequentially on current price, using integer
  minor currency units, round half-up to the nearest minor unit. Default
  positive price floor is 1.00 virtual SEK. Event bounds and rules are
  configurable, validated, and visible to players before opening.
- NYÅRS10 is a fictional informational equal-weight index over the registered
  listed companies frozen at market opening. It is the arithmetic mean of each
  company's official quote divided by its own initial quote, multiplied by
  100, so it starts at 100 when the market opens and still works with fewer
  than ten companies. Its history contains only the opening point and actual
  committed quote events, grouped by committed settlement/revision; it never
  shows preview or partial settlement movement. It is a read-only public fact
  available to the optional reporter and never influences quotes, dividends,
  trading, portfolio valuations or awards. Halted and closed games keep the
  latest frozen value, and a new game starts a fresh index.
- Only a host-approved result affects prices. Every change has an immutable
  audit record with timestamp, company, previous/new quote and reason. Trading
  history is never silently rewritten. Corrections are visible, confirmed,
  compensating events, not deletion of past transactions.
- The participant with the highest final net portfolio value wins investor of
  the year. Investor rankings and the investor award display the participant's
  investor name, not merely their company. Other awards: highest company
  percentage gain and most approved secret missions; company awards display the
  company together with its CEO name. Show shared ties rather than arbitrary
  tiebreaks.
- Net value = virtual cash plus sum(quantity × final official share quote).
- Trading is open between activities. Starting an activity automatically
  halts trading in the same committed state transition, so players cannot trade
  on information obtained during the activity; the halt stays in place through
  result entry, preview and settlement. Closing a settled activity or
  cancelling it removes the activity halt and reopens trading only when it was
  open before the activity and no independent manual halt remains. The host
  can still pause or reopen trading manually between activities, but a manual
  reopen is rejected while an activity is active. A permanently closed exchange
  never reopens, and manual halts are never overridden by closing an activity.
  Only one activity can be active per party. Public news displays
  already-committed changes, not preview data.
- The public board shows cumulative shares bought and sold per company since
  the party began while trading is open or halted, without publishing the names
  of individual traders. Anyone with the party link can view these totals; in a
  small party, the timing and totals may still reveal who traded.

## Game lifecycle
1. Host creates a party, optionally from a versioned pre-party template,
   selects reusable Swedish mission packs and rules, and opens registration.
   Templates and mission packs can be edited, previewed, imported and exported
   before the party; personal party and game data stays separate from reusable
   content. Templates preserve optional-event and dividend settings. The
   reusable template and mission-pack catalog and export endpoints are public
   read-only content with no participant or session data; writes, previews and
   imports require a host session, and the host secret is required to create
   parties. Once the market opens, rules and party settings are locked.
2. Players join by scanning a TV QR code, choose company names; names must be
   unique within a session. Host can lock the roster and open the market.
3. Guests invest in others between activities. The host can prepare an
   upcoming activity while trading remains open, then start it to atomically
   halt trading. The host records explicit placements from 1st to 10th for the
   applicable participants, chooses the activity difficulty on the fly,
   previews the selected placements, companies/CEOs, base impacts, scaled
   effects and old/new quotes in one consolidated confirmation, and confirms
   all changes atomically while trading remains halted throughout. After confirming the results the
   public activity news lists the recorded placements and impacts, and the
   host closes the activity (or cancels it explicitly) to release the activity
   halt and reopen trading only if it was open before the activity and no
   manual halt remains. Committed results keep the effects that were settled.
4. Players receive private missions and submit claims. Host approves, rejects
   or records an exposure. Mission status is private; only the approved
   resulting price event is public unless the host explicitly reveals it.
5. The host can announce optional events, conduct a pitch or run a duel.
6. Close the market, snapshot final rankings, reveal awards on TV, export a
   summary, and archive the party. Do not mix subsequent parties with this one.
7. After the market is permanently closed (or archived), the host can start a
   new, independent game from the closed game's host view. The new game gets a
   fresh party identifier, join code, lobby and clean initial market state. By
   default the previous validated rules and reusable template/mission content
   are reused, and the host can adjust them in the new lobby before opening.
   The previous closed game keeps its results, portfolios, audit history,
   exports and saved sessions unchanged; only the host can start it, repeated
   submissions are idempotent, and premature or unauthorized attempts are
   rejected. The host may authorize a "Gå med i nästa spel" link on the closed
   game's TV and player views. Guests join the next game with a new session and
   may reuse their display and company names if they choose; old join links and
   sessions cannot access or mutate the new game.

## Optional Spotify Jam invitation

The host can configure an optional Spotify Jam invitation created by Spotify's
native Jam feature. It appears only in the mobile player view as a link that
opens Spotify's normal invitation flow without requiring a Spotify login inside
Nyårsbörsen; the TV dashboard deliberately shows no Jam panel or music QR code
so the screen stays focused on market information. Only the party host can
configure it, links must be HTTPS on the explicit supported Spotify host
allowlist (`open.spotify.com`), and the server never fetches or redirects
through the link. The invitation is stored per party, omitted from public
views while hidden or removed, and never copied to a new game or a successor
party created after market close. The feature is
optional and independent of the market lifecycle: it never affects share
prices, rankings or the ability to play, and the game works unchanged when no
link is configured, the invitation is hidden or Spotify is unavailable. Spotify's
native now-playing view can be tiled alongside the browser on the TV as a
manual display choice; Nyårsbörsen does not retrieve Spotify metadata, stream
audio, control playback or use undocumented APIs.

## Mission examples
- Get three people to join a voluntary toast (any drink or none).
- Get somebody to say a harmless target word.
- Inspire the group to sing together or start an applause.
- Convince someone of an invented, harmless New Year's resolution.
- Pitch your fictional company to an investor.
- Get someone to share a funny story voluntarily.
- Make up new mission templates without involving embarrassment, deception
  with serious stakes, alcohol intake, or unsafe challenges.
A player may decline or swap a mission without penalty. No drinking penalties,
forced participation, volume requirements, timed drinking, or real wagers.

## Optional market events
Optional events and virtual dividends are disabled by default in the party
rules; the core party works unchanged with all of them off. Before opening the
market, the host can enable each optional event template and virtual dividends
independently in the party rules, and the locked rules remain visible to
players. Existing party rule JSON without these settings is read as disabled.
- Insider information: one selected player learns the next activity category
  (for example knowledge, physical activity or creativity). The category is
  private to that player and the host; it never includes outcomes, final
  results or private quotes. Public news only says that insider information was
  given. For the selected player, the tip remains labelled with its state
  (active, settled, cancelled or skipped); it is never shown to other players
  or in public snapshots.
- Trading halt: the host can explicitly pause or reopen trading with a visible
  reason and public news; trades are blocked while paused. An active activity
  also halts trading automatically and independently of manual holds. A manual
  reopen is rejected while an activity is active, and closing an activity never
  clears a manual halt or a permanently closed market. Price-changing optional
  events are only settled while trading is halted.
- Press conference: a 30-second company pitch with a visible countdown timer
  for the host, selected company, TV and players.
- Temporary alliance/duel: voluntary templates between at least two companies.
  The host records the resulting price change with an impact preview before
  confirmation; only companies in that event can be affected.
- Optional dividends: announced virtual cash payment per share for one
  company, with an explicit record-date holdings snapshot and single
  settlement. The setting is disabled by default and locked when trading
  opens. The host previews the eligible holders and total payout, announces the
  dividend to lock the snapshot, and later settles it atomically. Trades after
  the announcement do not change the snapshot, repeated settlement is
  harmless, and each eligible holder receives exactly
  `quantity × amount per share` once in the virtual cash ledger with a clear
  dividend entry and public news. Dividend actions are unavailable after the
  market closes.
- Shareholder meeting: the host can launch a vote on a harmless, voluntary and
  alcohol-free company challenge from a fixed template. The setting is disabled
  by default and locked when trading opens. Eligibility is snapshotted at
  launch from positive holdings in the target company, excluding the target
  company's own owner; at least two eligible shareholders are required and zero
  or one is rejected. Each eligible participant has one vote and ineligible or
  duplicate votes are rejected. Individual identities and choices are private
  and never projected, though small electorates or turnout timing can still
  allow inference. The target company's owner may decline without penalty,
  always using the server-generated penalty-free sentence. The host can cancel
  or close the meeting, and only the aggregate result is revealed after close;
  a meeting is approved only when yes votes strictly outnumber no votes, ties
  are not approved, and zero votes are allowed. Voting never mutates quotes or
  creates market events; the host can record any actual outcome separately, and
  recording that outcome never changes quotes.

The dividend announcement is visible on the TV and player views. Settled
dividend news names the company and virtual amount per share, the host can
review the stored snapshot, and each player sees the virtual dividend credits
paid into their own cash with an explanation. Open shareholder meetings show
the company, challenge template and state on the TV and host/player views;
players see only their own eligibility and private vote, and aggregate results
appear after the host closes the meeting.

## Optional market reporter

The host can enable an optional fictional market reporter per party, refine
its randomized cadence (default 3–8 minutes), set display time (default 20
seconds, configurable 3–120 seconds), enable quiet mode, trigger a report
manually and dismiss the active report. The TV shows brief, witty, good-natured
Swedish news flashes as an animated, dismissible lower-third overlay that
returns to the normal exchange view, works without audio and respects reduced
motion. When the reporter is enabled and the market closes, the reporter makes
one closing report from public final standings and awards; the TV shows it as an
original space-opera crawl for the configured display time before revealing the
final ceremony and leaderboard. The closing crawl appears only while the market
is closed/archived, never in lobby, open or halted states. Reports are generated
only from committed public facts of the current party and never expose private
mission content, unapproved claims, individual investor holdings/trades,
credentials or private guest data; the closing report may mention public final
leaderboard and award display names already shown on the TV.
Automatic reports—including event-triggered reports—respect the configured
shortest interval and a cooldown, so a busy game does not produce reports more
often than the host's chosen minimum interval. Automatic news interruptions are
suppressed during lobby/join, active result entry or reveal, the closing
ceremony and quiet mode. The reporter has no authority to trade, change quotes, approve missions,
control the host panel or mutate game state, and scheduling or inference
failures never block trading, settlement, game progress or awards. External
inference is disabled by default; the optional server-side model may be OpenAI
GPT-6 Luna through the official API or a self-hosted OpenAI-compatible provider.
Without a model, or whenever a model fails or produces invalid or unsafe text,
a deterministic Swedish template assembled from public facts is used. Host
settings and bounded history are server-side in-memory state and reset to
disabled defaults on server restart.

The host can launch, cancel, skip or settle optional events without affecting
unrelated results. Every command is transactional and idempotent: retrying a
command with the same key and input returns the original receipt, while a
different key cannot create a duplicate adjustment. Insider and press-conference
settlements return no-price-change receipts and still require a fresh expected
revision check. Duel and alliance events require a halted market, show an impact
preview before confirmation and only affect selected participating companies.
Launch, cancellation, skip and settlement are shown in public event news;
cancelling or skipping never changes quotes. Event templates and play are
voluntary and work without alcohol.

## Portfolio returns and rank movement

The TV leaderboard shows each personal investor's public net portfolio value in
virtual SEK together with a clearly labeled signed percentage return relative
to the party's configured starting virtual cash (`initialCash`, 10,000.00
virtual SEK by default). The return is derived from the authoritative
marked-to-market net value using exact integer minor units:
`(net value - starting cash) / starting cash`, rounded half away from zero to
whole basis points (hundredths of a percent). It is display-only and never
changes portfolio valuation, trading or awards. When configured starting cash
is zero no percentage is invented; a neutral dash is shown instead. Only the
public investor name, company name, net value, derived percentage and rank
movement are projected; holdings, cash breakdowns, quantities and trades stay
private.

Ranking movement compares the current public leaderboard with the committed
leaderboard snapshot of the most recently completed activity. A completed
activity is a settled activity that the host closes while the market is not
closed; closing it captures an immutable snapshot atomically in the same
transaction. Announcing, starting or settling an activity, cancelling an
activity, browser refresh and reconnect do not create or change the baseline.
Before any completed activity snapshot exists, no movement indicator is shown.
Once one exists, rows show a neutral (`= 0`), up (`▲ +N`) or down (`▼ −N`)
indicator with signed text and an accessible Swedish label, so color alone
never conveys movement. Ranks use competition ranking on both the current and
baseline leaderboards: investors with equal net values share a rank and the
next rank skips, including ties across the baseline boundary. Movement is the
baseline rank minus the current rank, so unchanged positions explicitly show
neutral. A missing, malformed or different-roster baseline shows no indicator
instead of inventing movement. Permanent market closure freezes the
authoritative final standings; later activity lifecycle changes do not alter
their displayed values or movement. The ten-person TV layout keeps the value,
return and compact movement indicator on each row, and live updates, reload
and reconnect derive identical values from the committed snapshot.

## Visual identity
Original premium Swedish exchange / New Year gala styling: dark navy and
charcoal, cream typography, a subtle metallic accent, red/green gains/losses
supported by signs and accessible text. Large readable TV dashboard with
ticker, market open/closed state, compact NYÅRS10 index value with signed
change and trend, QR/lobby, dramatic but brief news animation,
price charts, standings and final ceremony. The main TV dashboard fits all ten
companies and all ten investor standings simultaneously at 1920×1080 and
1366×768 without horizontal scrolling, clipping, overlap or vertical scrolling
at the target fullscreen size. It prioritizes the stock board, leaderboard,
market state and concise news ticker over non-essential decoration. Company
history charts use committed price points with timestamps (the revision-0
initial quote, quote events and current quote), drawing step-style changes on
a shared time scale across companies and a shared symmetric percentage-change
domain from each company's initial quote with a sensible minimum (±5% minimum)
for meaningful visual comparison without fabricated volatility. Charts show
the initial/reference baseline, a marked last price and direction, stay flat
when prices are unchanged, update in realtime after settlement, and expose
accessible labels and forced-colors support; the price and percentage columns
remain authoritative. The TV header has no sound or motion toggle buttons and
never enables sound silently; motion follows the operating system's
`prefers-reduced-motion` setting and the board remains fully readable and
operable with motion reduced. Reporter and news overlays are temporary and do
not displace the ten-row layout. Activity and result presentations replace the
board content without changing the header, carry clear dismiss and return
controls, fit up to ten participants at 1920×1080, honor reduced motion, and
suppress the reporter overlay while important results are shown. The live news ticker shows only recent
meaningful committed public events from the existing public event projection –
activity announcements and results, notable stock changes, market status
changes, substantial aggregate developments, public dividend announcements and
generic mission effects – never secret mission text, private investor data,
unapproved results or credentials. Items are de-duplicated by stable event
identity; only identical generic mission lines are aggregated, into one item
with a count and the newest revision and time, so repeated secret-mission
effects never render as repetitive meaningless text. Market status changes and
activity results get a bounded priority boost: the newest two critical events
stay visible while the remaining slots go to the newest events of any kind, so
dividends and missions are never starved out and critical halts or results are
never buried. The strip orders selected events newest first. Zero, one or many
events never produce duplicate, empty or repetitive placeholder loops: a calm
empty state appears without news, a single short event is displayed once
statically while a longer or richer single event scrolls, and several events
scroll in a compact fixed-height strip that stays legible at TV distance.
Long event text is capped in the scrolling strip while the full text remains
available in the reduced-motion list, multi-company events show the largest
move with "+N bolag" context, and times are human-readable Swedish. The
ticker never alters the market or blocks the dashboard, and the optional AI
reporter keeps its own temporary overlay. A screen-reader status region
announces market and public result updates, and full-screen mode has clear
enter/exit handling.
The TV board carries a small
accessible Swedish navigation to the player and host views that keeps the
active party, so a round trip from the board returns to the same board.
Browsers keep one saved session per party and role, so switching parties never
overwrites another party's session and links without a party parameter reopen
the party saved last. The host retains "Byt sällskap", which leaves the
current view without deleting saved sessions; the ordinary player view has no
party-switch button and removes an unavailable session only after
confirmation. Saved sessions are removed only through their own confirmed
"Rensa" action, which keeps every other party and the other role intact and
warns a player that the private recovery code is removed. A party-scoped host
link with no matching saved session shows Swedish guidance and the host
recovery flow instead of a create-new-party default, with a route back to the
saved session. Party-scoped links reject a join code from another party with a
Swedish error before any join or recovery is submitted. Accepting or restoring
a party adopts it in the active scope, navigation and address without a
reload, so refresh and the board link keep it; if the address rewrite fails, a
Swedish notice says so while navigation still follows the party. The host link
opens the host view directly by design: host actions still need the host
password, but on a shared browser with a stored host session the controls open
right away, so run the TV/audience board on a dedicated browser or device. Keep
mobile UI practical, responsive and fast. The TV header and player view show
the current game name and join code so guests can tell which game they are
viewing when earlier saved sessions remain available. Swedish UI copy, SEK
clearly marked as virtual; code/docs in English.

## Success criteria
A complete rehearsal with simulated players, a TV browser, and host:
join -> trade -> start an activity (automatic halt) -> record and settle a
physical game -> close the activity (automatic reopen only when safe) ->
private mission approval -> price/news/portfolio updates -> close -> show
awards -> start a new game -> join the next game -> open the next market.
No duplicate settlement, negative cash, overselling, leaked private missions,
or trades during a halt or active activity. A reload or restart preserves the
market, the active activity halt and its public status, and the closed game
remains available while the new game runs separately.
