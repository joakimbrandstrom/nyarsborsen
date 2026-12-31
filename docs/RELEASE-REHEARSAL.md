# Release rehearsal

Run this checklist against a disposable database before a real event. Use
fictional names and virtual money only. Do not seed or rehearse against a live
party database.

## Before enabling public names on an existing party

This version publicly shows participant names on the TV: each company is shown
with its CEO name, investor rankings and the investor award show investor
names, and company awards show the company and CEO names. Names are also visible
to other participants in the party. Before enabling this version on a party
where participants have already joined, the host must notify everyone already
joined that names will become public on the TV and visible to others, and
confirm that they accept the disclosure. Do not roll out this version to live
parties or rewrite existing party data or stored final results. Hosts control
when to enable it; the join form also shows the public-name notice before a new
participant joins.

## Automated rehearsal

The Playwright scenarios build the application, start the production server
against a temporary SQLite database, and create host, TV and fictional player
views. They exercise joining, trading, starting an activity with its automatic
trading halt, activity result settlement, closing or cancelling the activity
with safe reopen, manual halts, private mission approval, refresh, closing,
awards, host reporter controls with the dismissible reduced-motion TV overlay
in no-LLM mode, and server restart recovery. A dedicated scenario also exercises
close -> start new game -> adjust rules -> join the next game from the old
views -> open -> server restart while checking that both games and their saved
sessions remain separate. A focused music scenario verifies host-only Spotify
Jam configuration, live player-view updates, absence of any Jam panel or music
QR on the TV dashboard, hide/show/remove behavior, mobile link attributes and
rejection of non-Spotify links. The suite also checks mobile/TV horizontal overflow,
accessible
names for key controls, QR alternative text, a board-to-player-and-back round
trip that keeps the active board party and 44px navigation touch targets at
phone widths, session isolation, wrong-party rejection, recovery, explicit
refresh and a 10-second page-navigation smoke limit. A dedicated TV scenario
checks the ticker and screen-reader status region, 44px controls, absence of
sound/motion toggle buttons from the main TV header, a fresh browser honouring
OS reduced motion, reconnecting status visibility, full-screen enter/exit when
supported, and readable TV hierarchy/overflow at 1920×1080, 1280×720 and 320px
widths with motion off. A ten-participant scenario seeds realistic rising,
falling and flat histories with long names and populated news, verifies the
guarded ten-player demo seed, asserts all ten quote rows and ten standings fit
at 1920×1080 and 1366×768 without scrolling, clipping or overlap, verifies
temporary reporter overlays do not displace rows, checks realtime chart/quote
updates after settlement plus reload, and checks player and host views
(including market lists and ten-company activity placement selection) at phone
width. Assertions wait for application state; they do not use fixed delays as
proof of correctness.

The dedicated ten-participant rehearsal
(`apps/web/e2e/ten-participant-rehearsal.spec.ts`) uses a fresh temporary
SQLite database and separate host, TV and ten fictional player browser
sessions. It exercises QR/code onboarding, a trade, a manual halt with direct
API trade rejection, an automatic activity halt, ranked 1st–10th physical-game
settlement with result reveal and ticker, automatic reopen, private mission
approval with privacy checks against the TV and all other players, reloads,
ten-row/ten-standing TV layout at 1920×1080 and 1366×768, reduced-motion,
keyboard/focus, label, contrast, 44px control and 10-second navigation smoke
checks, phone layouts at 390px and 320px with ten participants, final awards
with all ten final standings reachable through the ceremony pager, two server
restarts, fresh-browser host recovery, TV reconnect status, all ten saved
player sessions, and starting/joining/isolating a separate new game. It also
verifies #88 portfolio returns and ranking movement (no indicator before a
completed-activity baseline, signed text and accessible labels after the
completed activity, flat movement after the small mission quote change, frozen final
standings and fresh new-game state, and privacy of holdings/cash/trades) and #89
NYÅRS10 index/trend (absent in lobby, 100 at opening, changes only after
committed quote events, frozen through closure/restart/reconnect, fresh for a
new game, and fitting inside the header at both TV sizes). It captures
refreshed `test-results/ten-rehearsal-tv-1920x1080.png`,
`test-results/ten-rehearsal-tv-1366x768.png`,
`test-results/ten-rehearsal-final-awards-1920x1080.png` and
`test-results/ten-rehearsal-final-awards-1366x768.png`.

