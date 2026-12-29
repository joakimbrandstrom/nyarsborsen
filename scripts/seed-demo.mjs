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

async function post(path, body) {
  const response = await globalThis.fetch(new URL(path, baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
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

const party = await post("/api/parties", {
  name: "Övningsbörsen",
  publicBaseUrl,
  hostSecret,
});
const participants = [
  { name: "Snöflingan", companyName: "Flinga AB" },
  { name: "Norrskenet", companyName: "Polaris AB" },
  { name: "Gnistret", companyName: "Gnista AB" },
];
let joined = 0;

try {
  for (const participant of participants) {
    await post("/api/parties/join", {
      ...participant,
      joinCode: party.party.joinCode,
    });
    joined += 1;
  }
} catch (error) {
  console.error(
    `The demo party was created with ${joined} of 3 players. Recover it with code ${party.party.joinCode}.`,
  );
  throw error;
}

const tvUrl = new URL("/tv", party.party.joinUrl);
tvUrl.searchParams.set("party", party.party.id);
console.log(`Demo party: ${party.party.name}`);
console.log(`Host recovery code: ${party.party.joinCode}`);
console.log(`Host: ${new URL("/host", publicBaseUrl)}`);
console.log(`TV: ${tvUrl}`);
console.log(
  "Players: Snöflingan / Flinga AB, Norrskenet / Polaris AB, Gnistret / Gnista AB",
);
