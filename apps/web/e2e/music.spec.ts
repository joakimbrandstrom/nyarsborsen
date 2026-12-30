import { expect, test, type Page } from "@playwright/test";
import {
  expectNoHorizontalOverflow,
  getHostSecret,
  newViewportContext,
  openPage,
  startTestServer,
  stopTestServer,
} from "./test-server.js";

const jamUrl =
  "https://open.spotify.com/socialsession/0123456789abcdef?si=fixture";

// The TV dashboard must never render a Spotify Jam panel, heading or music QR,
// even when a valid invitation is configured (issue #83).
const expectNoTvJamPanel = async (tvPage: Page) => {
  await expect(
    tvPage.getByRole("heading", { name: "Gå med i Spotify Jam" }),
  ).toHaveCount(0);
  await expect(tvPage.locator('[class*="tv-music"]')).toHaveCount(0);
  await expect(tvPage.locator("img[src*='music-qr']")).toHaveCount(0);
};

test.beforeAll(async () => {
  await startTestServer("music.sqlite");
});

test.afterAll(async () => {
  await stopTestServer();
});

test("host configures, replaces and removes a Spotify Jam invitation without any TV panel", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const hostContext = await newViewportContext(browser, 390, 844);
  const tvContext = await newViewportContext(browser, 1280, 720);
  const playerContext = await newViewportContext(browser, 390, 844);
  const hostPage = await hostContext.newPage();
  const tvPage = await tvContext.newPage();
  const playerPage = await playerContext.newPage();

  try {
    await openPage(hostPage, "/host");
    await hostPage
      .getByLabel("Sällskapets namn")
      .fill("Musikrepetitionens börs");
    await hostPage.getByLabel("Värdlösenord").fill(getHostSecret());
    await hostPage.getByRole("button", { name: "Skapa sällskap" }).click();
    await expect(
      hostPage.getByRole("heading", { name: "Deltagare" }),
    ).toBeVisible();
    await expect(
      hostPage.getByText("Ingen Jam-länk är konfigurerad."),
    ).toBeVisible();
    const joinCode = (await hostPage.locator(".join-code").innerText()).trim();
    const tvHref =
      (await hostPage
        .getByRole("link", { name: "Öppna sällskapets börstavla" })
        .getAttribute("href")) ?? "";

    await openPage(tvPage, tvHref);
    await expect(
      tvPage.getByRole("heading", { name: "Musikrepetitionens börs" }),
    ).toBeVisible();
    await expect(
      tvPage.getByRole("img", {
        name: "Skanna QR-koden för att gå med i sällskapet",
      }),
    ).toBeVisible();
    await expectNoTvJamPanel(tvPage);

    await openPage(playerPage, `/play?code=${encodeURIComponent(joinCode)}`);
    await playerPage.getByLabel("Spelarnamn").fill("Snöflingan");
    await playerPage.getByLabel("Bolagsnamn").fill("Flinga AB");
    await playerPage.getByRole("button", { name: "Gå med" }).click();
    await expect(
      playerPage.getByRole("heading", { name: "Musikrepetitionens börs" }),
    ).toBeVisible();

    await test.step("add and replace an invitation, TV stays panel-free", async () => {
      await hostPage.getByLabel("Spotify Jam-länk").fill(jamUrl);
      await hostPage.getByRole("button", { name: "Spara och visa" }).click();
      await expect(hostPage.locator(".host-music-status")).toContainText(
        "Panelen visas.",
      );
      await expect(hostPage.locator(".host-music-status")).toContainText(
        jamUrl,
      );

      await expectNoTvJamPanel(tvPage);

      const playerLink = playerPage.getByRole("link", {
        name: "Gå med i Spotify Jam",
      });
      await expect(playerLink).toHaveAttribute("href", jamUrl);
      await expect(playerLink).toHaveAttribute("target", "_blank");
      await expect(playerLink).toHaveAttribute("rel", /noopener/);

      const replacement = "https://open.spotify.com/socialsession/replacement";
      await hostPage.getByLabel("Ersätt Spotify Jam-länk").fill(replacement);
      await hostPage.getByRole("button", { name: "Byt länk och visa" }).click();
      await expect(hostPage.locator(".host-music-status")).toContainText(
        replacement,
      );
      await expect(playerLink).toHaveAttribute("href", replacement);
      await expectNoTvJamPanel(tvPage);
      await expectNoHorizontalOverflow(hostPage);
      await expectNoHorizontalOverflow(tvPage);
      await expectNoHorizontalOverflow(playerPage);
    });

    await test.step("hide, show and remove the invitation", async () => {
      await hostPage.getByRole("button", { name: "Dölj panelen" }).click();
      await expect(hostPage.locator(".host-music-status")).toContainText(
        "Panelen är dold.",
      );
      await expect(
        playerPage.getByRole("link", { name: "Gå med i Spotify Jam" }),
      ).toHaveCount(0);

      await hostPage.getByRole("button", { name: "Visa panelen" }).click();
      await expect(hostPage.locator(".host-music-status")).toContainText(
        "Panelen visas.",
      );
      await expect(
        playerPage.getByRole("link", { name: "Gå med i Spotify Jam" }),
      ).toBeVisible();

      await hostPage.getByRole("button", { name: "Ta bort länken" }).click();
      await hostPage
        .getByRole("button", { name: "Bekräfta borttagning" })
        .click();
      await expect(
        hostPage.getByText("Ingen Jam-länk är konfigurerad."),
      ).toBeVisible();
      await expect(
        playerPage.getByRole("link", { name: "Gå med i Spotify Jam" }),
      ).toHaveCount(0);
      await expectNoTvJamPanel(tvPage);
    });

    await test.step("reject non-Spotify links gracefully", async () => {
      await hostPage
        .getByLabel("Spotify Jam-länk")
        .fill("https://example.com/not-spotify");
      await hostPage.getByRole("button", { name: "Spara och visa" }).click();
      await expect(
        hostPage.getByText(
          "Ange en giltig HTTPS-länk från Spotify (open.spotify.com).",
        ),
      ).toBeVisible();
      await expect(
        hostPage.getByText("Ingen Jam-länk är konfigurerad."),
      ).toBeVisible();
      await expectNoTvJamPanel(tvPage);
    });
  } finally {
    await hostContext.close();
    await tvContext.close();
    await playerContext.close();
  }
});