```sh
npm ci
npx playwright install chromium
npm run test:e2e
```

CI installs Chromium and its Linux dependencies before running the same test.
The test owns and removes its temporary database directory.

## Manual party rehearsal

1. Use a disposable database and a trusted local network. Start the server and
   check `/health` from the host, a phone and the TV browser.
2. Create a party from `/host`. For the actual ten-participant party, join from
   ten separate player sessions/devices (use at least three for a smaller
   rehearsal); the automated simulation verifies ten, but actual phones and
   the TV still need the manual check below. Confirm the join form shows the
   Swedish public-name notice beside the player-name field, the TV shows each
   company with its CEO name and the host sees each player. If participants
   were already joined before enabling this version, confirm the host notified
   and received acceptance from them as described above.
3. Open trading. Buy and sell a small number of shares. Confirm the virtual
   cash, holdings and quote history update, then halt trading manually and
   confirm a player cannot trade while halted. Confirm the player view displays
   the market-state update and has no ordinary "Byt sällskap" button. Reopen
   trading manually and confirm trading works again.
4. Announce a physical activity while trading remains open. Start the
   activity and confirm trading halts automatically without a separate host
   action: both buy and sell are disabled on player views, direct API trade
   requests are rejected, and the TV and player views immediately show
   "Handel pausad – aktivitet pågår" together with the public activity name.
   Confirm the result form shows each configured result percentage with an
   example price effect and explains that custom percentages ignore difficulty,
   choose a difficulty (normal is preselected; easy, normal or hard) for preset
   results or enter an exact custom percentage, and record explicit placements
   only for applicable ranks (for example 1st through 3rd with three players,
   10th only when the roster has at least ten participants). Preview the result
   and confirm it shows the selected placement, company and CEO, base impact,
   scaled effect and old/new stock quote. Confirm ties share a placement,
   duplicate company assignments are rejected, a 10th-place result is not
   treated as last place, and when a company is both placed and marked last the
   host explicitly chooses either the placement impact or the last-place penalty
   without stacking. Settle and confirm preview and settlement keep trading
   halted, the public activity news and player/TV views display the recorded
   placements and impacts including first-place winners or tied winners, and the
   host, players and TV show the resulting market state. These alerts are
   in-app only, not background phone notifications.
5. Try a manual reopen while the activity is still active and confirm it is
   rejected with a clear Swedish explanation. Close the settled activity and
   confirm trading reopens automatically only because it was open before the
   activity. Repeat with a manual halt left in place (both before and during an
   activity) and confirm closing the activity leaves the market halted. Repeat
   with an explicitly cancelled active activity and confirm the same halt and
   reopen rules. Confirm a permanently closed market never reopens after an
   activity closes. Reconnect or reload a player and the TV view during an
   active activity and confirm the halt status and disabled trading recover.
   Then assign a voluntary mission, claim it, and approve it from the host.
   Confirm the text stays private to that player and the host unless the host
   explicitly reveals it.
6. Refresh host and player views. Close the market and confirm the TV shows
   investor names in final standings and the investor award, plus company names
   with their CEO names for the company awards.
7. Restart the server against the same database while an activity is active
   at least once if practical. Recover the host and player sessions; confirm
   the active activity halt, public activity status, disabled trading and
   later close/reopen behavior recover, then confirm the closed market, mission
   decision, history and final awards remain available.
8. From the closed host view, press **"Starta nytt spel"**, confirm the dialog,
   and choose a name and whether the old views should show **"Gå med i nästa
   spel"**. Confirm the host is redirected to a new lobby with a fresh party ID
   and join code, no participants and clean initial state, while the old
   game's final results, history and export are unchanged. Repeat the
   confirmation or double-submit against the same game and confirm no duplicate
   game is created. Confirm an open/halted game and unauthorized player or
   foreign host requests cannot restart it.
