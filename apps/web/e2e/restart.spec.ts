import { expect, test, type Page } from "@playwright/test";
import {
  getHostSecret,
  openPage,
  restartTestServer,
  startTestServer,
  stopTestServer,
} from "./test-server.js";

test.beforeAll(async () => {
  await startTestServer("restart.sqlite");
});

test.afterAll(async () => {
  await stopTestServer();
});

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);
}

test("start a new game after close, join from the old view, open it, and keep both games separate after restart", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const oldName = "Första repetitionsbörsen";
  const newName = "Andra repetitionsbörsen";
  const hostSecret = getHostSecret();
  const hostContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const tvContext = await browser.newContext({
    viewport: { width: 1280, height: 720 },
  });
  const playerContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  let hostPage = await hostContext.newPage();
  let tvPage = await tvContext.newPage();
  let playerPage = await playerContext.newPage();
  let oldTvHref = "";
  let oldCode = "";
  let oldPartyId = "";
  let newPartyId = "";
  let newCode = "";

  try {
    await test.step("complete and close the first game", async () => {
      await openPage(hostPage, "/host");
      await hostPage.getByLabel("Sällskapets namn").fill(oldName);
      await hostPage.getByLabel("Värdlösenord").fill(hostSecret);
      await hostPage.getByRole("button", { name: "Skapa sällskap" }).click();
      await expect(
        hostPage.getByRole("heading", { name: "Deltagare" }),
      ).toBeVisible();
      await expect(hostPage).toHaveURL(/\/host\?party=/);
      oldPartyId = new URL(hostPage.url()).searchParams.get("party") ?? "";
      expect(oldPartyId).not.toBe("");
      oldCode = (await hostPage.locator(".join-code").innerText()).trim();
      oldTvHref =
        (await hostPage
          .getByRole("link", { name: "Öppna sällskapets börstavla" })
          .getAttribute("href")) ?? "";
      expect(oldTvHref).toContain(`party=${oldPartyId}`);

      await openPage(tvPage, oldTvHref);
      await expect(
        tvPage.getByRole("heading", { name: oldName }),
      ).toBeVisible();
      await expect(tvPage.getByText(`Spelkod ${oldCode}`)).toBeVisible();

      await openPage(playerPage, `/play?code=${encodeURIComponent(oldCode)}`);
      await playerPage.getByRole("textbox", { name: "Spelkod" }).fill(oldCode);
      await playerPage.getByLabel("Spelarnamn").fill("Snöflingan");
      await playerPage.getByLabel("Bolagsnamn").fill("Flinga AB");
      await playerPage.getByRole("button", { name: "Gå med" }).click();
      await expect(
        playerPage.getByRole("heading", { name: oldName }),
      ).toBeVisible();
      await expect(playerPage).toHaveURL(
        new RegExp(`/play\\?party=${oldPartyId}$`),
      );

      await hostPage.getByRole("button", { name: "Öppna handeln" }).click();
      await hostPage.getByRole("button", { name: "Bekräfta öppning" }).click();
      await expect(
        hostPage.getByText("Handeln är öppen", { exact: true }),
      ).toBeVisible();
      await expect(
        tvPage.getByText("Handeln är öppen", { exact: true }),
      ).toBeVisible();
      await hostPage.getByRole("button", { name: "Stäng börsen" }).click();
      await hostPage
        .getByRole("button", { name: "Bekräfta stängning" })
        .click();
      await expect(
        hostPage.getByRole("heading", { name: "Slutresultat" }),
      ).toBeVisible();
      await openPage(tvPage, oldTvHref);
      await expect(
        tvPage.getByRole("heading", { name: "Prisceremoni" }),
      ).toBeVisible();
    });

    await test.step("start and adjust the new game from the closed host view", async () => {
      await expect(
        hostPage.getByRole("button", { name: "Starta nytt spel" }),
      ).toBeVisible();
      await hostPage.getByRole("button", { name: "Starta nytt spel" }).click();
      await expect(
        hostPage.getByText(/Ett nytt, oberoende spel skapas/),
      ).toBeVisible();
      await hostPage.getByLabel("Namn på nytt sällskap").fill(newName);
      const share = hostPage.getByRole("checkbox", {
        name: /Gå med i nästa spel/,
      });
      await expect(share).toBeChecked();
      await hostPage
        .getByRole("button", { name: "Bekräfta nytt spel" })
        .click();
      await expect(
        hostPage.getByRole("heading", { name: `Gå med i ${newName}` }),
      ).toBeVisible();
      await expect(hostPage).toHaveURL(/\/host\?party=/);
      newPartyId = new URL(hostPage.url()).searchParams.get("party") ?? "";
      expect(newPartyId).not.toBe("");
      expect(newPartyId).not.toBe(oldPartyId);
      newCode = (await hostPage.locator(".join-code").innerText()).trim();
      expect(newCode).not.toBe(oldCode);
      await expect(hostPage.getByText("Inga deltagare ännu.")).toBeVisible();
      await expect(
        hostPage
          .getByRole("navigation", { name: "Vyer" })
          .getByRole("link", { name: "Börstavla" }),
      ).toHaveAttribute("href", `/tv?party=${newPartyId}`);

      await hostPage
        .getByLabel("Startkurs (virtuella SEK)", { exact: true })
        .fill("150");
      await hostPage.getByRole("button", { name: "Spara börsregler" }).click();
      await expect(hostPage.getByText("Reglerna sparades.")).toBeVisible();
    });

    await test.step("join the next game from the old views and keep both sessions", async () => {
      await expect(
        tvPage.getByRole("heading", { name: "Prisceremoni" }),
      ).toBeVisible();
      await expect(
        tvPage.getByRole("heading", { name: "Gå med i nästa spel" }),
      ).toBeVisible({ timeout: 10_000 });
      await expect(tvPage.getByText(newName)).toBeVisible();
      await expect(tvPage.getByText(`Spelkod ${newCode}`)).toBeVisible();

      const oldHostPage = await hostContext.newPage();
      await openPage(oldHostPage, `/host?party=${oldPartyId}`);
      const shareToggle = oldHostPage.getByRole("checkbox", {
        name: /Gå med i nästa spel/,
      });
      await expect(shareToggle).toBeChecked();
      await shareToggle.click();
      await expect(shareToggle).not.toBeChecked();
      await expect(
        tvPage.getByRole("heading", { name: "Gå med i nästa spel" }),
      ).toHaveCount(0, { timeout: 10_000 });
      await shareToggle.click();
      await expect(shareToggle).toBeChecked();
      await expect(
        tvPage.getByRole("heading", { name: "Gå med i nästa spel" }),
      ).toBeVisible({ timeout: 10_000 });
      await oldHostPage.close();

      await expect(
        playerPage.getByRole("heading", { name: oldName }),
      ).toBeVisible();
      await expect(
        playerPage.getByRole("heading", { name: "Gå med i nästa spel" }),
      ).toBeVisible({ timeout: 10_000 });
      const nextLink = playerPage.getByRole("link", {
        name: "Gå med i nästa spel",
      });
      await expect(nextLink).toHaveAttribute(
        "href",
        new RegExp(`/play\\?code=${newCode}`),
      );
      await nextLink.click();
      await expect(
        playerPage.getByRole("heading", { name: "Gå med i sällskapet" }),
      ).toBeVisible();
      await expect(
        playerPage.getByRole("textbox", { name: "Spelkod" }),
      ).toHaveValue(newCode);
      await playerPage.getByLabel("Spelarnamn").fill("Snöflingan");
      await playerPage.getByLabel("Bolagsnamn").fill("Flinga AB");
      await playerPage.getByRole("button", { name: "Gå med" }).click();
      await expect(
        playerPage.getByRole("heading", { name: newName }),
      ).toBeVisible();
      await expect(playerPage).toHaveURL(
        new RegExp(`/play\\?party=${newPartyId}$`),
      );
      await expect(playerPage.locator(".current-game-code")).toHaveText(
        `Spelkod ${newCode}`,
      );
      await expect(
        playerPage
          .getByRole("navigation", { name: "Vyer" })
          .getByRole("link", { name: "Börstavla" }),
      ).toHaveAttribute("href", `/tv?party=${newPartyId}`);

      // The old player session still opens the closed game and its results.
      await openPage(playerPage, `/play?party=${oldPartyId}`);
      await expect(
        playerPage.getByRole("heading", { name: oldName }),
      ).toBeVisible();
      await expect(
        playerPage.getByRole("heading", { name: "Gå med i nästa spel" }),
      ).toBeVisible();
      await openPage(playerPage, "/play");
      await expect(
        playerPage.getByRole("heading", { name: newName }),
      ).toBeVisible();
    });

    await test.step("open the new market and show the old game already has a next game", async () => {
      await expect(hostPage.getByText("Snöflingan · Flinga AB")).toBeVisible();
      await hostPage.getByRole("button", { name: "Öppna handeln" }).click();
      await hostPage.getByRole("button", { name: "Bekräfta öppning" }).click();
      await expect(
        hostPage.getByText("Handeln är öppen", { exact: true }),
      ).toBeVisible();

      const oldHostPage = await hostContext.newPage();
      await openPage(oldHostPage, `/host?party=${oldPartyId}`);
      await expect(
        oldHostPage.getByRole("heading", { name: `Gå med i ${oldName}` }),
      ).toBeVisible();
      await expect(
        oldHostPage.getByRole("heading", { name: "Slutresultat" }),
      ).toBeVisible();
      await expect(
        oldHostPage.getByText(/Ett nytt spel är redan startat/),
      ).toBeVisible();
      await expect(
        oldHostPage.getByRole("link", { name: "Öppna det nya sällskapet" }),
      ).toHaveAttribute("href", `/host?party=${newPartyId}`);
      await expect(
        oldHostPage.getByRole("button", { name: "Starta nytt spel" }),
      ).toHaveCount(0);
      await oldHostPage.close();
    });

    await test.step("reload and restart keep both games and their sessions separate", async () => {
      await Promise.all([hostPage.close(), tvPage.close(), playerPage.close()]);
      await restartTestServer();

      hostPage = await hostContext.newPage();
      tvPage = await tvContext.newPage();
      playerPage = await playerContext.newPage();

      await openPage(hostPage, "/host");
      await expect(
        hostPage.getByRole("heading", { name: `Gå med i ${newName}` }),
      ).toBeVisible();
      await expect(hostPage).toHaveURL(
        new RegExp(`/host\\?party=${newPartyId}$`),
      );
      await expect(
        hostPage.getByText("Handeln är öppen", { exact: true }),
      ).toBeVisible();

      await openPage(hostPage, `/host?party=${oldPartyId}`);
      await expect(
        hostPage.getByRole("heading", { name: `Gå med i ${oldName}` }),
      ).toBeVisible();
      await expect(
        hostPage.getByRole("heading", { name: "Slutresultat" }),
      ).toBeVisible();

      await openPage(tvPage, oldTvHref);
      await expect(
        tvPage.getByRole("heading", { name: "Prisceremoni" }),
      ).toBeVisible();
      await expect(
        tvPage.getByRole("heading", { name: "Gå med i nästa spel" }),
      ).toBeVisible();

      await openPage(playerPage, "/play");
      await expect(
        playerPage.getByRole("heading", { name: newName }),
      ).toBeVisible();
      await expect(playerPage.locator(".current-game-code")).toHaveText(
        `Spelkod ${newCode}`,
      );
      await openPage(playerPage, `/play?party=${oldPartyId}`);
      await expect(
        playerPage.getByRole("heading", { name: oldName }),
      ).toBeVisible();
      await expect(
        playerPage.getByRole("heading", { name: "Gå med i nästa spel" }),
      ).toBeVisible();

      await expectNoHorizontalOverflow(hostPage);
      await expectNoHorizontalOverflow(playerPage);
      await expectNoHorizontalOverflow(tvPage);
    });
  } finally {
    await Promise.all([
      hostContext.close(),
      tvContext.close(),
      playerContext.close(),
    ]);
  }
});
