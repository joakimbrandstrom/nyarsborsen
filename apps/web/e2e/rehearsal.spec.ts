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

      const createdBoardLink = await hostPage
        .getByRole("link", { name: "Öppna sällskapets börstavla" })
        .getAttribute("href");
      const createdParty = createdBoardLink
        ? new URL(createdBoardLink).searchParams.get("party")
        : null;
      if (!createdParty) throw new Error("Host view has no party id.");
      await expect(hostPage).toHaveURL(
        new RegExp(`/host\\?party=${createdParty}$`),
      );
      const hostViewNav = hostPage.getByRole("navigation", { name: "Vyer" });
      await expect(
        hostViewNav.getByRole("link", { name: "Börstavla" }),
      ).toHaveAttribute("href", `/tv?party=${createdParty}`);
      await expect(
        hostViewNav.getByRole("link", { name: "Spelare" }),
      ).toHaveAttribute("href", `/play?party=${createdParty}`);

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

      const viewNav = tvPage.getByRole("navigation", { name: "Vyer" });
      await expect(viewNav).toBeVisible();
      const boardPartyId = new URL(tvHref).searchParams.get("party");
      if (!boardPartyId) throw new Error("TV link did not carry the party id.");
      await expect(
        viewNav.getByRole("link", { name: "Spelare" }),
      ).toHaveAttribute("href", `/play?party=${boardPartyId}`);
      await expect(viewNav.getByRole("link", { name: "Värd" })).toHaveAttribute(
        "href",
        `/host?party=${boardPartyId}`,
      );
      await viewNav.getByRole("link", { name: "Spelare" }).focus();
      await expect(
        viewNav.getByRole("link", { name: "Spelare" }),
      ).toBeFocused();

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

    await test.step("tv board and player view round trip keeps the board party", async () => {
      const navPage = await playerContexts[0]!.newPage();
      try {
        await navPage.setViewportSize({ width: 320, height: 780 });
        await openPage(navPage, tvHref);
        await expect(
          navPage.getByRole("heading", { name: partyName }),
        ).toBeVisible();
        await expectNoHorizontalOverflow(navPage);

        const boardPartyId = new URL(tvHref).searchParams.get("party");
        if (!boardPartyId)
          throw new Error("TV link did not carry the party id.");

        const boardNav = navPage.getByRole("navigation", { name: "Vyer" });
        const playerLink = boardNav.getByRole("link", { name: "Spelare" });
        await expect(playerLink).toHaveAttribute(
          "href",
          `/play?party=${boardPartyId}`,
        );
        const boardLinkBox = await playerLink.boundingBox();
        expect(boardLinkBox?.height ?? 0).toBeGreaterThanOrEqual(44);

        await playerLink.click();
        await expect(navPage).toHaveURL(
          new RegExp(`/play\\?party=${boardPartyId}$`),
        );
        await expect(
          navPage.getByRole("heading", { name: "Gå med i sällskapet" }),
        ).toHaveCount(0);
        await expect(
          navPage.getByRole("heading", { name: partyName }),
        ).toBeVisible();
        await expect(
          navPage.getByText(`${players[0].name} · ${players[0].companyName}`, {
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          navPage.getByRole("heading", { name: "Marknaden" }),
        ).toBeVisible();
        await expectNoHorizontalOverflow(navPage);

        const playerNav = navPage.getByRole("navigation", { name: "Vyer" });
        const boardLink = playerNav.getByRole("link", { name: "Börstavla" });
        await expect(boardLink).toHaveAttribute(
          "href",
          `/tv?party=${boardPartyId}`,
        );
        const sharedLinkBox = await boardLink.boundingBox();
        expect(sharedLinkBox?.height ?? 0).toBeGreaterThanOrEqual(44);

        await boardLink.click();
        await expect(navPage).toHaveURL(
          new RegExp(`/tv\\?party=${boardPartyId}$`),
        );
        await expect(
          navPage.getByRole("heading", { name: partyName }),
        ).toBeVisible();
        await expect(
          navPage.getByRole("img", {
            name: "Skanna QR-koden för att gå med i sällskapet",
          }),
        ).toBeVisible();
        await expectNoHorizontalOverflow(navPage);
      } finally {
        await navPage.close();
      }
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

async function createPartyViaApi(name: string) {
  const response = await fetch(new URL("/api/parties", getServerUrl()), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, hostSecret: getHostSecret() }),
  });
  expect(response.ok).toBe(true);
  const snapshot = (await response.json()) as {
    party: { id: string; joinCode: string };
  };
  return snapshot.party;
}

test("party sessions stay separate and scoped links guide host and player", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const hostSecret = getHostSecret();
  const partyA = "Första repetitionen";
  const partyB = "Andra repetitionen";
  const hostAContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const hostBContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const playerContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const hostA = await hostAContext.newPage();
  const hostB = await hostBContext.newPage();
  const player = await playerContext.newPage();

  async function createParty(page: Page, name: string): Promise<string> {
    await openPage(page, "/host");
    await page.getByLabel("Sällskapets namn").fill(name);
    await page.getByLabel("Värdlösenord").fill(hostSecret);
    await page.getByRole("button", { name: "Skapa sällskap" }).click();
    await expect(
      page.getByRole("heading", { name: "Deltagare" }),
    ).toBeVisible();
    const link = await page
      .getByRole("link", { name: "Öppna sällskapets börstavla" })
      .getAttribute("href");
    const partyId = link ? new URL(link).searchParams.get("party") : null;
    if (!partyId) throw new Error(`Host view for ${name} has no party id.`);
    return partyId;
  }

  try {
    const partyAId = await createParty(hostA, partyA);
    const partyBId = await createParty(hostB, partyB);
    expect(partyAId).not.toBe(partyBId);
    const codeA = (await hostA.locator(".join-code").innerText()).trim();
    const codeB = (await hostB.locator(".join-code").innerText()).trim();

    // Refresh restores the host session and keeps its party scope.
    await hostA.reload();
    await expect(
      hostA.getByRole("heading", { name: `Gå med i ${partyA}` }),
    ).toBeVisible();
    await expect(hostA).toHaveURL(new RegExp(`/host\\?party=${partyAId}$`));

    await openPage(player, `/play?code=${encodeURIComponent(codeA)}`);
    await player.getByLabel("Spelarnamn").fill("Vinterprovet");
    await player.getByLabel("Bolagsnamn").fill("Prova AB");
    await player.getByRole("button", { name: "Gå med" }).click();
    await expect(player.getByRole("heading", { name: partyA })).toBeVisible();
    await expect(player).toHaveURL(new RegExp(`/play\\?party=${partyAId}$`));
    const playerNavLinks = player.getByRole("navigation", { name: "Vyer" });
    await expect(
      playerNavLinks.getByRole("link", { name: "Börstavla" }),
    ).toHaveAttribute("href", `/tv?party=${partyAId}`);
    await expect(
      playerNavLinks.getByRole("link", { name: "Värd" }),
    ).toHaveAttribute("href", `/host?party=${partyAId}`);

    await test.step("a player keeps a session per party and refreshes into it", async () => {
      await openPage(player, `/play?party=${partyBId}`);
      await expect(
        player.getByRole("heading", { name: "Gå med i sällskapet" }),
      ).toBeVisible();
      await expect(player.getByRole("heading", { name: partyA })).toHaveCount(
        0,
      );
      await expect(
        player.getByRole("heading", { name: "Marknaden" }),
      ).toHaveCount(0);

      // A code from another party must be rejected before any join.
      await player
        .getByRole("textbox", { name: "Spelkod", exact: true })
        .fill(codeA);
      await player.getByLabel("Spelarnamn").fill("Vinterprovet");
      await player.getByLabel("Bolagsnamn").fill("Prova AB");
      await player.getByRole("button", { name: "Gå med" }).click();
      await expect(
        player.getByRole("alert").filter({
          hasText: "Spelkoden tillhör ett annat sällskap än länken.",
        }),
      ).toBeVisible();
      await expect(player.getByRole("heading", { name: partyA })).toHaveCount(
        0,
      );

      await player
        .getByRole("textbox", { name: "Spelkod", exact: true })
        .fill(codeB);
      await player.getByLabel("Spelarnamn").fill("Julprovet");
      await player.getByLabel("Bolagsnamn").fill("Jul AB");
      await player.getByRole("button", { name: "Gå med" }).click();
      await expect(player.getByRole("heading", { name: partyB })).toBeVisible();
      await expect(player).toHaveURL(new RegExp(`/play\\?party=${partyBId}$`));

      await player.reload();
      await expect(player.getByRole("heading", { name: partyB })).toBeVisible();
      await expect(
        player.getByText("Julprovet · Jul AB", { exact: true }),
      ).toBeVisible();
      await expect(player).toHaveURL(new RegExp(`/play\\?party=${partyBId}$`));

      await openPage(player, `/play?party=${partyAId}`);
      await expect(player.getByRole("heading", { name: partyA })).toBeVisible();
      await expect(
        player.getByText("Vinterprovet · Prova AB", { exact: true }),
      ).toBeVisible();

      await openPage(player, "/play");
      await expect(player.getByRole("heading", { name: partyB })).toBeVisible();
      await expect(
        player.getByText("Julprovet · Jul AB", { exact: true }),
      ).toBeVisible();

      await openPage(player, `/play?code=${encodeURIComponent(codeA)}`);
      await expect(player.getByRole("heading", { name: partyA })).toBeVisible();
    });

    await test.step("a host keeps a session per party and scoped links guide recovery", async () => {
      await openPage(hostA, `/host?party=${partyAId}`);
      await expect(
        hostA.getByRole("heading", { name: `Gå med i ${partyA}` }),
      ).toBeVisible();

      await openPage(hostA, `/host?party=${partyBId}`);
      await expect(
        hostA.getByRole("heading", { name: "Öppna befintligt sällskap" }),
      ).toBeVisible();
      await expect(
        hostA.getByRole("heading", { name: "Skapa sällskap" }),
      ).toHaveCount(0);
      await expect(
        hostA.getByRole("heading", { name: "Deltagare" }),
      ).toHaveCount(0);
      await expect(
        hostA.getByText(/Länken pekar på ett bestämt sällskap/),
      ).toBeVisible();
      await expect(
        hostA.getByRole("link", {
          name: "Öppna ditt sparade sällskap i stället",
        }),
      ).toBeVisible();

      // A code from another party must be rejected before any recovery.
      await hostA
        .getByRole("textbox", { name: "Spelkod", exact: true })
        .fill(codeA);
      await hostA.getByLabel("Värdlösenord").fill(hostSecret);
      await hostA.getByRole("button", { name: "Öppna sällskap" }).click();
      await expect(
        hostA.getByRole("alert").filter({
          hasText: "Spelkoden tillhör ett annat sällskap än länken.",
        }),
      ).toBeVisible();
      await expect(
        hostA.getByRole("heading", { name: "Deltagare" }),
      ).toHaveCount(0);

      await hostA
        .getByRole("link", {
          name: "Öppna ditt sparade sällskap i stället",
        })
        .click();
      // The restored session adopts its party, so the address follows it.
      await expect(hostA).toHaveURL(new RegExp(`/host\\?party=${partyAId}$`));
      await expect(
        hostA.getByRole("heading", { name: `Gå med i ${partyA}` }),
      ).toBeVisible();

      await openPage(hostA, `/host?party=${partyBId}`);
      await expect(
        hostA.getByRole("link", {
          name: "Öppna ditt sparade sällskap i stället",
        }),
      ).toBeVisible();
      await hostA
        .getByRole("textbox", { name: "Spelkod", exact: true })
        .fill(codeB);
      await hostA.getByLabel("Värdlösenord").fill(hostSecret);
      await hostA.getByRole("button", { name: "Öppna sällskap" }).click();
      await expect(
        hostA.getByRole("heading", { name: `Gå med i ${partyB}` }),
      ).toBeVisible();

      await hostA.reload();
      await expect(
        hostA.getByRole("heading", { name: `Gå med i ${partyB}` }),
      ).toBeVisible();
      await expect(hostA).toHaveURL(new RegExp(`/host\\?party=${partyBId}$`));

      await openPage(hostA, `/host?party=${partyAId}`);
      await expect(
        hostA.getByRole("heading", { name: `Gå med i ${partyA}` }),
      ).toBeVisible();
    });

    await test.step("switching host parties keeps both saved sessions and clearing is explicit", async () => {
      // The host leaves party A with the real button; the session stays saved.
      await hostA.getByRole("button", { name: "Byt sällskap" }).click();
      await expect(
        hostA.getByRole("heading", { name: "Öppna befintligt sällskap" }),
      ).toBeVisible();
      await expect(
        hostA.getByRole("link", {
          name: "Öppna ditt sparade sällskap i stället",
        }),
      ).toBeVisible();

      // A non-last saved party reopens from the list without credentials.
      await hostA
        .getByRole("link", { name: `Sparat sällskap (spelkod ${codeA})` })
        .click();
      await expect(hostA).toHaveURL(new RegExp(`/host\\?party=${partyAId}$`));
      await expect(
        hostA.getByRole("heading", { name: `Gå med i ${partyA}` }),
      ).toBeVisible();

      // Both host parties are still restorable after the switch.
      await openPage(hostA, `/host?party=${partyBId}`);
      await expect(
        hostA.getByRole("heading", { name: `Gå med i ${partyB}` }),
      ).toBeVisible();
      await openPage(hostA, "/host");
      await expect(
        hostA.getByRole("heading", { name: `Gå med i ${partyB}` }),
      ).toBeVisible();

      // Clearing host A keeps B and the player role intact.
      await hostA.getByRole("button", { name: "Byt sällskap" }).click();
      await hostA
        .getByRole("button", {
          name: `Rensa sparat sällskap med spelkod ${codeA}`,
        })
        .click();
      // Host rows carry no recovery-code warning.
      await expect(hostA.getByText(/återställningskoden/)).toHaveCount(0);
      await hostA.getByRole("button", { name: "Bekräfta rensning" }).click();
      await expect(
        hostA.getByRole("heading", { name: `Gå med i ${partyB}` }),
      ).toBeVisible();
      await hostA.getByRole("button", { name: "Byt sällskap" }).click();
      await expect(
        hostA.getByRole("button", {
          name: `Rensa sparat sällskap med spelkod ${codeA}`,
        }),
      ).toHaveCount(0);
      await expect(
        hostA.getByRole("button", {
          name: `Rensa sparat sällskap med spelkod ${codeB}`,
        }),
      ).toBeVisible();
      // The cleared party falls back to the recovery flow, not a wrong party.
      await openPage(hostA, `/host?party=${partyAId}`);
      await expect(
        hostA.getByRole("heading", { name: "Öppna befintligt sällskap" }),
      ).toBeVisible();
      // The other role keeps all of its sessions.
      await openPage(player, `/play?party=${partyAId}`);
      await expect(player.getByRole("heading", { name: partyA })).toBeVisible();
    });

    await test.step("creating from a scoped host link rescopes to the new party", async () => {
      // The page is on /host?party=A with the recovery form open.
      await hostA
        .getByRole("button", { name: "Skapa ett nytt sällskap" })
        .click();
      await hostA.getByLabel("Sällskapets namn").fill("Tredje repetitionen");
      await hostA.getByLabel("Värdlösenord").fill(hostSecret);
      await hostA.getByRole("button", { name: "Skapa sällskap" }).click();
      // The scope moves to the new party instead of naming the old one.
      const scopedTvLink = await hostA
        .getByRole("link", { name: "Öppna sällskapets börstavla" })
        .getAttribute("href");
      const partyC = scopedTvLink
        ? new URL(scopedTvLink).searchParams.get("party")
        : null;
      if (!partyC)
        throw new Error("Host view for Tredje repetitionen has no party id.");
      const newCode = (await hostA.locator(".join-code").innerText()).trim();
      await expect(hostA).toHaveURL(new RegExp(`/host\\?party=${partyC}$`));
      await expect(
        hostA.getByRole("heading", { name: "Gå med i Tredje repetitionen" }),
      ).toBeVisible();
      const hostNav = hostA.getByRole("navigation", { name: "Vyer" });
      await expect(
        hostNav.getByRole("link", { name: "Börstavla" }),
      ).toHaveAttribute("href", `/tv?party=${partyC}`);
      await expect(
        hostNav.getByRole("link", { name: "Spelare" }),
      ).toHaveAttribute("href", `/play?party=${partyC}`);
      await hostA.getByRole("button", { name: "Byt sällskap" }).click();
      await expect(
        hostA.getByRole("heading", { name: "Öppna befintligt sällskap" }),
      ).toBeVisible();
      await hostA
        .getByRole("link", {
          name: `Sparat sällskap (spelkod ${newCode})`,
        })
        .click();
      await expect(
        hostA.getByRole("heading", { name: "Gå med i Tredje repetitionen" }),
      ).toBeVisible();
    });

    await test.step("confirmed player reset clears only that party and warns before clearing another", async () => {
      await openPage(player, `/play?party=${partyAId}`);
      await expect(player.getByRole("heading", { name: partyA })).toBeVisible();
      await player.route("**/snapshot/player", (route) =>
        route.fulfill({
          status: 401,
          json: { message: "Sessionen har upphört." },
        }),
      );
      await player.reload();
      const reset = player.getByRole("button", {
        name: "Återställ spelaranslutning",
      });
      await expect(reset).toBeVisible();
      await expect(
        player.getByRole("button", { name: "Byt sällskap" }),
      ).toHaveCount(0);
      player.once("dialog", (dialog) => void dialog.dismiss());
      await reset.click();
      await expect(reset).toBeVisible();
      player.once("dialog", (dialog) => void dialog.accept());
      await reset.click();
      await expect(
        player.getByRole("heading", { name: "Gå med i sällskapet" }),
      ).toBeVisible();
      // Party A is cleared; party B stays saved for the player.
      await expect(
        player.getByRole("button", {
          name: `Rensa sparat sällskap med spelkod ${codeA}`,
        }),
      ).toHaveCount(0);
      await expect(
        player.getByRole("button", {
          name: `Rensa sparat sällskap med spelkod ${codeB}`,
        }),
      ).toBeVisible();
      await player.unroute("**/snapshot/player");

      // Clearing a player session warns about the private recovery code.
      await player
        .getByRole("button", {
          name: `Rensa sparat sällskap med spelkod ${codeB}`,
        })
        .click();
      await expect(
        player.getByText(/den privata återställningskoden/),
      ).toBeVisible();
      await player.getByRole("button", { name: "Avbryt" }).click();
      await openPage(player, `/play?party=${partyBId}`);
      await expect(player.getByRole("heading", { name: partyB })).toBeVisible();
    });
  } finally {
    await Promise.all([
      hostAContext.close(),
      hostBContext.close(),
      playerContext.close(),
    ]);
  }
});

