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
creates and cleans up an isolated project with a fictional party.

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

Run the CI checks locally with `npm run lint`, `npm run format:check`,
`npm run typecheck`, `npm test` and `npm run build`.