9. Wait briefly without reloading the old TV and player views. If the host
   authorized the next-game link, confirm it appears with the new join code
   and that the link opens the new join form without old credentials. Join the new game (optionally reusing
   the same display and company names), adjust the new rules/settings in the
   lobby before opening if desired, and open the new market. Confirm old
   sessions still open the old closed game, new sessions target only the new
   game, and old join links cannot join the closed game. If the old game had a
   Spotify Jam link, confirm the successor party starts without it because
   music settings are per-party and are not copied on restart.
10. Restart the server again and confirm both the closed game and the new game
    remain reachable with separate saved sessions, that the host can still
    reach the new lobby, and that the old TV/player next-game link visibility
    survives the restart.
11. Optional market reporter (exercise the no-LLM mode by leaving all
    `REPORTER_LLM_*` variables unset, then repeat if a local OpenAI-compatible
    model is configured). In the host view, confirm **"Börsreportern"** starts
    disabled. Enable it, choose a short frequency (for example 1–2 minutes),
    enable quiet mode and confirm no automatic report appears after the interval
    and while the market is in the lobby, halted/active result entry or closed
    award ceremony. Turn quiet mode off, open the market, trigger a report with
    **"Skicka rapport nu"**, and confirm the TV shows the lower-third overlay
    with a grounded Swedish headline, report and public company/market change,
    readable at 16:9 without horizontal overflow. Confirm a second trigger
    during the cooldown is rejected, trigger again after the cooldown, and
    confirm the TV's **"Dölj rapport"** button and the host's **"Dölj aktuell
    rapport"** button each hide the overlay. Confirm repetitive or burst
    triggers do not queue, multiple TV connections show the same report without
    duplicate generation, and reconnecting a TV during the display window
    recovers the active report from bounded snapshot history. Trigger a game
    result or price movement after closing an activity and confirm an event
    report appears once, while prices, standings and awards are unchanged by
    the reporter. Restart the server and confirm the reporter resets to
    disabled defaults and clears its in-memory settings, history, dismissals,
    trigger receipts and scheduling state while game state remains intact. If testing a local model,
    verify `REPORTER_LLM_BASE_URL`/`REPORTER_LLM_MODEL` validation, bounded
    timeout, fallback when the model endpoint is stopped or returns invalid
    text, and that no `REPORTER_LLM_API_KEY` appears in browser traffic,
    snapshots or logs. Treat `REPORTER_LLM_BASE_URL` as trusted operator
    configuration and point it only at a local endpoint you control; only
    public committed facts (including public news reasons) are sent, and
    numeric grounding is a global fact-set check rather than per-company
    attribution.
12. Optionally rehearse the Spotify Jam invitation. In the host view, add a valid
    `https://open.spotify.com/...` invitation copied from Spotify's native Jam
    flow (for the live party, the host needs Spotify Premium and in-person
    guests need the normal Spotify app/account and network access), then
    confirm the TV shows no Jam panel, heading or music QR, and that the player
    view link opens the same native invitation in the normal Spotify app flow
    without logging in to Spotify inside Nyårsbörsen. Replace, hide, show and
    remove the invitation and confirm the player view updates live and a
    hidden/removed link disappears.
    Confirm a non-Spotify URL (for example `https://example.com/x`) is rejected
    without changing state, and confirm the game and trading continue unchanged
    while the invitation is hidden or Spotify is unavailable. For Spotify's own
    now-playing view, tile the native Spotify desktop window beside the browser
    on the TV; Nyårsbörsen does not fetch metadata or control playback.

