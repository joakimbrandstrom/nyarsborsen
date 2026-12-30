import console from "node:console";
import process from "node:process";
import { URL } from "node:url";

const baseUrl = new URL(process.env.NYARSBORSEN_URL ?? "http://127.0.0.1:3000");
const isLoopback =
  baseUrl.hostname === "localhost" ||
  baseUrl.hostname === "127.0.0.1" ||
  baseUrl.hostname === "[::1]";
if (
  baseUrl.protocol !== "https:" &&
  !(isLoopback && baseUrl.protocol === "http:")
) {
  throw new Error("NYARSBORSEN_URL must use HTTPS unless it targets loopback.");
}
const expectedConfirmation = isLoopback
  ? "I_UNDERSTAND"
  : `I_UNDERSTAND:${baseUrl.origin}`;
const publicBaseUrl = new URL(
  process.env.NYARSBORSEN_PUBLIC_BASE_URL ?? baseUrl,
).origin;
const hostSecret = process.env.HOST_SECRET;

if (process.env.DEMO_SEED_CONFIRM !== expectedConfirmation) {
  throw new Error(
    `Set DEMO_SEED_CONFIRM=${expectedConfirmation} to create demo data for ${baseUrl.origin}.`,
  );
}
if (!hostSecret) {
  throw new Error("Set HOST_SECRET to the rehearsal server's host password.");
}

