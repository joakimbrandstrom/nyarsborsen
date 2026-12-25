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

For LAN guests, build the app and start it on a trusted network:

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