test("player recovery restores the scoped party across refresh and mobile", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const party = await createPartyViaApi("Återställningsbörsen");
  const other = await createPartyViaApi("Annat återställningssällskap");
  const joinContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const recoveredContext = await browser.newContext({
    viewport: { width: 320, height: 780 },
  });

  try {
    const joinPage = await joinContext.newPage();
    await openPage(
      joinPage,
      `/play?code=${encodeURIComponent(party.joinCode)}`,
    );
    await joinPage.getByLabel("Spelarnamn").fill("Återhämtad");
    await joinPage.getByLabel("Bolagsnamn").fill("Åter AB");
    await joinPage.getByRole("button", { name: "Gå med" }).click();
    await expect(
      joinPage.getByRole("heading", { name: "Återställningsbörsen" }),
    ).toBeVisible();
    await joinPage.getByText("Visa min privata återställningskod").click();
    const token = (await joinPage.locator(".recovery-code").innerText()).trim();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const recovered = await recoveredContext.newPage();
    await openPage(recovered, `/play?party=${party.id}`);
    await expect(
      recovered.getByRole("heading", { name: "Gå med i sällskapet" }),
    ).toBeVisible();
    await recovered
      .getByRole("button", { name: "Jag har redan gått med" })
      .click();
    await expect(
      recovered.getByRole("heading", { name: "Återgå till ditt bolag" }),
    ).toBeVisible();

    // A recovery code for another party is rejected before recovery.
    await recovered
      .getByRole("textbox", { name: "Spelkod", exact: true })
      .fill(other.joinCode);
    await recovered.getByLabel("Privat återställningskod").fill(token);
    await recovered.getByRole("button", { name: "Återgå" }).click();
    await expect(
      recovered.getByRole("alert").filter({
        hasText: "Spelkoden tillhör ett annat sällskap än länken.",
      }),
    ).toBeVisible();

    await recovered
      .getByRole("textbox", { name: "Spelkod", exact: true })
      .fill(party.joinCode);
    await recovered.getByLabel("Privat återställningskod").fill(token);
    await recovered.getByRole("button", { name: "Återgå" }).click();
    await expect(
      recovered.getByRole("heading", { name: "Återställningsbörsen" }),
    ).toBeVisible();
    await expect(
      recovered.getByText("Återhämtad · Åter AB", { exact: true }),
    ).toBeVisible();
    await expect(recovered).toHaveURL(new RegExp(`/play\\?party=${party.id}$`));
    await expectNoHorizontalOverflow(recovered);

    const nav = recovered.getByRole("navigation", { name: "Vyer" });
    const boardLink = nav.getByRole("link", { name: "Börstavla" });
    await expect(boardLink).toHaveAttribute("href", `/tv?party=${party.id}`);
    const box = await boardLink.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);

    await recovered.reload();
    await expect(
      recovered.getByRole("heading", { name: "Återställningsbörsen" }),
    ).toBeVisible();
    await expect(
      recovered.getByText("Återhämtad · Åter AB", { exact: true }),
    ).toBeVisible();
    await expect(recovered).toHaveURL(new RegExp(`/play\\?party=${party.id}$`));
    await expect(nav.getByRole("link", { name: "Börstavla" })).toHaveAttribute(
      "href",
      `/tv?party=${party.id}`,
    );
  } finally {
    await Promise.all([joinContext.close(), recoveredContext.close()]);
  }
});

