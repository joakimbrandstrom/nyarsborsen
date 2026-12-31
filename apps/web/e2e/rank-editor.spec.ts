import { expect, test } from "@playwright/test";
import type { HostSnapshot, PublicSnapshot } from "@nyarsborsen/shared/live";
import {
  expectNoHorizontalOverflow,
  getHostSecret,
  getServerUrl,
  openPage,
  startTestServer,
  stopTestServer,
} from "./test-server.js";

test.beforeAll(async () => {
  await startTestServer("rank-editor.sqlite");
});

test.afterAll(async () => {
  await stopTestServer();
});

async function api<T>(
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

const tenPlayers = [
  { name: "Snöflingan", companyName: "Flinga AB" },
  { name: "Norrskenet", companyName: "Polaris AB" },
  { name: "Gnistret", companyName: "Gnista AB" },
  { name: "Midvintersolen", companyName: "Isprisma AB" },
  { name: "Kometen", companyName: "Stjärnfall AB" },
  { name: "Vintergatan", companyName: "Vinterbana AB" },
  { name: "Frostvinden", companyName: "Frostvind AB" },
  { name: "Lyktan", companyName: "Lyktstolpen AB" },
  { name: "Skymningen", companyName: "Skymningsljus AB" },
  { name: "Glöden", companyName: "Girland AB" },
] as const;

async function setupParty(
  name: string,
  players: readonly { name: string; companyName: string }[],
  options: { lastPlacePenalty?: boolean } = {},
) {
  const created = await api<{
    party: { id: string; joinCode: string };
    token: string;
  }>("/api/parties", {
    body: { name, hostSecret: getHostSecret() },
  });
  const partyId = created.party.id;
  for (const player of players) {
    await api("/api/parties/join", {
      body: { ...player, joinCode: created.party.joinCode },
    });
  }
  const host = await api<HostSnapshot>(
    `/api/parties/${partyId}/snapshot/host`,
    {
      token: created.token,
    },
  );
  if (options.lastPlacePenalty) {
    await api(`/api/parties/${partyId}/market/rules`, {
      token: created.token,
      body: { ...host.party.marketRules, lastPlacePenalty: true },
    });
  }
  await api(`/api/parties/${partyId}/market/status`, {
    token: created.token,
    body: { state: "open", idempotencyKey: `open-${partyId}` },
  });
  return {
    partyId,
    joinCode: created.party.joinCode,
    hostToken: created.token,
  };
}

async function openHost(
  hostPage: import("@playwright/test").Page,
  partyId: string,
  joinCode: string,
) {
  await openPage(hostPage, `/host?party=${encodeURIComponent(partyId)}`);
  await hostPage.getByLabel("Spelkod", { exact: true }).fill(joinCode);
  await hostPage.getByLabel("Värdlösenord").fill(getHostSecret());
  await hostPage.getByRole("button", { name: "Öppna sällskap" }).click();
  await expect(
    hostPage.getByRole("heading", { name: "Deltagare" }),
  ).toBeVisible();
}

async function openActivity(
  hostPage: import("@playwright/test").Page,
  gameName: string,
) {
  const activity = hostPage.locator("details.host-activity").filter({
    hasText: gameName,
  });
  await activity.locator("summary").click();
  await expect(activity.getByLabel("Svårighetsgrad")).toBeVisible();
  return activity;
}

function cardFor(
  hostPage: import("@playwright/test").Page,
  companyName: string,
) {
  return hostPage.locator(".rank-card").filter({ hasText: companyName });
}

test("mobile host ranks, ties, corrects, and settles ten participants in one preview", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const gameName = "Tiopersonersstafetten";
  const { partyId, joinCode, hostToken } = await setupParty(
    "Tiopersonersrepetition",
    tenPlayers,
    { lastPlacePenalty: true },
  );
  const game = await api<{ id: string }>(`/api/parties/${partyId}/games`, {
    token: hostToken,
    body: { name: gameName, idempotencyKey: "rank-editor-ten-game" },
  });
  await api(`/api/parties/${partyId}/games/${game.id}/start`, {
    token: hostToken,
    body: { idempotencyKey: "rank-editor-ten-start" },
  });

  const hostContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  const tvContext = await browser.newContext({
    viewport: { width: 1280, height: 720 },
  });
  const hostPage = await hostContext.newPage();
  const tvPage = await tvContext.newPage();

  try {
    await openHost(hostPage, partyId, joinCode);
    await openPage(tvPage, `/tv?party=${encodeURIComponent(partyId)}`);
    await expect(
      tvPage.getByText("Handel pausad – aktivitet pågår", { exact: true }),
    ).toBeVisible();
    const activity = await openActivity(hostPage, gameName);
    await expectNoHorizontalOverflow(hostPage);
    await expect(activity.getByLabel("Svårighetsgrad")).toHaveValue("normal");
    const firstSlot = hostPage.getByRole("region", {
      name: "Placering 1: Förstaplats",
    });
    const secondSlot = hostPage.getByRole("region", {
      name: "Placering 2: Andraplats",
    });
    const thirdSlot = hostPage.getByRole("region", {
      name: "Placering 3: Tredjeplats",
    });
    const fifthSlot = hostPage.getByRole("region", {
      name: "Placering 5: Femteplats",
    });
    const unrankedPool = hostPage.getByRole("region", {
      name: "Ej placerade deltagare",
    });

    await expect(firstSlot).toContainText("+20,00 % → +10,00 %");
    await expect(firstSlot).toContainText("Normal (0,5×)");

    await test.step("rank all ten quickly with one tap per participant", async () => {
      for (const player of tenPlayers) {
        const card = unrankedPool
          .locator(".rank-card")
          .filter({ hasText: player.companyName });
        await card.getByRole("button", { name: "Placera", exact: true }).tap();
      }
      await expect(unrankedPool).toContainText("Alla deltagare är placerade.");
      await expect(hostPage.locator(".rank-card")).toHaveCount(10);
      for (const [index, player] of tenPlayers.entries()) {
        const slot = hostPage.getByRole("region", {
          name: `Placering ${index + 1}: ${
            [
              "Förstaplats",
              "Andraplats",
              "Tredjeplats",
              "Fjärdeplats",
              "Femteplats",
              "Sjätteplats",
              "Sjundeplats",
              "Åttondeplats",
              "Niondeplats",
              "Tiondeplats",
            ][index]
          }`,
        });
        await expect(slot).toContainText(player.companyName);
      }
      await expectNoHorizontalOverflow(hostPage);
    });

    await test.step("reorder, share a position, correct and remove a placement", async () => {
      const secondPlayerCard = cardFor(hostPage, tenPlayers[1].companyName);
      await secondPlayerCard
        .getByRole("button", { name: "Upp", exact: true })
        .tap();
      await expect(firstSlot.locator(".rank-card")).toHaveCount(2);
      await expect(firstSlot).toContainText("Delad placering · 2");
      await secondPlayerCard
        .getByRole("button", { name: "Ner", exact: true })
        .tap();
      await expect(firstSlot.locator(".rank-card")).toHaveCount(1);
      await expect(secondSlot.locator(".rank-card")).toHaveCount(1);

      const fifthPlayerCard = cardFor(hostPage, tenPlayers[4].companyName);
      await fifthPlayerCard
        .getByRole("button", { name: "Välj", exact: true })
        .tap();
      await hostPage
        .getByRole("button", { name: "Placera här – Tredjeplats" })
        .tap();
      await expect(thirdSlot.locator(".rank-card")).toHaveCount(2);
      await fifthPlayerCard.locator("select").first().selectOption("fifth");
      await expect(thirdSlot.locator(".rank-card")).toHaveCount(1);
      await expect(fifthSlot.locator(".rank-card")).toHaveCount(1);

      await cardFor(hostPage, tenPlayers[5].companyName)
        .getByRole("button", { name: "Ta bort", exact: true })
        .tap();
      await expect(unrankedPool).toContainText(tenPlayers[5].companyName);
      await expect(
        hostPage.getByRole("region", { name: "Placering 6: Sjätteplats" }),
      ).not.toContainText(tenPlayers[5].companyName);
    });

    await test.step("apply difficulty, custom exact impact and explicit last place", async () => {
      await cardFor(hostPage, tenPlayers[1].companyName)
        .getByRole("button", { name: "Upp", exact: true })
        .tap();
      await expect(firstSlot).toContainText("Delad placering · 2");

      await activity.getByLabel("Svårighetsgrad").selectOption("easy");
      await expect(firstSlot).toContainText(
        "+20,00 % → +5,00 % · Lätt (0,25×)",
      );
      await expect(activity).toContainText(
        /Egen ändring anges i exakta procent och påverkas inte av svårighetsgraden/,
      );

      const customPlayer = tenPlayers[9];
      const customCard = cardFor(hostPage, customPlayer.companyName);
      await customCard.locator("select").first().selectOption("custom");
      const otherResults = hostPage.getByRole("region", {
        name: "Övriga resultat",
      });
      await expect(otherResults).toContainText(customPlayer.companyName);
      await customCard.locator('input[type="number"]').fill("12.34");
      await expect(otherResults).toContainText(
        "Egen ändring – exakt procent, påverkas inte av svårighetsgraden",
      );

      const lastPlayer = tenPlayers[3];
      const lastCard = cardFor(hostPage, lastPlayer.companyName);
      await lastCard.getByRole("checkbox").tap();
      const previewButton = activity.getByRole("button", {
        name: "Förhandsgranska resultat",
      });
      await expect(previewButton).toBeDisabled();
      await lastCard.locator("select").nth(1).selectOption("penalty");
      await expect(lastCard).toContainText(
        "Sistaplatsavdrag valt · −10,00 % → −2,50 %",
      );
      await expect(previewButton).toBeEnabled();
      await expectNoHorizontalOverflow(hostPage);
    });

    await test.step("preview all effective changes once and confirm without double submission or reopening trading", async () => {
      await activity
        .getByRole("button", { name: "Förhandsgranska resultat" })
        .tap();
      const confirm = hostPage.locator(".host-confirm");
      await expect(
        hostPage.getByRole("heading", { name: "Förhandsgranskade kurser" }),
      ).toBeVisible();
      await expect(confirm).toContainText("Svårighetsgrad: Lätt (0,25×)");
      await expect(confirm.locator(".host-records > li")).toHaveCount(9);
      await expect(confirm).toContainText(tenPlayers[0].companyName);
      await expect(confirm).toContainText(tenPlayers[1].companyName);
      await expect(confirm).toContainText("105,00");
      await expect(confirm).toContainText(
        "Fjärdeplats · Sistaplatsavdrag valt",
      );
      await expect(confirm).toContainText("Bas −10,00 % · Effekt −2,50 %");
      await expect(confirm).toContainText("97,50");
      await expect(confirm).toContainText(
        "Egen ändring · Bas +12,34 % · Effekt +12,34 %",
      );
      await expect(confirm).toContainText("112,34");
      await expect(confirm).not.toContainText(tenPlayers[5].companyName);
      await expect(confirm).not.toContainText("Sistaplats · Bas");
      await expectNoHorizontalOverflow(hostPage);

      const settleButton = hostPage.getByRole("button", {
        name: "Fastställ resultat",
      });
      const hostSnapshotUrl = `**/api/parties/${partyId}/snapshot/host`;
      let releaseHostSnapshot!: () => void;
      const hostSnapshotGate = new Promise<void>((resolve) => {
        releaseHostSnapshot = resolve;
      });
      let heldHostSnapshot = false;
      await hostPage.route(hostSnapshotUrl, async (route) => {
        if (!heldHostSnapshot) {
          heldHostSnapshot = true;
          await hostSnapshotGate;
        }
        await route.continue();
      });
      await settleButton.evaluate((button) => {
        (button as HTMLButtonElement).click();
        (button as HTMLButtonElement).click();
      });
      await expect(
        hostPage.getByText("Resultatet fastställdes."),
      ).toBeVisible();
      await expect(hostPage.locator(".host-settled-notice")).toContainText(
        "Resultatet är fastställt. Uppdaterar börsläget…",
      );
      await expect(
        hostPage.getByRole("button", { name: "Fastställ resultat" }),
      ).toBeDisabled();
      await expect(
        hostPage.getByRole("button", { name: "Ändra resultat" }),
      ).toBeDisabled();
      await expect(
        cardFor(hostPage, tenPlayers[0].companyName).locator("select").first(),
      ).toBeDisabled();
      releaseHostSnapshot();
      await expect(
        hostPage.locator(".host-activities").filter({ hasText: gameName }),
      ).toContainText("Fastställd · Aktivitet pågår");
      await expect(
        hostPage.getByRole("button", { name: "Återuppta handeln" }),
      ).toBeDisabled();
      await expect(
        tvPage.getByText("Handel pausad – aktivitet pågår", { exact: true }),
      ).toBeVisible();
      const snapshot = await api<PublicSnapshot>(
        `/api/parties/${partyId}/snapshot/public`,
      );
      expect(
        snapshot.news.filter(
          (item) =>
            item.kind === "game" && item.reason === `Resultat för ${gameName}`,
        ),
      ).toHaveLength(1);

      await hostPage.getByRole("button", { name: "Avsluta aktivitet" }).tap();
      await expect(hostPage.getByText("Aktiviteten avslutades.")).toBeVisible();
      await expect(
        tvPage.getByText("Handeln är öppen", { exact: true }),
      ).toBeVisible();
    });
  } finally {
    await hostContext.close();
    await tvContext.close();
  }
});