13. Check the host and player views at phone width and the TV view at the
    display's actual resolution. Use keyboard-only navigation, verify visible
    focus, readable zoomed text, labeled controls and meaningful QR alternative
    text. On the TV, confirm the market state, quotes, standings and ticker
    remain clear from across the room without clipped UI at 1080p and 720p,
    that the ticker moves and result/quote changes animate briefly, and that the
    live standings and news remain correct while an animation runs. Confirm the
    main TV header has no **"Ljud på/av"** or **"Rörelse på/av"** buttons and
    that no audio starts automatically. Confirm the OS/browser
    `prefers-reduced-motion` setting turns motion off and that the board stays
    fully readable and current with reduced motion, that
    **"Helskärm"/"Avsluta helskärm"** enters and exits full screen, that the
    header keeps direct/reconnecting/disconnected status visible, and that all
    ten company rows and ten standings fit without scrolling, clipping or
    overlap at the target TV resolution (1920×1080 and 1366×768). Confirm each
    company history chart shows the initial baseline, step changes from real
    committed points, a marked last price and direction, stays flat for
    unchanged quotes, and updates after settlement without a page reload. Verify
    Swedish control labels, visible focus, screen-reader status updates,
    sufficient contrast and meaningful chart/QR alternative text. The automated
    test is a smoke check, not a full WCAG audit.
14. Record the browser/device, app commit, rehearsal date, failures and follow-up
    actions. Do not mark the release ready while a P0 acceptance check fails.

Note: the TV board's "Värd" link opens the host view directly by design. Host
actions still require the host password, but on a shared browser with a stored
host session the controls open immediately. Run the TV/audience board on a
dedicated browser or device, separate from the host browser. Browsers keep one
saved session per party and role; a bare link reopens the party saved last and
the saved-session list reopens any saved party directly. The host's "Byt
sällskap" keeps the saved session and leaves the party scope, so scoped-link
code protection applies only until the switch. The ordinary player view has no
"Byt sällskap" button and removes its unavailable session only through the
confirmed reset; clearing a saved session is an explicit confirmed per-party
"Rensa" action that never touches other parties or the other role and warns a
player about the private recovery code. A party-scoped host link without a
matching session shows guidance and the recovery flow, and never offers
create-new as the default. A party-scoped link rejects a join code from
another party with a Swedish error before joining or recovering. Accepting or
restoring a party adopts it in the scope, navigation and address without
reloading; if the address rewrite fails a Swedish notice appears and
navigation still points at the new party.

## Manual LAN/device rehearsal checklist (ten participants)

These checks use the actual TV and representative phones on the trusted party
LAN. Leave them unchecked until performed; automated browser simulations do
not satisfy them and are not a claim of live-device validation.

- [ ] Actual TV (target 1920×1080 and 1366×768) and at least two representative
      phones (one small phone and one larger phone) open `/health`, `/host`,
      `/tv` and `/play` on the fixed LAN origin.
- [ ] TV/host QR onboarding works on actual phones; ten participants can join
      (or a smaller rehearsal uses at least three) and all ten names/companies
      are visible and selectable without clipping on phones.
- [ ] All ten company rows, ten standings, charts, ticker and result/activity
      views fit the TV at both target resolutions without scrolling, clipping
      or overlap; verify from across the room and with OS reduced motion.
- [ ] Host recovery from a fresh browser/device after a server restart using
      the party code and host password; TV/player reconnect status is visible
      after a network interruption and recovers without stale halt/trading
      state.
- [ ] Manual halt and automatic activity halt reject direct trades; settle a
      physical game with 1st–10th placements, ties and explicit last-place
      choice and check the result reveal/ticker; verify reopen rules (manual
      hold preserved, permanent closure protected).
- [ ] Private mission text remains private on all devices and the TV until
      approved or explicitly revealed; approval updates prices, news and
      portfolios.
- [ ] Close the market, verify ten-investor final standings and awards, then
      start a separate new game and join from an old view; old results and
      sessions remain isolated. Restart and verify both games remain reachable.
- [ ] Keyboard-only navigation, visible focus, labels, screen-reader status,
      contrast and QR/chart alternative text checked on actual TV/phone
      browsers (the automated smoke is not a full WCAG audit).
- [ ] Record TV/phone models, browser versions, app commit, date, failures and
      follow-up actions.

## Contingency and backup/restore

