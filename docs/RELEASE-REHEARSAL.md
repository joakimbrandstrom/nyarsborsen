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

The Playwright scenario builds the application, starts the production server
against a temporary SQLite database, and creates a host, TV view and three
fictional players. It exercises joining, trading, starting an activity with
its automatic trading halt, activity result settlement, closing or cancelling
the activity with safe reopen, manual halts, private mission approval, refresh,
closing, awards and server restart recovery. It also checks mobile/TV
horizontal overflow, accessible
names for key controls, QR alternative text, a board-to-player-and-back round
trip that keeps the active board party and 44px navigation touch targets at
phone widths, session isolation, wrong-party rejection, recovery, explicit
refresh and a 10-second page-navigation smoke limit. Assertions wait for
application state; they do not use fixed delays as proof of correctness.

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
2. Create a party from `/host`. Join from at least three separate player
   sessions. Confirm the join form shows the Swedish public-name notice beside
   the player-name field, the TV shows each company with its CEO name and the
   host sees each player. If participants were already joined before enabling
   this version, confirm the host notified and received acceptance from them as
   described above.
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
   results or enter an exact custom percentage, preview the price changes, and
   settle. Confirm preview and settlement keep trading halted, the player view
   displays the new activity and explicitly recorded first-place winner or tied
   winners, and the host, players and TV show the resulting market state. These
   alerts are in-app only, not background phone notifications.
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
8. Check the host and player views at phone width and the TV view at the
   display's actual resolution. Use keyboard-only navigation, verify visible
   focus, readable zoomed text, labeled controls and meaningful QR alternative
   text. The automated test is a smoke check, not a full WCAG audit.
9. Record the browser/device, app commit, rehearsal date, failures and follow-up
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

For a manual seeded lobby, follow the guarded `seed-demo.mjs` command in the
README. It creates a new party and three fictional participants and does not
delete or modify existing parties.
