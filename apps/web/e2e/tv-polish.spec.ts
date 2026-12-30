import { expect, test, type Page } from "@playwright/test";
import {
  getHostSecret,
  openPage,
  startTestServer,
  stopTestServer,
} from "./test-server.js";

test.beforeAll(async () => {
  await startTestServer("tv-polish.sqlite");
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

test("TV presentation controls persist and the board stays usable without motion or sound", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const partyName = "TV-polish repetition";
  const hostContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const tvContext = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
  });
  const playerContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const hostPage = await hostContext.newPage();
  const tvPage = await tvContext.newPage();
  const playerPage = await playerContext.newPage();

  try {
    await openPage(hostPage, "/host");
    await hostPage.getByLabel("Sällskapets namn").fill(partyName);
    await hostPage.getByLabel("Värdlösenord").fill(getHostSecret());
    await hostPage.getByRole("button", { name: "Skapa sällskap" }).click();
    await expect(
      hostPage.getByRole("heading", { name: "Deltagare" }),
    ).toBeVisible();
    const joinCode = (await hostPage.locator(".join-code").innerText()).trim();
    const tvHref =
      (await hostPage
        .getByRole("link", { name: "Öppna sällskapets börstavla" })
        .getAttribute("href")) ?? "";
    expect(tvHref).toContain("party=");
    await openPage(tvPage, tvHref);
    await expect(
      tvPage.getByRole("heading", { name: partyName }),
    ).toBeVisible();

    await openPage(playerPage, `/play?code=${encodeURIComponent(joinCode)}`);
    await playerPage.getByLabel("Spelarnamn").fill("Vinterprovet");
    await playerPage.getByLabel("Bolagsnamn").fill("Flinga AB");
    await playerPage.getByRole("button", { name: "Gå med" }).click();
    await expect(
      playerPage.getByRole("heading", { name: partyName }),
    ).toBeVisible();

    await hostPage.getByRole("button", { name: "Öppna handeln" }).click();
    await hostPage.getByRole("button", { name: "Bekräfta öppning" }).click();
    await expect(
      tvPage.getByText("Handeln är öppen", { exact: true }),
    ).toBeVisible();
    await expect(
      tvPage.locator(".tv-quote-table").getByText("Flinga AB", { exact: true }),
    ).toBeVisible();

    await test.step("keeps a clear hierarchy and accessible board at TV sizes", async () => {
      await expectNoHorizontalOverflow(tvPage);
      const sizes = await tvPage.evaluate(() => {
        const title = document.querySelector(".tv-header h1");
        const quote = document.querySelector(".tv-quote-table tbody td");
        const buttons = [
          ...document.querySelectorAll<HTMLElement>(".tv-board button"),
        ];
        return {
          title: title
            ? Number.parseFloat(getComputedStyle(title).fontSize)
            : 0,
          quote: quote
            ? Number.parseFloat(getComputedStyle(quote).fontSize)
            : 0,
          smallTargets: buttons.filter(
            (button) =>
              button.getBoundingClientRect().height < 44 ||
              button.getBoundingClientRect().width < 44,
          ).length,
        };
      });
      expect(sizes.title).toBeGreaterThanOrEqual(48);
      expect(sizes.quote).toBeGreaterThanOrEqual(24);
      expect(sizes.smallTargets).toBe(0);

      const ticker = tvPage.getByRole("region", { name: "Börsnytt" });
      await expect(ticker).toBeVisible();
      await expect(ticker.locator(".tv-ticker-track")).toBeVisible();
      await expect(
        ticker.locator('.tv-ticker-group[aria-hidden="true"]'),
      ).toHaveCount(1);
      await expect(tvPage.locator('.tv-sr-only[role="status"]')).toContainText(
        "Handeln är öppen",
      );
      await expect(
        tvPage.getByRole("img", {
          name: /Kurshistorik för Flinga AB/,
        }),
      ).toBeVisible();

      await tvPage.setViewportSize({ width: 1280, height: 720 });
      await expectNoHorizontalOverflow(tvPage);
      await tvPage.setViewportSize({ width: 320, height: 780 });
      await expectNoHorizontalOverflow(tvPage);
      await tvPage.setViewportSize({ width: 1920, height: 1080 });
    });

    await test.step("toggles sound and motion from the keyboard and persists them on the TV", async () => {
      const motionButton = tvPage.getByRole("button", { name: "Rörelse på" });
      await expect(motionButton).toHaveAttribute("aria-pressed", "true");
      await expect(
        tvPage.getByRole("button", { name: "Ljud av" }),
      ).toHaveAttribute("aria-pressed", "false");
      await expect(tvPage.locator("main.tv-board")).toHaveAttribute(
        "data-tv-motion",
        "on",
      );
      await expect(tvPage.locator("main.tv-board")).toHaveAttribute(
        "data-tv-sound",
        "off",
      );

      await motionButton.focus();
      await expect(motionButton).toBeFocused();
      await tvPage.keyboard.press("Enter");
      const stillMotion = tvPage.getByRole("button", { name: "Rörelse av" });
      await expect(stillMotion).toHaveAttribute("aria-pressed", "false");
      await expect(tvPage.locator("main.tv-board")).toHaveAttribute(
        "data-tv-motion",
        "off",
      );
      await expect(tvPage.locator(".tv-ticker-track")).toHaveCount(0);
      await expect(tvPage.locator(".tv-ticker-list")).toBeVisible();
      const quoteAnimation = await tvPage
        .locator(".tv-quote-value")
        .first()
        .evaluate((element) => getComputedStyle(element).animationName);
      expect(quoteAnimation).toBe("none");

      const soundButton = tvPage.getByRole("button", { name: "Ljud av" });
      await soundButton.focus();
      await tvPage.keyboard.press("Space");
      await expect(
        tvPage.getByRole("button", { name: "Ljud på" }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(tvPage.locator("main.tv-board")).toHaveAttribute(
        "data-tv-sound",
        "on",
      );

      await tvPage.reload();
      await expect(
        tvPage.getByRole("heading", { name: partyName }),
      ).toBeVisible();
      await expect(
        tvPage.getByRole("button", { name: "Rörelse av" }),
      ).toHaveAttribute("aria-pressed", "false");
      await expect(
        tvPage.getByRole("button", { name: "Ljud på" }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(tvPage.locator("main.tv-board")).toHaveAttribute(
        "data-tv-motion",
        "off",
      );
      await expect(tvPage.locator("main.tv-board")).toHaveAttribute(
        "data-tv-sound",
        "on",
      );
      await expectNoHorizontalOverflow(tvPage);
    });

    await test.step("supports full-screen control or explains a browser refusal", async () => {
      if (!(await tvPage.evaluate(() => document.fullscreenEnabled))) return;
      const enter = tvPage.getByRole("button", { name: "Helskärm" });
      if ((await enter.count()) === 0) return;
      await enter.click();
      const exit = tvPage.getByRole("button", { name: "Avsluta helskärm" });
      const refusal = tvPage
        .getByRole("alert")
        .filter({ hasText: "Det gick inte att ändra helskärmsläge." });
      await expect(exit.or(refusal)).toBeVisible();
      if (await exit.count()) {
        await expect(exit).toHaveAttribute("aria-pressed", "true");
        await exit.click();
        await expect(
          tvPage.getByRole("button", { name: "Helskärm" }),
        ).toHaveAttribute("aria-pressed", "false");
      } else {
        await expect(enter).toHaveAttribute("aria-pressed", "false");
      }
    });

    await test.step("honours reduced motion on a fresh TV browser", async () => {
      const reducedContext = await browser.newContext({
        viewport: { width: 1280, height: 720 },
        reducedMotion: "reduce",
      });
      const reducedPage = await reducedContext.newPage();
      try {
        await openPage(reducedPage, tvHref);
        await expect(
          reducedPage.getByRole("heading", { name: partyName }),
        ).toBeVisible();
        await expect(
          reducedPage.getByRole("button", { name: "Rörelse av" }),
        ).toHaveAttribute("aria-pressed", "false");
        await expect(
          reducedPage.getByRole("button", { name: "Ljud av" }),
        ).toHaveAttribute("aria-pressed", "false");
        await expect(reducedPage.locator("main.tv-board")).toHaveAttribute(
          "data-tv-motion",
          "off",
        );
        await expect(reducedPage.locator(".tv-ticker-list")).toBeVisible();
        await expectNoHorizontalOverflow(reducedPage);
      } finally {
        await reducedContext.close();
      }
    });
  } finally {
    await Promise.all([
      hostContext.close(),
      tvContext.close(),
      playerContext.close(),
    ]);
  }
});
