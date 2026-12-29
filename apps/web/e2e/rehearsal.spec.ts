import { spawn, spawnSync, type ChildProcess } from "node:child_process";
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
    throw new Error("Could not reserve a local port for the rehearsal server.");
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
        DB_PATH: join(databaseDirectory, "rehearsal.sqlite"),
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
  if (!serverProcess) throw new Error("Rehearsal server was not started.");
  return serverProcess;
}

async function waitForServer(child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 20_000;
  let lastFailure = "no health response";

  while (Date.now() < deadline) {
    if (serverStartError) {
      throw new Error(
        `Could not start the rehearsal server: ${serverStartError.message}`,
      );
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Rehearsal server exited before becoming healthy (code ${child.exitCode}, signal ${child.signalCode}).`,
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

  throw new Error(`Rehearsal server did not become healthy: ${lastFailure}.`);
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
        `Rehearsal server did not stop cleanly (code ${result.code}, signal ${result.signal}).`,
      );
    }
  } finally {
    clearTimeout(escalation);
  }
  if (forced) {
    throw new Error("Rehearsal server did not stop gracefully after SIGTERM.");
  }
}

async function openPage(page: Page, path: string): Promise<void> {
  const startedAt = Date.now();
  const response = await page.goto(new URL(path, serverUrl).toString(), {
    waitUntil: "domcontentloaded",
  });
  expect(response?.ok()).toBe(true);
  expect(Date.now() - startedAt).toBeLessThan(10_000);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);
}

test.beforeAll(async () => {
  databaseDirectory = await mkdtemp(join(tmpdir(), "nyarsborsen-e2e-"));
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

test("demo seed is guarded and creates a fictional three-player lobby", async () => {
  const script = join(repositoryRoot, "scripts/seed-demo.mjs");
  const seedEnvironment = {
    PATH: process.env.PATH ?? "",
    HOST_SECRET: hostSecret,
    NYARSBORSEN_URL: serverUrl,
  };
  const runSeed = (extraEnvironment: NodeJS.ProcessEnv = {}) =>
    spawnSync(process.execPath, [script], {
      cwd: repositoryRoot,
      env: { ...seedEnvironment, ...extraEnvironment },
      encoding: "utf8",
    });
  const rejected = runSeed();
  if (rejected.error) throw rejected.error;
  expect(rejected.status).toBe(1);
  expect(rejected.stderr).toContain("DEMO_SEED_CONFIRM");

  const insecureTarget = runSeed({
    DEMO_SEED_CONFIRM: "I_UNDERSTAND",
    NYARSBORSEN_URL: "http://192.0.2.1:3000",
  });
  if (insecureTarget.error) throw insecureTarget.error;
  expect(insecureTarget.status).toBe(1);
  expect(insecureTarget.stderr).toContain("must use HTTPS");

  const unconfirmedTarget = runSeed({
    DEMO_SEED_CONFIRM: "I_UNDERSTAND",
    NYARSBORSEN_URL: "https://demo.invalid",
  });
  if (unconfirmedTarget.error) throw unconfirmedTarget.error;
  expect(unconfirmedTarget.status).toBe(1);
  expect(unconfirmedTarget.stderr).toContain(
    "I_UNDERSTAND:https://demo.invalid",
  );

  const seeded = runSeed({ DEMO_SEED_CONFIRM: "I_UNDERSTAND" });
  if (seeded.error) throw seeded.error;
  expect(seeded.status).toBe(0);
  expect(seeded.stdout).toContain("Demo party: Övningsbörsen");
  const joinCode = seeded.stdout.match(
    /Host recovery code: ([A-Z0-9]{6})/,
  )?.[1];
  if (!joinCode)
    throw new Error("Demo seed did not print a host recovery code.");

  const response = await fetch(
    new URL("/api/parties/host-session", serverUrl),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ joinCode, hostSecret }),
    },
  );
  expect(response.ok).toBe(true);
  const snapshot = (await response.json()) as { participants: unknown[] };
  expect(snapshot.participants).toHaveLength(3);
});

test("host, TV, and three players complete the rehearsal and recover after restart", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const partyName = "Repetition Nyårsbörsen";
  const players = [
    { name: "Snöflingan", companyName: "Flinga AB" },
    { name: "Norrskenet", companyName: "Polaris AB" },
    { name: "Gnistret", companyName: "Gnista AB" },
  ] as const;
  const hostContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const tvContext = await browser.newContext({
    viewport: { width: 1280, height: 720 },
  });
  const playerContexts = await Promise.all(
    players.map(() =>
      browser.newContext({ viewport: { width: 390, height: 844 } }),
    ),
  );
  let hostPage = await hostContext.newPage();
  let tvPage = await tvContext.newPage();
  let playerPages = await Promise.all(
    playerContexts.map((context) => context.newPage()),
  );
  let joinCode = "";
  let tvHref = "";
  const getPlayerPage = (index: number): Page => {
    const page = playerPages[index];
    if (!page) throw new Error(`Missing browser page for player ${index + 1}.`);
    return page;
  };

  try {
    await test.step("create a party and join the TV plus three fictional players", async () => {
      await openPage(hostPage, "/host");
      await expect(
        hostPage.getByRole("heading", { name: "Skapa sällskap" }),
      ).toBeVisible();
      await hostPage.getByLabel("Sällskapets namn").focus();
      await hostPage.keyboard.press("Tab");
      await expect(hostPage.getByLabel("Adress på nätverket")).toBeFocused();
      await hostPage.getByLabel("Sällskapets namn").fill(partyName);
      await hostPage.getByLabel("Värdlösenord").fill(hostSecret);
      await hostPage.getByRole("button", { name: "Skapa sällskap" }).click();
      await expect(
        hostPage.getByRole("heading", { name: "Deltagare" }),
      ).toBeVisible();
      await expect(hostPage.getByText("Direktansluten")).toBeVisible();

      joinCode = (await hostPage.locator(".join-code").innerText()).trim();
      expect(joinCode).toMatch(/^[A-Z0-9]{6}$/);
      await expect(
        hostPage.getByRole("img", {
          name: "Skanna QR-koden för att gå med i sällskapet",
        }),
      ).toBeVisible();

      const link = await hostPage
        .getByRole("link", { name: "Öppna sällskapets börstavla" })
        .getAttribute("href");
      if (!link) throw new Error("Host view did not provide the TV link.");
      tvHref = link;
      await openPage(tvPage, tvHref);
      await expect(
        tvPage.getByRole("heading", { name: partyName }),
      ).toBeVisible();
      await expect(
        tvPage.getByRole("img", {
          name: "Skanna QR-koden för att gå med i sällskapet",
        }),
      ).toBeVisible();

      for (const [index, player] of players.entries()) {
        const page = getPlayerPage(index);
        await openPage(page, `/play?code=${encodeURIComponent(joinCode)}`);
        await expect(
          page.getByRole("heading", { name: "Gå med i sällskapet" }),
        ).toBeVisible();
        await expect(
          page.getByText(
            "Ditt namn visas offentligt på TV:n och är synligt för andra deltagare.",
            { exact: true },
          ),
        ).toBeVisible();
        await expect(page.getByLabel("Spelarnamn")).toHaveAttribute(
          "aria-describedby",
          "player-name-public-notice",
        );
        await page.getByLabel("Spelkod").fill(joinCode);
        await page.getByLabel("Spelarnamn").fill(player.name);
        await page.getByLabel("Bolagsnamn").fill(player.companyName);
        await page.getByRole("button", { name: "Gå med" }).click();
        await expect(
          page.getByRole("heading", { name: partyName }),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Marknaden" }),
        ).toBeVisible();
        await expectNoHorizontalOverflow(page);
      }

      for (const player of players) {
        await expect(
          tvPage.getByText(player.companyName, { exact: true }),
        ).toBeVisible();
        await expect(
          tvPage.getByText(`Vd: ${player.name}`, { exact: true }),
        ).toBeVisible();
        await expect(
          hostPage.getByText(`${player.name} · ${player.companyName}`, {
            exact: true,
          }),
        ).toBeVisible();
      }
      await expectNoHorizontalOverflow(hostPage);
      await expectNoHorizontalOverflow(tvPage);
      await tvPage.setViewportSize({ width: 768, height: 1024 });
      await expectNoHorizontalOverflow(tvPage);
      await tvPage.setViewportSize({ width: 1280, height: 720 });
      await getPlayerPage(0).setViewportSize({ width: 320, height: 780 });
      await expectNoHorizontalOverflow(getPlayerPage(0));
    });

    await test.step("trade, halt the market, and settle a physical-game result", async () => {
      await hostPage.getByRole("button", { name: "Öppna handeln" }).click();
      await hostPage.getByRole("button", { name: "Bekräfta öppning" }).click();
      await expect(
        hostPage.getByText("Handeln är öppen", { exact: true }),
      ).toBeVisible();
      await expect(
        tvPage
          .locator(".tv-quote-table")
          .getByText(`Vd: ${players[0].name}`, { exact: true }),
      ).toBeVisible();
      await expect(
        tvPage
          .locator(".tv-standings")
          .getByText(players[0].name, { exact: true }),
      ).toBeVisible();

      const buyerPage = getPlayerPage(0);
      await buyerPage
        .getByRole("button", { name: `Köp aktier i ${players[1].companyName}` })
        .click();
      await buyerPage.getByLabel("Antal aktier").fill("2");
      await buyerPage.getByRole("button", { name: "Förhandsgranska" }).click();
      await buyerPage.getByRole("button", { name: "Bekräfta köp" }).click();
      await expect(
        buyerPage.getByRole("status").filter({ hasText: "Köpte 2 aktier" }),
      ).toBeVisible();
      await expect(
        buyerPage.getByText(`${players[1].companyName} · 2 aktier`),
      ).toBeVisible();

      await hostPage.getByLabel("Aktivitetens namn").fill("Stjärnbanan");
      await hostPage
        .getByRole("button", { name: "Lägg till aktivitet" })
        .click();
      await expect(hostPage.getByText("Aktiviteten lades till.")).toBeVisible();

      await hostPage
        .getByLabel("Anledning till ändringen (valfri)")
        .fill("Spelstart");
      await hostPage.getByRole("button", { name: "Pausa handeln" }).click();
      await hostPage.getByRole("button", { name: "Bekräfta paus" }).click();
      await expect(
        buyerPage.getByText("Handeln är pausad.", { exact: true }),
      ).toBeVisible();

      const observerQuote = getPlayerPage(1)
        .locator(".player-quote")
        .filter({ hasText: players[0].companyName })
        .locator(".player-quote-primary p");
      const game = hostPage.locator("details.host-activity").filter({
        hasText: "Stjärnbanan",
      });
      await game.locator("summary").click();
      await game.getByLabel(players[0].companyName).selectOption("first");
      await game.getByLabel(players[1].companyName).selectOption("second");
      await game
        .getByLabel(players[2].companyName)
        .selectOption("personal_record");
      await hostPage
        .getByRole("button", { name: "Förhandsgranska resultat" })
        .click();
      await expect(
        hostPage.getByRole("heading", { name: "Förhandsgranskade kurser" }),
      ).toBeVisible();
      await hostPage
        .getByRole("button", { name: "Fastställ resultat" })
        .click();
      await expect(
        hostPage.locator(".host-activities").filter({
          hasText: "Stjärnbanan",
        }),
      ).toContainText("Fastställd");
      await expect(observerQuote).toContainText("120,00 virtuella SEK");
      await expect(
        tvPage.getByText("Handeln är pausad", { exact: true }),
      ).toBeVisible();
    });

    let missionText = "";
    await test.step("reopen trading, approve a private mission, and check its privacy", async () => {
      await hostPage.getByRole("button", { name: "Återuppta handeln" }).click();
      await hostPage.getByRole("button", { name: "Bekräfta öppning" }).click();
      await expect(
        getPlayerPage(0).getByText("Handeln är öppen", { exact: true }),
      ).toBeVisible();

      const player = getPlayerPage(0);
      await player.getByRole("button", { name: "Hämta ett uppdrag" }).click();
      const missionContent = player.locator(".player-mission-content");
      await expect(missionContent).toBeVisible();
      missionText = (await missionContent.innerText()).trim();
      expect(missionText.length).toBeGreaterThan(0);
      await hostPage
        .locator(".host-missions details")
        .filter({ hasText: "Pågående uppdrag" })
        .locator("summary")
        .click();
      await expect(
        hostPage.getByText(missionText, { exact: true }),
      ).toBeVisible();
      await expect(
        getPlayerPage(1).getByText(missionText, { exact: true }),
      ).toHaveCount(0);
      await expect(tvPage.getByText(missionText, { exact: true })).toHaveCount(
        0,
      );

      await player.getByRole("button", { name: "Anmäl som utfört" }).click();
      const missionCard = hostPage
        .locator(".host-mission-card")
        .filter({ hasText: players[0].companyName });
      await expect(
        missionCard.getByRole("button", { name: "Godkänn" }),
      ).toBeVisible();
      await missionCard.getByRole("button", { name: "Godkänn" }).click();
      await missionCard
        .getByRole("button", { name: "Bekräfta godkännande" })
        .click();
      await expect(player.locator(".player-mission-state")).toHaveText(
        "Godkänt",
      );
      await expect(tvPage.getByText(missionText, { exact: true })).toHaveCount(
        0,
      );
      await expect(
        getPlayerPage(1).getByText(missionText, { exact: true }),
      ).toHaveCount(0);

      await player.reload();
      await expect(
        player.getByText(missionText, { exact: true }),
      ).toBeVisible();
      await expect(player.locator(".player-mission-state")).toHaveText(
        "Godkänt",
      );
    });

    await test.step("close the market, show awards, and recover all sessions after restart", async () => {
      await hostPage.getByRole("button", { name: "Stäng börsen" }).click();
      await hostPage
        .getByRole("button", { name: "Bekräfta stängning" })
        .click();
      await expect(
        hostPage.getByRole("heading", { name: "Slutresultat" }),
      ).toBeVisible();
      await expect(
        tvPage.getByRole("heading", { name: "Prisceremoni" }),
      ).toBeVisible();
      await expect(tvPage.getByText("Flest godkända uppdrag")).toBeVisible();
      const investorAward = tvPage
        .locator(".tv-award")
        .filter({ hasText: "Årets investerare" });
      await expect(
        investorAward.getByText(players[0].name, { exact: true }),
      ).toBeVisible();
      await expect(
        investorAward.getByText(players[0].companyName, { exact: true }),
      ).toHaveCount(0);
      const growthAward = tvPage
        .locator(".tv-award")
        .filter({ hasText: "Kvällens kursraket" });
      await expect(
        growthAward.getByText(players[0].companyName, { exact: true }),
      ).toBeVisible();
      await expect(
        growthAward.getByText(`Vd: ${players[0].name}`, { exact: true }),
      ).toBeVisible();
      const missionAward = tvPage
        .locator(".tv-award")
        .filter({ hasText: "Flest godkända uppdrag" });
      await expect(missionAward.getByText("1", { exact: true })).toBeVisible();
      await expect(
        missionAward.getByText(players[0].companyName, { exact: true }),
      ).toBeVisible();
      await expect(
        missionAward.getByText(`Vd: ${players[0].name}`, { exact: true }),
      ).toBeVisible();

      await Promise.all([
        hostPage.close(),
        tvPage.close(),
        ...playerPages.map((page) => page.close()),
      ]);
      await stopServer(requireServer());
      const port = new URL(serverUrl).port;
      serverProcess = startServer(Number(port));
      await waitForServer(requireServer());

      hostPage = await hostContext.newPage();
      tvPage = await tvContext.newPage();
      playerPages = await Promise.all(
        playerContexts.map((context) => context.newPage()),
      );
      await openPage(hostPage, "/host");
      await expect(
        hostPage.getByRole("heading", { name: "Slutresultat" }),
      ).toBeVisible();
      const playerPage = getPlayerPage(0);
      await openPage(playerPage, `/play?code=${encodeURIComponent(joinCode)}`);
      await expect(
        playerPage.getByText(missionText, { exact: true }),
      ).toBeVisible();
      await expect(playerPage.locator(".player-mission-state")).toHaveText(
        "Godkänt",
      );
      await openPage(tvPage, tvHref);
      await expect(
        tvPage.getByRole("heading", { name: "Prisceremoni" }),
      ).toBeVisible();
      await expect(
        tvPage
          .locator(".tv-award")
          .filter({ hasText: "Årets investerare" })
          .getByText(players[0].name, { exact: true }),
      ).toBeVisible();
      await expect(
        tvPage
          .locator(".tv-final-standings")
          .getByText(players[0].name, { exact: true }),
      ).toBeVisible();
      await expect(
        tvPage
          .locator(".tv-award")
          .filter({ hasText: "Kvällens kursraket" })
          .getByText(`Vd: ${players[0].name}`, { exact: true }),
      ).toBeVisible();
      await expect(tvPage.getByText(missionText, { exact: true })).toHaveCount(
        0,
      );
      await expectNoHorizontalOverflow(hostPage);
      await expectNoHorizontalOverflow(tvPage);
    });
  } finally {
    await Promise.all([
      hostContext.close(),
      tvContext.close(),
      ...playerContexts.map((context) => context.close()),
    ]);
  }
});
