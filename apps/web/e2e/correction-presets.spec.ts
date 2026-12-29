import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
let serverUrl = "";
let databaseDirectory = "";
let hostSecret = "";
let serverProcess: ChildProcess | undefined;
let serverStartError: Error | undefined;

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
        DB_PATH: join(databaseDirectory, "correction-presets.sqlite"),
        HOST_SECRET: hostSecret,
        PUBLIC_BASE_URL: serverUrl,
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

async function openPage(page: Page, path: string): Promise<void> {
  const response = await page.goto(new URL(path, serverUrl).toString(), {
    waitUntil: "domcontentloaded",
  });
  expect(response?.ok()).toBe(true);
}

test.beforeAll(async () => {
  databaseDirectory = await mkdtemp(join(tmpdir(), "nyarsborsen-presets-"));
  const port = await reservePort();
  serverUrl = `http://127.0.0.1:${port}`;
  hostSecret = randomBytes(32).toString("base64url");
  serverProcess = startServer(port);
  await waitForServer(requireServer());
});

test.afterAll(async () => {
  try {
    if (serverProcess) await stopServer(serverProcess);
  } finally {
    if (databaseDirectory) {
      await rm(databaseDirectory, { recursive: true, force: true });
    }
  }
});

test("course presets fill the editable impact, respect bounds, and keep preview/confirmation semantics", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const hostPage = await context.newPage();
  const playerPage = await context.newPage();
  const presets = () =>
    hostPage.getByRole("group", { name: "Förvalda kursändringar" });

  try {
    await test.step("create a party, join one fictional player, and narrow the impact bounds", async () => {
      await openPage(hostPage, "/host");
      await hostPage.getByLabel("Sällskapets namn").fill("Pressträning AB");
      await hostPage.getByLabel("Värdlösenord").fill(hostSecret);
      await hostPage.getByRole("button", { name: "Skapa sällskap" }).click();
      await expect(
        hostPage.getByRole("heading", { name: "Deltagare" }),
      ).toBeVisible();
      const joinCode = (
        await hostPage.locator(".join-code").innerText()
      ).trim();
      expect(joinCode).toMatch(/^[A-Z0-9]{6}$/);

      await openPage(playerPage, `/play?code=${encodeURIComponent(joinCode)}`);
      await playerPage.getByLabel("Spelkod").fill(joinCode);
      await playerPage.getByLabel("Spelarnamn").fill("Frostvaktaren");
      await playerPage.getByLabel("Bolagsnamn").fill("Frost Testbolag AB");
      await playerPage.getByRole("button", { name: "Gå med" }).click();
      await expect(
        playerPage.getByRole("heading", { name: "Pressträning AB" }),
      ).toBeVisible();

      const rules = hostPage.getByRole("heading", { name: "Börsregler" });
      await expect(rules).toBeVisible();
      await hostPage.getByLabel("Minsta ändring (%)").fill("-5");
      await hostPage.getByLabel("Största ändring (%)").fill("10");
      // Per-result impacts must also stay within the narrowed bounds.
      const impacts = {
        Förstaplats: "5",
        Andraplats: "2",
        Sistaplats: "-5",
        "Personligt rekord": "1",
        Duellvinst: "0.5",
        "Godkänt uppdrag": "1",
        "Avslöjat uppdrag": "-2",
      } as const;
      for (const [label, value] of Object.entries(impacts)) {
        await hostPage.getByLabel(label, { exact: true }).fill(value);
      }
      await hostPage.getByRole("button", { name: "Spara börsregler" }).click();
      await expect(hostPage.getByText("Reglerna sparades.")).toBeVisible();
    });

    await test.step("halt the market and disable presets outside the bounds", async () => {
      await hostPage.getByRole("button", { name: "Öppna handeln" }).click();
      await hostPage.getByRole("button", { name: "Bekräfta öppning" }).click();
      await expect(
        hostPage.getByText("Handeln är öppen", { exact: true }),
      ).toBeVisible();
      await hostPage.getByRole("button", { name: "Pausa handeln" }).click();
      await hostPage.getByRole("button", { name: "Bekräfta paus" }).click();
      await expect(
        hostPage.getByText("Handeln är pausad", { exact: true }),
      ).toBeVisible();

      await expect(
        hostPage.getByRole("heading", { name: "Kursrättelse" }),
      ).toBeVisible();
      await expect(presets()).toBeVisible();
      for (const label of ["−10 %", "+15 %", "+20 %"]) {
        await expect(
          presets().getByRole("button", { name: label }),
        ).toBeDisabled();
      }
      for (const label of ["−5 %", "+5 %", "+10 %"]) {
        await expect(
          presets().getByRole("button", { name: label }),
        ).toBeEnabled();
      }
    });

    await test.step("a preset fills the editable impact which the host can then change manually", async () => {
      const impact = hostPage.getByLabel("Kursändring (%)");
      await presets().getByRole("button", { name: "+10 %" }).click();
      await expect(impact).toHaveValue("10");
      await impact.fill("7.5");
      await expect(impact).toHaveValue("7.5");
    });

    await test.step("preview and confirm the correction", async () => {
      await hostPage
        .getByLabel("Anledning", { exact: true })
        .fill("Justering efter repetition");
      await hostPage
        .getByRole("button", { name: "Förhandsgranska rättelse" })
        .click();
      await expect(
        hostPage.getByText("Rättelsen läggs till som en ny börshändelse."),
      ).toBeVisible();
      await expect(
        hostPage.getByRole("button", { name: "Bekräfta rättelse" }),
      ).toBeVisible();
      await hostPage.getByRole("button", { name: "Bekräfta rättelse" }).click();
      await expect(hostPage.getByText("Rättelsen fastställdes.")).toBeVisible();
      await expect(
        hostPage.getByRole("button", { name: "Bekräfta rättelse" }),
      ).toHaveCount(0);
    });
  } finally {
    await context.close();
  }
});