test("a player who joined with Jam enabled loses the link when the host hides it", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const hostContext = await newViewportContext(browser, 390, 844);
  const tvContext = await newViewportContext(browser, 1280, 720);
  const playerContext = await newViewportContext(browser, 390, 844);
  const hostPage = await hostContext.newPage();
  const tvPage = await tvContext.newPage();
  const playerPage = await playerContext.newPage();

  try {
    await openPage(hostPage, "/host");
    await hostPage.getByLabel("Sällskapets namn").fill("Musikdöljningens börs");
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

    await hostPage.getByLabel("Spotify Jam-länk").fill(jamUrl);
    await hostPage.getByRole("button", { name: "Spara och visa" }).click();
    await expect(hostPage.locator(".host-music-status")).toContainText(
      "Panelen visas.",
    );
    await openPage(tvPage, tvHref);
    await expectNoTvJamPanel(tvPage);

    await openPage(playerPage, `/play?code=${encodeURIComponent(joinCode)}`);
    await playerPage.getByLabel("Spelarnamn").fill("Snöflingan");
    await playerPage.getByLabel("Bolagsnamn").fill("Flinga AB");
    await playerPage.getByRole("button", { name: "Gå med" }).click();
    await expect(
      playerPage.getByRole("link", { name: "Gå med i Spotify Jam" }),
    ).toHaveAttribute("href", jamUrl);

    await hostPage.getByRole("button", { name: "Dölj panelen" }).click();
    await expect(hostPage.locator(".host-music-status")).toContainText(
      "Panelen är dold.",
    );
    await expect(
      playerPage.getByRole("link", { name: "Gå med i Spotify Jam" }),
    ).toHaveCount(0);
    await expectNoTvJamPanel(tvPage);
  } finally {
    await hostContext.close();
    await tvContext.close();
    await playerContext.close();
  }
});