test("keeps navigation usable when storage or the address rewrite is blocked", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const hostSecret = getHostSecret();
  const scoped = await createPartyViaApi("Blockerad referens");
  const storageContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  await storageContext.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("storage blocked");
      },
    });
  });
  const addressContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  await addressContext.addInitScript(() => {
    window.history.replaceState = () => {
      throw new Error("replaceState blocked");
    };
  });

  try {
    const storagePage = await storageContext.newPage();
    await openPage(storagePage, `/host?party=${scoped.id}`);
    await expect(
      storagePage.getByRole("heading", { name: "Öppna befintligt sällskap" }),
    ).toBeVisible();
    await storagePage
      .getByRole("button", { name: "Skapa ett nytt sällskap" })
      .click();
    await storagePage.getByLabel("Sällskapets namn").fill("Ny utan lagring");
    await storagePage.getByLabel("Värdlösenord").fill(hostSecret);
    await storagePage.getByRole("button", { name: "Skapa sällskap" }).click();
    const savedTvLink = await storagePage
      .getByRole("link", { name: "Öppna sällskapets börstavla" })
      .getAttribute("href");
    const newParty = savedTvLink
      ? new URL(savedTvLink).searchParams.get("party")
      : null;
    if (!newParty)
      throw new Error("Host view for Ny utan lagring has no party id.");
    await expect(storagePage).toHaveURL(
      new RegExp(`/host\\?party=${newParty}$`),
    );
    await expect(
      storagePage.getByRole("heading", { name: "Gå med i Ny utan lagring" }),
    ).toBeVisible();
    await expect(
      storagePage.getByRole("button", { name: "Öppna handeln" }),
    ).toBeVisible();
    const blockedNav = storagePage.getByRole("navigation", { name: "Vyer" });
    await expect(
      blockedNav.getByRole("link", { name: "Börstavla" }),
    ).toHaveAttribute("href", `/tv?party=${newParty}`);
    await expect(
      blockedNav.getByRole("link", { name: "Spelare" }),
    ).toHaveAttribute("href", `/play?party=${newParty}`);
    await storagePage.getByRole("button", { name: "Byt sällskap" }).click();
    await expect(
      storagePage.getByRole("heading", { name: "Öppna befintligt sällskap" }),
    ).toBeVisible();
    await expect(
      storagePage.getByText(/Länken pekar på ett bestämt sällskap/),
    ).toHaveCount(0);
    await expect(
      storagePage.getByRole("link", {
        name: "Öppna ditt sparade sällskap i stället",
      }),
    ).toHaveCount(0);

    const addressPage = await addressContext.newPage();
    await openPage(addressPage, `/host?party=${scoped.id}`);
    await expect(
      addressPage.getByRole("button", { name: "Skapa ett nytt sällskap" }),
    ).toBeVisible();
    await addressPage
      .getByRole("button", { name: "Skapa ett nytt sällskap" })
      .click();
    await addressPage.getByLabel("Sällskapets namn").fill("Eget utan adress");
    await addressPage.getByLabel("Värdlösenord").fill(hostSecret);
    await addressPage.getByRole("button", { name: "Skapa sällskap" }).click();
    const addressTvLink = await addressPage
      .getByRole("link", { name: "Öppna sällskapets börstavla" })
      .getAttribute("href");
    const created = addressTvLink
      ? new URL(addressTvLink).searchParams.get("party")
      : null;
    if (!created)
      throw new Error("Host view for Eget utan adress has no party id.");
    await expect(addressPage).toHaveURL(
      new RegExp(`/host\\?party=${scoped.id}$`),
    );
    await expect(
      addressPage.getByRole("alert").filter({
        hasText: "Adressen kunde inte uppdateras",
      }),
    ).toBeVisible();
    await expect(
      addressPage.getByRole("heading", { name: "Gå med i Eget utan adress" }),
    ).toBeVisible();
    const addressNav = addressPage.getByRole("navigation", { name: "Vyer" });
    await expect(
      addressNav.getByRole("link", { name: "Börstavla" }),
    ).toHaveAttribute("href", `/tv?party=${created}`);
    await expect(
      addressNav.getByRole("link", { name: "Spelare" }),
    ).toHaveAttribute("href", `/play?party=${created}`);
  } finally {
    await Promise.all([storageContext.close(), addressContext.close()]);
  }
});
