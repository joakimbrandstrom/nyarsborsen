import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type { PublicSnapshot } from "@nyarsborsen/shared/live";
import {
  getHostSecret,
  getServerUrl,
  openPage,
  restartTestServer,
  startTestServer,
  stopTestServer,
} from "./test-server.js";

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);
}

test.beforeAll(async () => {
  await startTestServer("rehearsal.sqlite");
});

test.afterAll(async () => {
  await stopTestServer();
});

test("demo seed is guarded and creates a fictional three-player lobby", async () => {
  const script = join(repositoryRoot, "scripts/seed-demo.mjs");
  const seedEnvironment = {
    PATH: process.env.PATH ?? "",
    HOST_SECRET: getHostSecret(),
    NYARSBORSEN_URL: getServerUrl(),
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
    new URL("/api/parties/host-session", getServerUrl()),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ joinCode, hostSecret: getHostSecret() }),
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
      await hostPage.getByLabel("Värdlösenord").fill(getHostSecret());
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
        await expect(
          page.getByRole("button", { name: "Byt sällskap" }),
        ).toHaveCount(0);
      }

      await expect(
        hostPage.getByRole("button", { name: "Byt sällskap" }),
      ).toBeVisible();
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
      const companyRow = tvPage.getByRole("row").filter({
        has: tvPage.getByRole("rowheader", { name: players[1].companyName }),
      });
      await expect(
        companyRow.getByRole("cell", { name: "2 / 0" }),
      ).toBeVisible();
      await tvPage.setViewportSize({ width: 320, height: 780 });
      await expect(companyRow.locator(".tv-trade-count").first()).toHaveText(
        "2",
      );
      await expectNoHorizontalOverflow(tvPage);
      await tvPage.route("**/snapshot/public", async (route) => {
        const response = await route.fetch();
        const snapshot = (await response.json()) as PublicSnapshot;
        const company = snapshot.party.companies.find(
          ({ name }) => name === players[1].companyName,
        );
        const totals = snapshot.tradeTotals.find(
          ({ companyId }) => companyId === company?.id,
        );
        if (!totals) throw new Error("Company trade totals were not found.");
        totals.bought = "1234";
        totals.sold = "4321";
        await route.fulfill({ response, json: snapshot });
      });
      await tvPage.reload();
      const counts = companyRow.locator(".tv-trade-count");
      await expect(counts).toHaveCount(2);
      await expect(counts.first()).toHaveText("1\u00a0234");
      for (const count of await counts.all()) {
        expect(
          await count.evaluate((element) => {
            const style = getComputedStyle(element);
            return element.getBoundingClientRect().height <=
              Number.parseFloat(style.lineHeight) + 1
              ? element.scrollWidth <= element.clientWidth
              : false;
          }),
        ).toBe(true);
      }
      await tvPage.unroute("**/snapshot/public");
      await tvPage.reload();
      await tvPage.setViewportSize({ width: 1280, height: 720 });

      await hostPage.getByLabel("Aktivitetens namn").fill("Stjärnbanan");
      await hostPage
        .getByRole("button", { name: "Lägg till aktivitet" })
        .click();
      await expect(hostPage.getByText("Aktiviteten lades till.")).toBeVisible();
      const alerts = buyerPage.getByRole("region", { name: "Börshändelser" });
      await expect(alerts).toContainText("Aktivitet: Stjärnbanan");

      await hostPage
        .getByLabel("Anledning till ändringen (valfri)")
        .fill("Spelstart");
      await hostPage.getByRole("button", { name: "Pausa handeln" }).click();
      await hostPage.getByRole("button", { name: "Bekräfta paus" }).click();
      await expect(
        buyerPage.getByText("Handeln är pausad.", { exact: true }),
      ).toBeVisible();
      await expect(alerts).toContainText("Handeln är pausad");

      const observerQuote = getPlayerPage(1)
        .locator(".player-quote")
        .filter({ hasText: players[0].companyName })
        .locator(".player-quote-primary p");
      const game = hostPage.locator("details.host-activity").filter({
        hasText: "Stjärnbanan",
      });
      await game.locator("summary").click();
      await expect(game.getByLabel("Svårighetsgrad")).toHaveValue("normal");
      await expect(
        game.getByText(
          /Egen ändring anges i exakta procent och påverkas inte av svårighetsgraden/,
        ),
      ).toBeVisible();
      await expect(
        game.getByText(
          /Förstaplats: \+20,00 % → \+10,00 % .* exempel 100,00 → 110,00/,
        ),
      ).toBeVisible();
      await game.getByLabel("Svårighetsgrad").selectOption("easy");
      await expect(
        game.getByText(
          /Förstaplats: \+20,00 % → \+5,00 % .* exempel 100,00 → 105,00/,
        ),
      ).toBeVisible();
      await game.getByLabel(players[0].companyName).selectOption("first");
      await game.getByLabel(players[1].companyName).selectOption("first");
      await game
        .getByLabel(players[2].companyName)
        .selectOption("personal_record");
      await hostPage
        .getByRole("button", { name: "Förhandsgranska resultat" })
        .click();
      await expect(
        hostPage.getByRole("heading", { name: "Förhandsgranskade kurser" }),
      ).toBeVisible();
      await expect(hostPage.locator(".host-confirm")).toContainText(
        "Svårighetsgrad: Lätt (0,25×)",
      );
      await expect(hostPage.locator(".host-confirm")).toContainText("105,00");
      await hostPage.getByRole("button", { name: "Ändra resultat" }).click();
      await game.getByLabel("Svårighetsgrad").selectOption("hard");
      await hostPage
        .getByRole("button", { name: "Förhandsgranska resultat" })
        .click();
      await expect(hostPage.locator(".host-confirm")).toContainText(
        "Svårighetsgrad: Svår (1×)",
      );
      await expect(hostPage.locator(".host-confirm")).toContainText("120,00");
      await hostPage
        .getByRole("button", { name: "Fastställ resultat" })
        .click();
      await expect(
        hostPage.locator(".host-activities").filter({
          hasText: "Stjärnbanan",
        }),
      ).toContainText("Fastställd");
      await expect(observerQuote).toContainText("120,00 virtuella SEK");
      await expect(alerts).toContainText("Resultat för Stjärnbanan");
      await expect(alerts).toContainText("Vinnare:");
      await expect(alerts).toContainText(players[0].name);
      await expect(alerts).toContainText(players[1].name);
      const expandAlerts = alerts.getByRole("button", {
        name: "Visa fler händelser",
      });
      await expandAlerts.click();
      await expect(
        alerts.getByRole("button", { name: "Dölj fler händelser" }),
      ).toHaveAttribute("aria-expanded", "true");
      await alerts.getByRole("button", { name: "Dölj fler händelser" }).click();
      await buyerPage.setViewportSize({ width: 390, height: 320 });
      const recoverySummary = buyerPage.getByText(
        "Visa min privata återställningskod",
      );
      await recoverySummary.focus();
      expect(
        await recoverySummary.evaluate((element) => {
          const banner = document.querySelector(".player-alerts");
          if (!banner) return false;
          return (
            element.getBoundingClientRect().top >=
            banner.getBoundingClientRect().bottom
          );
        }),
      ).toBe(true);
      await buyerPage.setViewportSize({ width: 390, height: 844 });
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
      await restartTestServer();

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

    await test.step("reset an unavailable player session only after confirmation", async () => {
      const playerPage = getPlayerPage(0);
      await playerPage.route("**/snapshot/player", (route) =>
        route.fulfill({ status: 503 }),
      );
      await playerPage.reload();
      await expect(
        playerPage.getByText("Återansluter till börsen…"),
      ).toBeVisible();
      await playerPage.getByText("Visa min privata återställningskod").click();
      await expect(playerPage.locator(".recovery-code")).toBeVisible();
      await expect(
        playerPage.getByRole("button", { name: "Återställ spelaranslutning" }),
      ).toHaveCount(0);
      await playerPage.unroute("**/snapshot/player");
      await playerPage.route("**/snapshot/player", (route) =>
        route.fulfill({
          status: 401,
          json: { message: "Sessionen har upphört." },
        }),
      );
      await playerPage.reload();
      const reset = playerPage.getByRole("button", {
        name: "Återställ spelaranslutning",
      });
      await expect(reset).toBeVisible();
      await playerPage.getByText("Visa min privata återställningskod").click();
      await expect(playerPage.locator(".recovery-code")).toBeVisible();
      await expect(
        playerPage.getByRole("button", { name: "Byt sällskap" }),
      ).toHaveCount(0);
      playerPage.once("dialog", (dialog) => void dialog.dismiss());
      await reset.click();
      await expect(reset).toBeVisible();
      playerPage.once("dialog", (dialog) => void dialog.accept());
      await reset.click();
      await expect(
        playerPage.getByRole("heading", { name: "Gå med i sällskapet" }),
      ).toBeVisible();
    });
  } finally {
    await Promise.all([
      hostContext.close(),
      tvContext.close(),
      ...playerContexts.map((context) => context.close()),
    ]);
  }
});