test("drag-and-drop and keyboard controls rank, tie and remove participants on a laptop", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const players = [
    { name: "Vinterprovet", companyName: "Flinga Test AB" },
    { name: "Norrskenet", companyName: "Polaris Test AB" },
    { name: "Gnistret", companyName: "Gnista Test AB" },
  ] as const;
  const gameName = "Tangentbordsstafetten";
  const { partyId, joinCode, hostToken } = await setupParty(
    "Tangentbordsrepetition",
    players,
  );
  const game = await api<{ id: string }>(`/api/parties/${partyId}/games`, {
    token: hostToken,
    body: { name: gameName, idempotencyKey: "rank-editor-keyboard-game" },
  });
  await api(`/api/parties/${partyId}/games/${game.id}/start`, {
    token: hostToken,
    body: { idempotencyKey: "rank-editor-keyboard-start" },
  });
  const hostContext = await browser.newContext({
    viewport: { width: 1366, height: 768 },
  });
  const hostPage = await hostContext.newPage();
  try {
    await openHost(hostPage, partyId, joinCode);
    await openActivity(hostPage, gameName);
    const firstSlot = hostPage.getByRole("region", {
      name: "Placering 1: Förstaplats",
    });
    const secondSlot = hostPage.getByRole("region", {
      name: "Placering 2: Andraplats",
    });
    const unrankedPool = hostPage.getByRole("region", {
      name: "Ej placerade deltagare",
    });

    await test.step("drag cards onto ranked slots, tie them and drag one back", async () => {
      const firstCard = cardFor(hostPage, players[0].companyName);
      await expect(firstCard.locator(".rank-card-name")).toHaveText(
        players[0].companyName,
      );
      await firstCard.locator(".rank-drag-handle").dragTo(firstSlot);
      await expect(firstSlot).toContainText(players[0].companyName);
      const secondCard = cardFor(hostPage, players[1].companyName);
      await secondCard.locator(".rank-drag-handle").dragTo(firstSlot);
      await expect(firstSlot.locator(".rank-card")).toHaveCount(2);
      await expect(firstSlot).toContainText("Delad placering · 2");
      await cardFor(hostPage, players[0].companyName)
        .locator(".rank-drag-handle")
        .dragTo(secondSlot);
      await expect(firstSlot.locator(".rank-card")).toHaveCount(1);
      await expect(secondSlot.locator(".rank-card")).toHaveCount(1);
      await cardFor(hostPage, players[0].companyName)
        .getByRole("button", { name: "Ta bort", exact: true })
        .click();
      await expect(unrankedPool).toContainText(players[0].companyName);

      await secondSlot.evaluate((target) => {
        const data = new DataTransfer();
        data.setData("text/plain", "external-company");
        target.dispatchEvent(
          new DragEvent("dragover", {
            bubbles: true,
            cancelable: true,
            dataTransfer: data,
          }),
        );
        target.dispatchEvent(
          new DragEvent("drop", {
            bubbles: true,
            cancelable: true,
            dataTransfer: data,
          }),
        );
      });
      await expect(secondSlot.locator(".rank-card")).toHaveCount(0);
      await expect(firstSlot.locator(".rank-card")).toHaveCount(1);
    });

    await test.step("use keyboard activation for selection, placement and moving", async () => {
      const remainingCard = cardFor(hostPage, players[2].companyName);
      const selectButton = remainingCard.getByRole("button", {
        name: "Välj",
        exact: true,
      });
      await selectButton.focus();
      await hostPage.keyboard.press("Enter");
      await expect(
        remainingCard.getByRole("button", { name: "Vald", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      const placeHere = secondSlot.getByRole("button", {
        name: "Placera här – Andraplats",
      });
      await placeHere.focus();
      await hostPage.keyboard.press("Enter");
      await expect(secondSlot.locator(".rank-card")).toHaveCount(1);
      await expect(secondSlot).toContainText(players[2].companyName);
      await expect(
        cardFor(hostPage, players[2].companyName).locator("select").first(),
      ).toBeFocused();

      const secondCard = cardFor(hostPage, players[1].companyName);
      const moveDown = secondCard.getByRole("button", {
        name: "Ner",
        exact: true,
      });
      await moveDown.focus();
      await hostPage.keyboard.press("Enter");
      await expect(secondSlot.locator(".rank-card")).toHaveCount(2);
      await expect(
        cardFor(hostPage, players[1].companyName).getByRole("button", {
          name: "Ner",
          exact: true,
        }),
      ).toBeFocused();
      await expect(hostPage.locator(".rank-live-region")).toContainText(
        `${players[1].companyName} flyttades till Andraplats (delad placering).`,
      );

      await hostPage.keyboard.press("Shift+Tab");
      await expect(
        cardFor(hostPage, players[1].companyName).getByRole("button", {
          name: "Upp",
          exact: true,
        }),
      ).toBeFocused();
      await hostPage.keyboard.press("Enter");
      await expect(firstSlot.locator(".rank-card")).toHaveCount(1);
      await expect(secondSlot.locator(".rank-card")).toHaveCount(1);
      await expect(
        cardFor(hostPage, players[1].companyName).getByRole("button", {
          name: "Ner",
          exact: true,
        }),
      ).toBeFocused();
      await expect(hostPage.locator(".rank-live-region")).toContainText(
        `${players[1].companyName} flyttades till Förstaplats.`,
      );
    });
  } finally {
    await hostContext.close();
  }
});

test("stale preview blocks confirmation and Ändra resultat restores the editor after one preview request", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const players = [
    { name: "Vinterprovet", companyName: "Flinga Prov AB" },
    { name: "Norrskenet", companyName: "Polaris Prov AB" },
  ] as const;
  const gameName = "Förhandsgranskningsprovet";
  const { partyId, joinCode, hostToken } = await setupParty(
    "Förhandsgranskningsrepetition",
    players,
  );
  const game = await api<{ id: string }>(`/api/parties/${partyId}/games`, {
    token: hostToken,
    body: { name: gameName, idempotencyKey: "rank-editor-stale-game" },
  });
  await api(`/api/parties/${partyId}/games/${game.id}/start`, {
    token: hostToken,
    body: { idempotencyKey: "rank-editor-stale-start" },
  });
  const hostContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  const hostPage = await hostContext.newPage();
  try {
    await openHost(hostPage, partyId, joinCode);
    const activity = await openActivity(hostPage, gameName);
    const firstSelect = cardFor(hostPage, players[0].companyName)
      .locator("select")
      .first();
    await expect(firstSelect).toHaveAttribute(
      "aria-label",
      `Placering för ${players[0].companyName}`,
    );
    await firstSelect.selectOption("first");
    await cardFor(hostPage, players[1].companyName)
      .locator("select")
      .first()
      .selectOption("second");

    let previewRequests = 0;
    hostPage.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().endsWith(`/games/${game.id}/preview`)
      ) {
        previewRequests += 1;
      }
    });
    const previewButton = activity.getByRole("button", {
      name: "Förhandsgranska resultat",
    });
    await previewButton.evaluate((button) => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });
    await expect(
      hostPage.getByRole("heading", { name: "Förhandsgranskade kurser" }),
    ).toBeVisible();
    expect(previewRequests).toBe(1);

    const confirm = hostPage.locator(".host-confirm");
    await expect(confirm).toContainText("Förstaplats");
    await api(`/api/parties/${partyId}/market/status`, {
      token: hostToken,
      body: { state: "halted", idempotencyKey: "rank-editor-stale-halt" },
    });
    await expect(confirm).toContainText(
      "Börsläget har ändrats. Ändra resultat och förhandsgranska igen.",
    );
    await expect(
      hostPage.getByRole("button", { name: "Fastställ resultat" }),
    ).toBeDisabled();

    await hostPage.getByRole("button", { name: "Ändra resultat" }).click();
    await expect(
      hostPage.getByRole("heading", { name: "Förhandsgranskade kurser" }),
    ).toHaveCount(0);
    await expect(previewButton).toBeEnabled();
    await expect(
      cardFor(hostPage, players[0].companyName).locator("select").first(),
    ).toBeEnabled();
    await expect(
      hostPage.getByRole("region", { name: "Placering 1: Förstaplats" }),
    ).toContainText(players[0].companyName);
    await expect(
      hostPage.getByRole("region", { name: "Placering 2: Andraplats" }),
    ).toContainText(players[1].companyName);

    await previewButton.click();
    await expect(
      hostPage.getByRole("heading", { name: "Förhandsgranskade kurser" }),
    ).toBeVisible();
    await expect(
      hostPage.getByRole("button", { name: "Fastställ resultat" }),
    ).toBeEnabled();
  } finally {
    await hostContext.close();
  }
});