async function request(path, { method = "POST", body, token } = {}) {
  const response = await globalThis.fetch(new URL(path, baseUrl), {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: globalThis.AbortSignal.timeout(10_000),
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(
      result.message ?? `Request failed with HTTP ${response.status}.`,
    );
  }
  return result;
}

const participants = [
  { name: "Snöflingan", companyName: "Flinga AB" },
  { name: "Norrskenet", companyName: "Polaris AB" },
  { name: "Gnistret", companyName: "Gnista AB" },
  {
    name: "Midvintersolens Väktare och Sagoberättare",
    companyName: "Isprismornas Förvaltningsbolag AB",
  },
  {
    name: "Kometen över Taken",
    companyName: "Stjärnfall och Sällskap Aktiebolag",
  },
  {
    name: "Vintergatans Herre",
    companyName: "Vintergatans Småbryggerier AB",
  },
  {
    name: "Frostvindens Drottning",
    companyName: "Frostvindens Teknik och Design AB",
  },
  {
    name: "Lyktan i Fönstret",
    companyName: "Lyktstolpens Försäkringar AB",
  },
  {
    name: "Skymningens Sångare och Berättare",
    companyName: "Skymningsljusets Förlagsverksamhet AB",
  },
  {
    name: "Glödande Gnistan",
    companyName: "Glödande Girlander och Granar AB",
  },
];

const partyResponse = await request("/api/parties", {
  body: { name: "Övningsbörsen för tio", publicBaseUrl, hostSecret },
});
const partyId = partyResponse.party.id;
const joinCode = partyResponse.party.joinCode;
const hostToken = partyResponse.token;

let joined = 0;
const players = [];
try {
  for (const participant of participants) {
    const result = await request("/api/parties/join", {
      body: { ...participant, joinCode },
    });
    players.push({
      ...participant,
      token: result.token,
      company: result.player.company,
    });
    joined += 1;
  }
} catch (error) {
  console.error(
    `The demo party was created with ${joined} of ${participants.length} players. Recover it with code ${joinCode}.`,
  );
  throw error;
}

await request(`/api/parties/${partyId}/market/status`, {
  token: hostToken,
  body: { state: "open", idempotencyKey: "seed-ten-open" },
});

const trade = (buyer, targetIndex, side, quantity, key) =>
  request(`/api/parties/${partyId}/trades`, {
    token: buyer.token,
    body: {
      companyId: players[targetIndex].company.id,
      side,
      quantity,
      expectedQuote: players[targetIndex].company.quote,
      expectedQuoteRevision: players[targetIndex].company.quoteRevision,
      idempotencyKey: key,
    },
  });

await trade(players[3], 0, "buy", 12, "seed-ten-trade-1");
await trade(players[4], 1, "buy", 7, "seed-ten-trade-2");
await trade(players[3], 0, "sell", 2, "seed-ten-trade-3");
await trade(players[5], 1, "buy", 15, "seed-ten-trade-4");
await trade(players[4], 1, "sell", 4, "seed-ten-trade-5");
await trade(players[6], 2, "buy", 8, "seed-ten-trade-6");
await trade(players[7], 4, "buy", 10, "seed-ten-trade-7");
await trade(players[8], 6, "buy", 6, "seed-ten-trade-8");
await trade(players[9], 8, "buy", 9, "seed-ten-trade-9");

const games = [
  {
    name: "Nyårskrysset",
    outcomes: [
      { outcome: "first" },
      { outcome: "custom", impactBps: -800 },
      { outcome: "tenth" },
      { outcome: "second" },
      { outcome: "custom", impactBps: 500 },
      { outcome: "custom", impactBps: -400 },
      { outcome: "custom", impactBps: 0 },
      { outcome: "third" },
      { outcome: "fourth" },
      { outcome: "fifth" },
    ],
  },
  {
    name: "Stjärnbanan",
    outcomes: [
      { outcome: "second" },
      { outcome: "custom", impactBps: -1000 },
      { outcome: "tenth" },
      { outcome: "custom", impactBps: -500 },
      { outcome: "fifth" },
      { outcome: "custom", impactBps: -600 },
      { outcome: "custom", impactBps: 1000 },
      { outcome: "custom", impactBps: -1500 },
      { outcome: "custom", impactBps: 400 },
      { outcome: "sixth" },
    ],
  },
  {
    name: "Frostgåtan",
    outcomes: [
      { outcome: "third" },
      { outcome: "custom", impactBps: -600 },
      { outcome: "tenth" },
      { outcome: "custom", impactBps: 1500 },
      { outcome: "custom", impactBps: -1000 },
      { outcome: "custom", impactBps: -800 },
      { outcome: "tenth" },
      { outcome: "custom", impactBps: 800 },
      { outcome: "custom", impactBps: -1200 },
      { outcome: "seventh" },
    ],
  },
];

for (const [gameIndex, game] of games.entries()) {
  const created = await request(`/api/parties/${partyId}/games`, {
    token: hostToken,
    body: { name: game.name, idempotencyKey: `seed-ten-game-${gameIndex + 1}` },
  });
  await request(`/api/parties/${partyId}/games/${created.id}/start`, {
    token: hostToken,
    body: { idempotencyKey: `seed-ten-start-${gameIndex + 1}` },
  });
  const snapshot = await request(`/api/parties/${partyId}/snapshot/public`, {
    method: "GET",
  });
  await request(`/api/parties/${partyId}/games/${created.id}/settle`, {
    token: hostToken,
    body: {
      outcomes: game.outcomes.map((outcome, index) => ({
        companyId: players[index].company.id,
        ...outcome,
      })),
      difficulty: "hard",
      expectedRevision: snapshot.party.revision,
      idempotencyKey: `seed-ten-settle-${gameIndex + 1}`,
    },
  });
  await request(`/api/parties/${partyId}/games/${created.id}/close`, {
    token: hostToken,
    body: { idempotencyKey: `seed-ten-close-${gameIndex + 1}` },
  });
}

await request(`/api/parties/${partyId}/games`, {
  token: hostToken,
  body: { name: "Kvällens final", idempotencyKey: "seed-ten-upcoming" },
});

const tvUrl = new URL("/tv", partyResponse.party.joinUrl);
tvUrl.searchParams.set("party", partyId);
console.log(`Demo party: ${partyResponse.party.name}`);
console.log(`Host recovery code: ${joinCode}`);
console.log(`Host: ${new URL("/host", publicBaseUrl)}`);
console.log(`TV: ${tvUrl}`);
console.log(
  `Players (${participants.length}): ${participants
    .map(({ name, companyName }) => `${name} / ${companyName}`)
    .join(", ")}`,
);
console.log(
  "Histories: rising, falling, flat and long-name companies with settled game news.",
);
