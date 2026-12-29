import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import console from "node:console";
import { randomUUID } from "node:crypto";
import process from "node:process";
import { URL } from "node:url";

const project = `nyarsborsen-smoke-${randomUUID().slice(0, 8)}`;
const hostSecret = randomUUID();
const publicBaseUrl = "https://party.example.invalid:3200";
const dockerCommand = process.env.DOCKER_BIN ?? "docker";
const rateLimitOverrides = {
  RATE_LIMIT_JOIN_PER_MINUTE: "30",
  RATE_LIMIT_HOST_AUTH_PER_MINUTE: "10",
  RATE_LIMIT_RECOVERY_PER_MINUTE: "1",
  RATE_LIMIT_MUTATION_PER_MINUTE: "120",
};
const env = {
  ...process.env,
  HOST_SECRET: hostSecret,
  PUBLIC_BASE_URL: publicBaseUrl,
  NYARSBORSEN_PORT: "0",
  ...rateLimitOverrides,
  PATH:
    process.platform === "darwin"
      ? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
      : "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
};
delete env.NYARSBORSEN_BIND_IP;

function compose(...args) {
  const stdout = args[0] === "up" || args[0] === "down" ? "inherit" : "pipe";
  const result = spawnSync(
    dockerCommand,
    [
      "compose",
      "--file",
      "compose.yaml",
      "--env-file",
      "/dev/null",
      "--project-name",
      project,
      ...args,
    ],
    { env, encoding: "utf8", stdio: ["ignore", stdout, "inherit"] },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `docker compose ${args[0]} failed`);
  return result.stdout?.trim() ?? "";
}

function origin() {
  const address = compose("port", "app", "3000");
  assert.match(address, /^127\.0\.0\.1:\d+$/u);
  return `http://${address}`;
}

async function request(base, path, { payload, token, status = 200 } = {}) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  if (payload) headers["content-type"] = "application/json";
  const response = await globalThis.fetch(new URL(path, base), {
    method: payload ? "POST" : "GET",
    headers,
    body: payload ? JSON.stringify(payload) : undefined,
    signal: globalThis.AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, status, `Unexpected HTTP status for ${path}`);
  return response;
}

try {
  compose("up", "--build", "--detach", "--wait", "--wait-timeout", "60");
  const firstContainer = compose("ps", "-q", "app");
  assert.ok(firstContainer);
  assert.notEqual(compose("exec", "-T", "app", "id", "-u"), "0");

  let base = origin();
  assert.deepEqual(await (await request(base, "/health")).json(), {
    status: "ok",
  });

  for (const [key, value] of Object.entries(rateLimitOverrides)) {
    assert.equal(
      compose(
        "exec",
        "-T",
        "app",
        "node",
        "-e",
        "process.stdout.write(process.env[process.argv[1]])",
        key,
      ),
      value,
    );
  }

  const root = "/api/parties";
  await request(base, `${root}/recover`, { payload: {}, status: 400 });
  await request(base, `${root}/recover`, { payload: {}, status: 429 });
  const host = await (
    await request(base, root, {
      payload: { name: "Compose-repetition", hostSecret },
      status: 201,
    })
  ).json();
  const party = `${root}/${host.party.id}`;
  const joinEndpoint = new URL("/play", publicBaseUrl);
  joinEndpoint.searchParams.set("code", host.party.joinCode);
  assert.equal(host.party.joinUrl, joinEndpoint.href);
  assert.match(host.party.joinCode, /^[A-Z0-9]{6}$/u);

  const image = await request(base, `${party}/join-qr`);
  assert.equal(image.headers.get("content-type"), "image/png");
  const expectedQr = compose(
    "exec",
    "-T",
    "app",
    "node",
    "--input-type=module",
    "-e",
    "import { toBuffer } from 'qrcode'; const image = await toBuffer(process.argv[1], { width: 384, margin: 4 }); console.log(image.toString('base64'));",
    joinEndpoint.href,
  );
  assert.equal(
    Buffer.from(await image.arrayBuffer()).toString("base64"),
    expectedQr,
  );

  for (const path of [
    `${joinEndpoint.pathname}${joinEndpoint.search}`,
    `/tv?party=${host.party.id}`,
  ]) {
    const page = await request(base, path);
    assert.match(page.headers.get("content-type"), /^text\/html/u);
    assert.match(await page.text(), /<div id="root">/u);
  }

  const players = [];
  for (const name of ["Gnista", "Frost"]) {
    players.push(
      await (
        await request(base, `${root}/join`, {
          payload: {
            joinCode: host.party.joinCode,
            name,
            companyName: `${name} AB`,
          },
          status: 201,
        })
      ).json(),
    );
  }
  const [buyer, seller] = players;
  await request(base, `${party}/market/status`, {
    token: host.token,
    payload: { state: "open", idempotencyKey: "compose-open" },
  });
  await request(base, `${party}/trades`, {
    token: buyer.token,
    payload: {
      companyId: seller.player.company.id,
      side: "buy",
      quantity: 2,
      expectedQuote: seller.player.company.quote,
      expectedQuoteRevision: seller.player.company.quoteRevision,
      idempotencyKey: "compose-trade",
    },
  });
  const readBuyer = () =>
    request(base, `${party}/snapshot/player`, { token: buyer.token }).then(
      (response) => response.json(),
    );
  const before = await readBuyer();
  assert.equal(before.party.state, "open");
  assert.equal(before.portfolio.holdings[0].quantity, 2);

  compose(
    "up",
    "--force-recreate",
    "--detach",
    "--wait",
    "--wait-timeout",
    "60",
  );
  const secondContainer = compose("ps", "-q", "app");
  assert.ok(secondContainer);
  assert.notEqual(secondContainer, firstContainer);
  base = origin();
  assert.deepEqual(await (await request(base, "/health")).json(), {
    status: "ok",
  });
  assert.deepEqual(await readBuyer(), before);
  console.log(
    "Compose health, loopback bind, LAN join QR, and persistence verified.",
  );
} catch (error) {
  console.error(compose("logs", "--no-color", "--tail", "40", "app"));
  throw error;
} finally {
  // This project and its volume exist only for this simulated party.
  compose("down", "--volumes", "--rmi", "local");
}