- Keep the host awake on a trusted non-isolated LAN and use the fixed LAN
  origin for QR codes and links. If guest Wi-Fi isolates devices, move the TV,
  host and phones to a network that allows local device-to-device connections
  or adjust guest-network policy. Have the six-character join code and host
  recovery code ready in case a phone camera or QR fails.
- If the server restarts or crashes, start it against the same SQLite database
  and volume, check `/health`, recover the host from `/host` with the code and
  host password, and reload the TV and player views. An active activity halt,
  market state, mission decisions and final results are persisted in SQLite;
  the optional market reporter intentionally resets to disabled defaults.
- Before the party and before risky maintenance, take a consistent online
  backup with
  `sqlite3 data/nyarsborsen.sqlite ".backup 'data/nyarsborsen-backup.sqlite'"`
  and verify
  `sqlite3 data/nyarsborsen-backup.sqlite "PRAGMA integrity_check;"` prints
  `ok`. Restore only to a separate database path
  (`DB_PATH=data/nyarsborsen-restore.sqlite npm start`), verify `/health` and
  the recovered host/player state, and leave the original database untouched
  until the restored copy is confirmed. Backups contain participant display
  names, game history and session-token hashes: store them offline with
  restricted access and never log or share secrets.
- If internet or the optional Spotify Jam is unavailable, the core market,
  trading, missions and awards continue to work offline; hide or remove the
  Jam invitation if needed. If the TV browser fails, open the same
  `/tv?party=...` link on a backup laptop/browser or use the host view, and
  use the host's JSON export before any reset. Do not delete the live database
  to recover a party.

## Automated rehearsal record

Recorded for this branch on 2026-12-31 (macOS, Node v24.24.0, Playwright
Chromium headless shell, fresh temporary SQLite databases). Tested code commit:
`d28ce1fad9ea93a15b9cc97f7d8a2e54f3a02460`; documentation-only updates follow
that commit.

| Command                                 | Result                                                    |
| --------------------------------------- | --------------------------------------------------------- |
| `npm ci --ignore-scripts`               | Passed (dependencies installed)                           |
| `npm run lint`                          | Passed                                                    |
| `npm run format:check`                  | Passed                                                    |
| `npm run typecheck`                     | Passed                                                    |
| `npm test`                              | Passed (45 files, 313 tests)                              |
| `npm audit --omit=dev`                  | Passed (0 vulnerabilities)                                |
| `npm run build`                         | Passed                                                    |
| `npm run test:e2e`                      | Passed (23 tests, 1.8m)                                   |
| Targeted ten-participant Playwright run | Passed (1 test, 27.9s)                                    |
| `node scripts/compose-smoke.mjs`        | Not run locally (Docker work out of scope; PR CI runs it) |

Performed checks:

- Ten fictional participants joined through the code/QR onboarding path; host
  and TV QR images, accessible names, join code and 10 participant rows were
  verified. All ten player views and the host view were checked at phone
  widths (390px, plus 320px for the long-name player) without horizontal
  overflow, with 44px trade controls.
- Trading, manual halt, direct API trade rejection (HTTP 409), resume and
  automatic activity halt with direct API trade rejection were verified.
  Ranked 1st–10th settlement at hard difficulty produced the expected first
  (+20%), second (+10%) and tenth (0%) quote changes, an incremented history
  chart point, the TV result reveal, ticker and player alert history, and
  automatic reopen only after closing the activity.
- Private mission approval was verified against the TV and all other nine
  player views (no text leak), then refreshed for the owning player and host,
  with portfolio value, quote and news updates verified.
