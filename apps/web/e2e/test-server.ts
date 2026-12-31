import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Browser, type Page } from "@playwright/test";

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
let serverUrl = "";
let databaseDirectory = "";
let databaseFile = "";
let hostSecret = "";
let serverProcess: ChildProcess | undefined;
let serverStartError: Error | undefined;

export function getServerUrl(): string {
  return serverUrl;
}

export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown; token?: string } = {},
): Promise<T> {
  const response = await fetch(new URL(path, getServerUrl()), {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: {
      ...(options.body === undefined
        ? {}
        : { "Content-Type": "application/json" }),
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
  });
  const result = await response.json();
  expect(response.ok, JSON.stringify(result)).toBe(true);
  return result as T;
}

export function getHostSecret(): string {
  return hostSecret;
}

async function reservePort(): Promise<number> {
  const listener = createServer();
  await new Promise<void>((resolveListen, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolveListen);
  });
  const address = listener.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not reserve a local port for the test server.");
  }
  await new Promise<void>((resolveClose, reject) => {
    listener.close((error) => (error ? reject(error) : resolveClose()));
  });
  return address.port;
}

function startServer(port: number): ChildProcess {
  serverStartError = undefined;
  const child = spawn(
    process.execPath,
    [join(repositoryRoot, "apps/server/dist/index.js")],
    {
      cwd: repositoryRoot,
      env: {
        PATH: process.env.PATH ?? "",
        HOST: "127.0.0.1",
        PORT: String(port),
        DB_PATH: join(databaseDirectory, databaseFile),
        HOST_SECRET: hostSecret,
        PUBLIC_BASE_URL: serverUrl,
        // The rehearsal suite legitimately performs many host operations
        // and code lookups against one server and IP; keep the defaults
        // from throttling the test run itself.
        RATE_LIMIT_HOST_AUTH_PER_MINUTE: "200",
        RATE_LIMIT_JOIN_PER_MINUTE: "200",
        RATE_LIMIT_LOOKUP_PER_MINUTE: "400",
      },
      stdio: "ignore",
    },
  );
  child.once("error", (error) => {
    serverStartError = error;
  });
  return child;
}

function requireServer(): ChildProcess {
  if (!serverProcess) throw new Error("Test server was not started.");
  return serverProcess;
}

async function waitForServer(child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 20_000;
  let lastFailure = "no health response";

  while (Date.now() < deadline) {
    if (serverStartError) {
      throw new Error(
        `Could not start the test server: ${serverStartError.message}`,
      );
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Test server exited before becoming healthy (code ${child.exitCode}, signal ${child.signalCode}).`,
      );
    }
    try {
      const response = await fetch(new URL("/health", serverUrl), {
        signal: AbortSignal.timeout(500),
      });
      if (response.ok) return;
      lastFailure = `health endpoint returned HTTP ${response.status}`;
    } catch (error) {
      lastFailure =
        error instanceof Error ? error.message : "health request failed";
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }

  throw new Error(`Test server did not become healthy: ${lastFailure}.`);
}

async function stopServer(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  const exited = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolveExit) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolveExit({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    child.once("exit", (code, signal) => resolveExit({ code, signal }));
  });
  child.kill("SIGTERM");
  let forced = false;
  const escalation = setTimeout(() => {
    forced = true;
    child.kill("SIGKILL");
  }, 5_000);
  try {
    const result = await exited;
    if (!forced && (result.code !== 0 || result.signal !== null)) {
      throw new Error(
        `Test server did not stop cleanly (code ${result.code}, signal ${result.signal}).`,
      );
    }
  } finally {
    clearTimeout(escalation);
  }
  if (forced) {
    throw new Error("Test server did not stop gracefully after SIGTERM.");
  }
}

export async function startTestServer(databaseFileName: string): Promise<void> {
  databaseDirectory = await mkdtemp(join(tmpdir(), "nyarsborsen-e2e-"));
  databaseFile = databaseFileName;
  const port = await reservePort();
  serverUrl = `http://127.0.0.1:${port}`;
  hostSecret = randomBytes(32).toString("base64url");
  serverProcess = startServer(port);
  await waitForServer(requireServer());
}

export async function stopTestServer(): Promise<void> {
  try {
    if (serverProcess) await stopServer(serverProcess);
  } finally {
    if (databaseDirectory) {
      await rm(databaseDirectory, { recursive: true, force: true });
      databaseDirectory = "";
    }
  }
}

export async function restartTestServer(): Promise<void> {
  const port = new URL(serverUrl).port;
  await stopServer(requireServer());
  serverProcess = startServer(Number(port));
  await waitForServer(requireServer());
}

export async function openPage(page: Page, path: string): Promise<void> {
  const startedAt = Date.now();
  const response = await page.goto(new URL(path, serverUrl).toString(), {
    waitUntil: "domcontentloaded",
  });
  expect(response?.ok()).toBe(true);
  expect(Date.now() - startedAt).toBeLessThan(10_000);
}

export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);
}

export function newViewportContext(
  browser: Browser,
  width: number,
  height: number,
) {
  return browser.newContext({ viewport: { width, height } });
}
