import { expect, test } from "@playwright/test";
import {
  getHostSecret,
  openPage,
  startTestServer,
  stopTestServer,
} from "./test-server.js";

test.beforeAll(async () => {
  await startTestServer("activity-halts.sqlite");
});

test.afterAll(async () => {
  await stopTestServer();
});

test("starting and closing an activity drives the public halt and trading controls", async ({
  browser,
}) => {
  const hostContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const tvContext = await browser.newContext({
    viewport: { width: 1280, height: 720 },
  });
  const playerContexts = await Promise.all(
    ["A", "B"].map(() =>
      browser.newContext({ viewport: { width: 390, height: 844 } }),
    ),
  );
  const hostPage = await hostContext.newPage();
  const tvPage = await tvContext.newPage();
  const firstPlayer = await playerContexts[0]!.newPage();
  const secondPlayer = await playerContexts[1]!.newPage();
  const players = [
    { name: "Snöflingan", companyName: "Flinga AB" },
    { name: "Norrskenet", companyName: "Polaris AB" },
  ] as const;

  try {
    await openPage(hostPage, "/host");
    await hostPage.getByLabel("Sällskapets namn").fill("Aktivitetsrepetition");
    await hostPage.getByLabel("Värdlösenord").fill(getHostSecret());
    await hostPage.getByRole("button", { name: "Skapa sällskap" }).click();
    await expect(
      hostPage.getByRole("heading", { name: "Deltagare" }),
    ).toBeVisible();
    const joinCode = (await hostPage.locator(".join-code").innerText()).trim();
    const tvLink = await hostPage
      .getByRole("link", { name: "Öppna sällskapets börstavla" })
      .getAttribute("href");
    if (!tvLink) throw new Error("Host view did not provide the TV link.");
    await openPage(tvPage, tvLink);

    for (const [index, player] of players.entries()) {
      const page = index === 0 ? firstPlayer : secondPlayer;
      await openPage(page, `/play?code=${encodeURIComponent(joinCode)}`);
      await page.getByLabel("Spelkod").fill(joinCode);
      await page.getByLabel("Spelarnamn").fill(player.name);
      await page.getByLabel("Bolagsnamn").fill(player.companyName);
      await page.getByRole("button", { name: "Gå med" }).click();
      await expect(
        page.getByRole("heading", { name: "Aktivitetsrepetition" }),
      ).toBeVisible();
    }

    await hostPage.getByRole("button", { name: "Öppna handeln" }).click();
    await hostPage.getByRole("button", { name: "Bekräfta öppning" }).click();
    await expect(
      tvPage.getByText("Handeln är öppen", { exact: true }),
    ).toBeVisible();

    const buyOther = firstPlayer.getByRole("button", {
      name: `Köp aktier i ${players[1].companyName}`,
    });
    await buyOther.click();
    await firstPlayer.getByLabel("Antal aktier").fill("1");
    await firstPlayer.getByRole("button", { name: "Förhandsgranska" }).click();
    await firstPlayer.getByRole("button", { name: "Bekräfta köp" }).click();
    await expect(
      firstPlayer.getByRole("status").filter({ hasText: "Köpte 1 aktie" }),
    ).toBeVisible();

    await hostPage.getByLabel("Aktivitetens namn").fill("Stafetten");
    await hostPage.getByRole("button", { name: "Lägg till aktivitet" }).click();
    await expect(hostPage.getByText("Aktiviteten lades till.")).toBeVisible();
    await expect(
      hostPage.getByRole("button", { name: "Starta aktivitet" }),
    ).toBeVisible();

    await hostPage.getByRole("button", { name: "Starta aktivitet" }).click();
    await expect(
      hostPage.getByText("Aktiviteten startade och handeln pausades."),
    ).toBeVisible();
    await expect(
      tvPage.getByText("Handel pausad – aktivitet pågår", { exact: true }),
    ).toBeVisible();
    await expect(
      tvPage.locator(".tv-header").getByText("Stafetten", { exact: true }),
    ).toBeVisible();
    await expect(
      firstPlayer
        .getByRole("region", { name: "Börshändelser" })
        .getByText("Handel pausad – aktivitet pågår", { exact: true }),
    ).toBeVisible();
    await expect(
      firstPlayer
        .getByRole("region", { name: "Börshändelser" })
        .getByText("Aktivitet pågår: Stafetten", { exact: true }),
    ).toBeVisible();
    await expect(
      firstPlayer
        .locator(".player-market")
        .getByText("Handel pausad – aktivitet pågår", { exact: true }),
    ).toHaveCount(1);
    await expect(buyOther).toBeDisabled();
    await expect(
      firstPlayer.getByRole("button", {
        name: `Sälj aktier i ${players[1].companyName}`,
      }),
    ).toBeDisabled();

    await test.step("reloading and reconnecting keeps the activity halt", async () => {
      await firstPlayer.reload();
      await expect(
        firstPlayer
          .getByRole("region", { name: "Börshändelser" })
          .getByText("Handel pausad – aktivitet pågår", { exact: true }),
      ).toBeVisible();
      await expect(
        firstPlayer.getByRole("button", {
          name: `Köp aktier i ${players[1].companyName}`,
        }),
      ).toBeDisabled();
      await tvPage.reload();
      await expect(
        tvPage.getByText("Handel pausad – aktivitet pågår", { exact: true }),
      ).toBeVisible();
      await expect(
        tvPage.locator(".tv-header").getByText("Stafetten", { exact: true }),
      ).toBeVisible();
    });

    await test.step("manual reopen is rejected while the activity is active", async () => {
      await hostPage.getByRole("button", { name: "Återuppta handeln" }).click();
      await hostPage.getByRole("button", { name: "Bekräfta öppning" }).click();
      await expect(
        hostPage.getByRole("alert").filter({
          hasText: 'kan inte öppnas medan aktiviteten "Stafetten" pågår',
        }),
      ).toBeVisible();
      await expect(
        tvPage.getByText("Handel pausad – aktivitet pågår", { exact: true }),
      ).toBeVisible();
    });

    const activity = hostPage
      .locator("details.host-activity")
      .filter({ hasText: "Stafetten" });
    await activity.locator("summary").click();
    await activity.getByLabel(players[0].companyName).selectOption("first");
    await hostPage
      .getByRole("button", { name: "Förhandsgranska resultat" })
      .click();
    await expect(
      hostPage.getByRole("heading", { name: "Förhandsgranskade kurser" }),
    ).toBeVisible();
    await hostPage.getByRole("button", { name: "Fastställ resultat" }).click();
    await expect(
      hostPage.locator(".host-activities").filter({ hasText: "Stafetten" }),
    ).toContainText("Fastställd · Aktivitet pågår");
    await expect(
      tvPage.getByText("Handel pausad – aktivitet pågår", { exact: true }),
    ).toBeVisible();
    await expect(buyOther).toBeDisabled();

    await hostPage.getByRole("button", { name: "Avsluta aktivitet" }).click();
    await expect(hostPage.getByText("Aktiviteten avslutades.")).toBeVisible();
    await expect(
      tvPage.getByText("Handeln är öppen", { exact: true }),
    ).toBeVisible();
    await expect(
      hostPage.getByText("Handeln är öppen", { exact: true }).first(),
    ).toBeVisible();
    await expect(buyOther).toBeEnabled();

    await hostPage.getByLabel("Aktivitetens namn").fill("Inställd aktivitet");
    await hostPage.getByRole("button", { name: "Lägg till aktivitet" }).click();
    await expect(
      hostPage.getByRole("button", { name: "Starta aktivitet" }),
    ).toBeVisible();
    const secondActivity = hostPage
      .locator(".host-activity-entry")
      .filter({ hasText: "Inställd aktivitet" });
    await secondActivity
      .getByRole("button", { name: "Starta aktivitet" })
      .click();
    await expect(
      tvPage.getByText("Handel pausad – aktivitet pågår", { exact: true }),
    ).toBeVisible();
    await secondActivity
      .getByRole("button", { name: "Avbryt aktivitet" })
      .click();
    await expect(hostPage.getByText("Aktiviteten ställdes in.")).toBeVisible();
    await expect(
      tvPage.getByText("Handeln är öppen", { exact: true }),
    ).toBeVisible();
    await expect(buyOther).toBeEnabled();
  } finally {
    await hostContext.close();
    await tvContext.close();
    await Promise.all(playerContexts.map((context) => context.close()));
  }
});
