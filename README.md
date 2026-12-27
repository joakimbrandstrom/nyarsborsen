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

## LAN security and recovery

This app is designed for a trusted, isolated party LAN, not the public internet.
Keep the server bound to loopback unless guests need LAN access, use a strong
`HOST_SECRET`, and do not forward its port from a router. Anyone with LAN
access can see the public party projection and attempt to join an unlocked
party. Host and player sessions are bearer credentials: the browser stores
them in local storage, so protect shared devices and clear the site data when
finished. The server stores only session-token hashes. Use HTTPS if the LAN is
not trusted against eavesdropping.

Joins are limited to 30 requests per minute per client IP; player recovery to
10; host creation and host-session recovery to 10 combined; and other POST
commands to 120. Override these per-minute defaults for trusted self-hosting
with:

```sh
RATE_LIMIT_JOIN_PER_MINUTE=30
RATE_LIMIT_HOST_AUTH_PER_MINUTE=10
RATE_LIMIT_RECOVERY_PER_MINUTE=10
RATE_LIMIT_MUTATION_PER_MINUTE=120
```

Unset variables keep their defaults. Values must be finite positive safe
integers; invalid values stop server startup. When using Docker Compose,
explicitly pass any overrides into the container's environment; setting them
only in the host shell or Compose interpolation file does not do that.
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

After closing a market, an authenticated host can archive its party by posting
`expectedRevision` and an `idempotencyKey` to
`/api/parties/:partyId/archive`; this is retry-safe and preserves the results,
history and sessions. Archiving is not deletion. There is intentionally no
per-party delete endpoint because the database enforces immutable audit
history. To discard all parties, stop the server and remove the database and
its SQLite `-wal`/`-shm` sidecars only after creating and verifying an offline
backup. This is a whole-database reset, not selective deletion.

Run the CI checks locally with `npm run lint`, `npm run format:check`,
`npm run typecheck`, `npm test` and `npm run build`.