- Portfolio returns and ranking movement (#88) were verified against public
  snapshot values and exact starting-cash arithmetic. Before the completed
  activity baseline existed, rows showed no movement indicator; closing the
  settled activity created the baseline (all ten flat), the 1% mission quote
  change kept all ten rankings flat with zero movement and Swedish accessible
  labels, and final standings stayed frozen and identical through pager,
  reload, server restart, reconnect and new-game isolation. Mixed up/down/flat
  signed movement remains covered by `leaderboard.spec.ts`. Public snapshots
  contained no holdings, cash breakdowns, quantities or trades.
- NYÅRS10 index/trend (#89) was verified end to end: absent in the lobby, 100.00
  at opening with 1 point and 10 frozen members, unchanged by trades, manual
  halt, activity start and preview, 105.90 (+5.90, 2 points) after the committed
  ranked settlement, 106.01 (+6.01, 3 points) after the mission quote change,
  frozen through closure/reload/reconnect/restart, and fresh at 100.00 with 1
  member and no movement baseline in the new game. The index box stayed inside
  the header and fit without overflow at 1920×1080 and 1366×768.
- TV screenshots captured at 1920×1080 and 1366×768:
  `test-results/ten-rehearsal-tv-1920x1080.png`,
  `test-results/ten-rehearsal-tv-1366x768.png`,
  `test-results/ten-rehearsal-final-awards-1920x1080.png` and
  `test-results/ten-rehearsal-final-awards-1366x768.png` (gitignored local
  artifacts). All ten quote rows and ten standings fit without clipping,
  overlap or scrolling; final awards showed all three awards and all ten
  final standings were reachable through the ceremony pager.
- Reduced motion, keyboard focus, Swedish labels, QR/chart alternative text,
  screen-reader status and contrast smoke checks passed with ten participants;
  the slowest measured page navigation stayed below the 10-second limit.
- Two server restarts preserved the host session, recovered a fresh browser
  host with code + password, restored the TV reconnect status and all ten
  player sessions, and kept mission/closed-market state. Starting a new game,
  joining it from an old view, adjusting lobby rules, rejecting old host/player
  tokens against the new party (HTTP 401/403), and keeping both games separate
  after restart all passed.

Remaining issues and follow-ups:

- #88 and #89 are now integrated on this branch and covered by the automated
  ten-participant rehearsal (initial/no-baseline state, settlement/quote
  changes, ties/flat/up/down indicators, final freeze, reload/reconnect/restart
  and fresh new-game state); no known #88/#89 issues remain from this run.
- The manual LAN/device checklist, actual TV/phone rehearsal, backup/restore
  copy test and Docker Compose smoke have not been performed in this automated
  session. Browser coverage is Chromium headless simulation only and is not a
  full WCAG audit.

Readiness decision: the automated rehearsal scope passes and no concrete
application bug was found, but final release readiness is **not** claimed
until the manual LAN/device rehearsal, physical TV/phone checks, backup/restore
test and remaining P0 gate items are completed and recorded.

## Release gate

- [ ] `npm run lint`
- [ ] `npm run format:check`
- [ ] `npm run typecheck`
- [ ] `npm audit --omit=dev`
- [ ] `npm test`
- [ ] `npm run build`
- [ ] `npm run test:e2e`
- [ ] `node scripts/compose-smoke.mjs`
- [ ] Manual LAN, phone, TV, keyboard and restart rehearsal completed.
- [ ] Host notified already-joined participants before enabling public names.
- [ ] Backup and restore tested using a copy; original party data left intact.
- [ ] No unresolved P0 issues or private mission text exposed without approval.
- [ ] Automatic activity halts, manual-hold preservation, final-closure protection and TV/player status verified in rehearsal.
- [ ] Ranked 1st–10th results, applicable-rank limits, ties, explicit last-place choice and public placement/impact display verified in rehearsal.
- [ ] Optional Spotify Jam invitation add/replace/hide/show/remove, no TV panel or music QR and player link verified; game unaffected when hidden or Spotify unavailable.
- [ ] TV ten-company/ten-investor layout, history charts, ticker, result animations, full-screen handling, OS reduced-motion behavior, no TV sound/motion controls, screen-reader labels/status and contrast verified at 1080p and 1366×768 with motion reduced.

For a manual seeded lobby, follow the guarded `seed-demo.mjs` (three players) or
`seed-demo-ten.mjs` (ten players with rising, falling and flat histories and
populated game news) commands in the README. Both create a new party and do
not delete or modify existing parties.
