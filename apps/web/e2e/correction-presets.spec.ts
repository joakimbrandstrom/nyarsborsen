import { expect, test } from "@playwright/test";
import {
  getHostSecret,
  openPage,
  startTestServer,
  stopTestServer,
} from "./test-server.js";

test.beforeAll(async () => {
  await startTestServer("correction-presets.sqlite");
});

test.afterAll(async () => {
  await stopTestServer();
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
      await hostPage.getByLabel("Värdlösenord").fill(getHostSecret());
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
