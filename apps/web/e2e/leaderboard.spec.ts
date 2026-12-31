import { expect, test } from "@playwright/test";
import type { PublicSnapshot } from "@nyarsborsen/shared/live";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import {
  api,
  getHostSecret,
  getServerUrl,
  openPage,
  restartTestServer,
  startTestServer,
  stopTestServer,
} from "./test-server.js";

test.beforeAll(async () => {
  await startTestServer("leaderboard.sqlite");
});

test.afterAll(async () => {
  await stopTestServer();
});

test("TV leaderboard shows public returns, tied rank movement, reconnect stability and frozen final standings", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const players = [
    { name: "Aftonstjärnan", companyName: "Afton AB" },
    { name: "Islyktan", companyName: "Islykta AB" },
    { name: "Norrskenet", companyName: "Norrsken AB" },
    { name: "Skymningsljuset", companyName: "Skymning AB" },
  ];
  const created = await api<LobbyHost & { token: string }>("/api/parties", {
    body: {
      name: "Avkastningstavlan",
      publicBaseUrl: getServerUrl(),
      hostSecret: getHostSecret(),
    },
  });
  const partyId = created.party.id;
  const base = `/api/parties/${partyId}`;
  const joined: (LobbyPlayer & { token: string })[] = [];
  for (const player of players) {
    joined.push(
      await api<LobbyPlayer & { token: string }>("/api/parties/join", {
        body: { ...player, joinCode: created.party.joinCode },
      }),
    );
  }
  const [first, second, third, fourth] = joined;
  if (!first || !second || !third || !fourth) {
    throw new Error("Missing test players");
  }
  const targetCompanyId = first.player.company.id;
  await api(`${base}/market/status`, {
    token: created.token,
    body: { state: "open", idempotencyKey: "leaderboard-e2e-open" },
  });
  const trade = (
    player: LobbyPlayer & { token: string },
    quantity: number,
    key: string,
  ) =>
    api(`${base}/trades`, {
      token: player.token,
      body: {
        companyId: targetCompanyId,
        side: "buy",
        quantity,
        expectedQuote: 10_000,
        expectedQuoteRevision: 0,
        idempotencyKey: key,
      },
    });
  await trade(second, 10, "leaderboard-e2e-buy-10");
  await trade(third, 5, "leaderboard-e2e-buy-5");

  const snapshot = () => api<PublicSnapshot>(`${base}/snapshot/public`);
  async function startGame(name: string, key: string) {
    const game = await api<{ id: string }>(`${base}/games`, {
      token: created.token,
      body: { name, idempotencyKey: `${key}-create` },
    });
    await api(`${base}/games/${game.id}/start`, {
      token: created.token,
      body: { idempotencyKey: `${key}-start` },
    });
    return game.id;
  }
  async function settleGame(gameId: string, impactBps: number, key: string) {
    const current = await snapshot();
    await api(`${base}/games/${gameId}/settle`, {
      token: created.token,
      body: {
        outcomes: [
          {
            companyId: targetCompanyId,
            outcome: "custom",
            impactBps,
          },
        ],
        difficulty: "hard",
        expectedRevision: current.party.revision,
        idempotencyKey: `${key}-settle`,
      },
    });
  }
  async function closeGame(gameId: string, key: string) {
    await api(`${base}/games/${gameId}/close`, {
      token: created.token,
      body: { idempotencyKey: `${key}-close` },
    });
  }

  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 },
  });
  const page = await context.newPage();
  async function showMarketOverview() {
    const overview = page.getByRole("button", {
      name: "Visa marknadsöversikt",
    });
    const dismiss = page.getByRole("button", { name: "Dölj resultat" });
    await expect(overview.or(dismiss)).toBeVisible();
    if (await dismiss.isVisible()) await dismiss.click();
    await overview.click();
    await expect(page.locator(".tv-standings")).toBeVisible();
  }
  try {
    await openPage(page, `/tv?party=${partyId}`);
    await expect(
      page.getByRole("heading", { name: "Avkastningstavlan" }),
    ).toBeVisible();
    const rows = page.locator(".tv-standings .tv-ranking li");
    await expect(rows).toHaveCount(4);
    await expect(page.locator(".tv-standings .tv-panel-heading")).toContainText(
      "Värde · avkastning mot startkapital",
    );
    const returns = page.locator(".tv-ranking-return [aria-hidden='true']");
    await expect(returns).toHaveCount(4);
    for (const returnText of await returns.all()) {
      await expect(returnText).toHaveText(/0,00\s%/);
    }
    await expect(page.locator(".tv-rank-movement")).toHaveCount(0);
    await expect(page.locator(".tv-ranking-return").first()).toHaveAttribute(
      "title",
      /Avkastning 0,00.*mot startkapitalet 10\s000,00 virtuella SEK/,
    );

    const baselineGame = await startGame("Nollprovet", "leaderboard-e2e-zero");
    await settleGame(baselineGame, 0, "leaderboard-e2e-zero");
    await closeGame(baselineGame, "leaderboard-e2e-zero");
    await expect(page.locator(".tv-rank-movement")).toHaveCount(4);
    await expect(page.locator(".tv-rank-movement")).toHaveText([
      "= 0",
      "= 0",
      "= 0",
      "= 0",
    ]);

    const gainGame = await startGame("Uppgången", "leaderboard-e2e-gain");
    await settleGame(gainGame, 2_000, "leaderboard-e2e-gain");
    await expect(
      page.getByRole("region", { name: "Resultat för Uppgången" }),
    ).toBeVisible();
    await showMarketOverview();

    const rowFor = (name: string) =>
      page.locator(".tv-standings .tv-ranking li").filter({ hasText: name });
    await expect(rowFor("Aftonstjärnan")).toContainText("10\u00a0000,00");
    await expect(
      rowFor("Aftonstjärnan").locator(
        ".tv-ranking-return [aria-hidden='true']",
      ),
    ).toHaveText("0,00\u00a0%");
    await expect(
      rowFor("Islyktan").locator(".tv-ranking-return [aria-hidden='true']"),
    ).toHaveText("+2,00\u00a0%");
    await expect(
      rowFor("Norrskenet").locator(".tv-ranking-return [aria-hidden='true']"),
    ).toHaveText("+1,00\u00a0%");
    await expect(
      rowFor("Islyktan").locator(".tv-rank-movement"),
    ).toHaveAttribute("aria-label", /oförändrad/);
    await expect(
      rowFor("Norrskenet").locator(".tv-rank-movement"),
    ).toHaveAttribute("aria-label", /Plats ner 1/);
    await expect(
      rowFor("Aftonstjärnan").locator(".tv-rank-movement"),
    ).toHaveText("▼ −2");
    await expect(
      rowFor("Skymningsljuset").locator(".tv-rank-movement"),
    ).toHaveText("▼ −2");
    await expect(
      rowFor("Aftonstjärnan").locator(".tv-rank-number"),
    ).toContainText("3");
    await expect(
      rowFor("Skymningsljuset").locator(".tv-rank-number"),
    ).toContainText("3");

    await closeGame(gainGame, "leaderboard-e2e-gain");
    await expect(page.locator(".tv-rank-movement")).toHaveText([
      "= 0",
      "= 0",
      "= 0",
      "= 0",
    ]);

    const dropGame = await startGame("Nedgången", "leaderboard-e2e-drop");
    await settleGame(dropGame, -4_000, "leaderboard-e2e-drop");
    await expect(
      page.getByRole("region", { name: "Resultat för Nedgången" }),
    ).toBeVisible();
    await showMarketOverview();
    await expect(
      rowFor("Aftonstjärnan").locator(".tv-rank-movement"),
    ).toHaveText("▲ +2");
    await expect(
      rowFor("Skymningsljuset").locator(".tv-rank-movement"),
    ).toHaveText("▲ +2");
    await expect(rowFor("Islyktan").locator(".tv-rank-movement")).toHaveText(
      "▼ −3",
    );
    await expect(
      rowFor("Norrskenet").locator(".tv-ranking-return [aria-hidden='true']"),
    ).toHaveText("−1,40\u00a0%");
    const rankingBeforeReconnect = await page
      .locator(".tv-standings .tv-ranking")
      .evaluate((element) => element.textContent);

    await restartTestServer();
    await openPage(page, `/tv?party=${partyId}`);
    await expect(
      page.getByRole("heading", { name: "Avkastningstavlan" }),
    ).toBeVisible();
    await showMarketOverview();
    expect(
      await page
        .locator(".tv-standings .tv-ranking")
        .evaluate((element) => element.textContent),
    ).toBe(rankingBeforeReconnect);

    const beforeClose = await snapshot();
    const close = await api<unknown>(`${base}/market/close`, {
      token: created.token,
      body: {
        expectedRevision: beforeClose.party.revision,
        idempotencyKey: "leaderboard-e2e-final-close",
      },
    });
    await expect(
      page.getByRole("heading", { name: "Prisceremoni", exact: true }),
    ).toBeVisible();
    const finalRows = page.locator(".tv-final-standings .tv-ranking li");
    await expect(finalRows).toHaveCount(4);
    await expect(
      finalRows
        .filter({ hasText: "Aftonstjärnan" })
        .locator(".tv-rank-movement"),
    ).toHaveText("▲ +2");
    await expect(
      finalRows
        .filter({ hasText: "Islyktan" })
        .locator(".tv-ranking-return [aria-hidden='true']"),
    ).toHaveText("−2,80\u00a0%");
    const frozenFinal = await page
      .locator(".tv-final-standings .tv-ranking")
      .evaluate((element) => element.textContent);

    await api(`${base}/games/${dropGame}/close`, {
      token: created.token,
      body: { idempotencyKey: "leaderboard-e2e-drop-after-final" },
    });
    await openPage(page, `/tv?party=${partyId}`);
    await expect(
      page.getByRole("heading", { name: "Prisceremoni", exact: true }),
    ).toBeVisible();
    expect(
      await page
        .locator(".tv-final-standings .tv-ranking")
        .evaluate((element) => element.textContent),
    ).toBe(frozenFinal);
    const exported = await api<{ results: unknown }>(`${base}/market/export`, {
      token: created.token,
    });
    expect(exported.results).toEqual(close);
  } finally {
    await context.close();
  }
});
