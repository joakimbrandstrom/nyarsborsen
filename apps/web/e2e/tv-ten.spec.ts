import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type { HostSnapshot, PublicSnapshot } from "@nyarsborsen/shared/live";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import {
  api,
  getHostSecret,
  getServerUrl,
  openPage,
  startTestServer,
  stopTestServer,
} from "./test-server.js";

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

let seededPartyId = "";
let seededJoinCode = "";
let seededHostToken = "";

const tenPlayers = [
  { name: "Snöflingan", companyName: "Flinga AB" },
  { name: "Norrskenet", companyName: "Polaris AB" },
  { name: "Gnistret", companyName: "Gnista AB" },
  { name: "Midvintersolens Väktare", companyName: "Isprismornas AB" },
  { name: "Kometen", companyName: "Stjärnfall AB" },
  { name: "Vintergatan", companyName: "Vintergatans AB" },
  { name: "Frostvinden", companyName: "Frostvindens AB" },
  { name: "Lyktan", companyName: "Lyktstolpens AB" },
  { name: "Skymningen", companyName: "Skymningsljusets AB" },
  { name: "Glöden", companyName: "Glödande Girlander AB" },
];

function runSeed(extraEnvironment: NodeJS.ProcessEnv = {}) {
  return spawnSync(
    process.execPath,
    [join(repositoryRoot, "scripts/seed-demo-ten.mjs")],
    {
      cwd: repositoryRoot,
      env: {
        PATH: process.env.PATH ?? "",
        HOST_SECRET: getHostSecret(),
        NYARSBORSEN_URL: getServerUrl(),
        ...extraEnvironment,
      },
      encoding: "utf8",
    },
  );
}

test.beforeAll(async () => {
  await startTestServer("tv-ten.sqlite");
  const seeded = runSeed({ DEMO_SEED_CONFIRM: "I_UNDERSTAND" });
  if (seeded.error) throw seeded.error;
  if (seeded.status !== 0) {
    throw new Error(
      `Ten-player seed failed: ${seeded.stderr}\n${seeded.stdout}`,
    );
  }
  const joinCode = seeded.stdout.match(
    /Host recovery code: ([A-Z0-9]{6})/,
  )?.[1];
  if (!joinCode) throw new Error("Ten-player seed did not print a join code.");
  seededJoinCode = joinCode;
  const host = await api<LobbyHost & { token: string }>(
    "/api/parties/host-session",
    {
      body: { joinCode, hostSecret: getHostSecret() },
    },
  );
  seededPartyId = host.party.id;
  seededHostToken = host.token;
  mkdirSync(join(repositoryRoot, "test-results"), { recursive: true });
});

test.afterAll(async () => {
  await stopTestServer();
});

async function settleAnimations(page: Page) {
  await page.evaluate(async () => {
    const finite = document.getAnimations().filter((animation) => {
      const timing = animation.effect?.getComputedTiming();
      return Number.isFinite(timing?.iterations ?? 1);
    });
    await Promise.all(
      finite.map((animation) => animation.finished.catch(() => undefined)),
    );
  });
}

async function expectTenRowLayout(page: Page, height: number) {
  await expect(page.locator(".tv-quote-table tbody tr")).toHaveCount(10);
  await expect(page.locator(".tv-standings .tv-ranking li")).toHaveCount(10);
  await settleAnimations(page);
  const metrics = await page.evaluate(() => {
    const viewport = { width: innerWidth, height: innerHeight };
    const doc = document.documentElement;
    const rect = (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)].map((element) => {
        const box = element.getBoundingClientRect();
        return {
          top: box.top,
          bottom: box.bottom,
          left: box.left,
          right: box.right,
          width: box.width,
          height: box.height,
          text: element.textContent?.trim() ?? "",
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        };
      });
    const quoteTable = document.querySelector<HTMLElement>(".tv-quote-table");
    const standings = document.querySelector<HTMLElement>(".tv-standings");
    const charts = rect(".tv-history-chart");
    const chartLabels = [
      ...document.querySelectorAll<HTMLCanvasElement>(".tv-history-chart"),
    ].map((canvas) => canvas.getAttribute("aria-label") ?? "");
    const header = document.querySelector<HTMLElement>(".tv-header");
    const ticker = document.querySelector<HTMLElement>(".tv-news.tv-ticker");
    const index = document.querySelector<HTMLElement>(".tv-index");
    const indexBox = index?.getBoundingClientRect();
    return {
      viewport,
      docScrollWidth: doc.scrollWidth,
      docScrollHeight: doc.scrollHeight,
      rows: rect(".tv-quote-table tbody tr"),
      rankings: rect(".tv-standings .tv-ranking li"),
      companyNames: rect(".tv-quote-table .tv-company-name"),
      ceos: rect(".tv-quote-table .tv-company-ceo"),
      charts,
      chartLabels,
      quoteTableWidth: quoteTable?.getBoundingClientRect().right ?? Infinity,
      standingsBottom: standings?.getBoundingClientRect().bottom ?? Infinity,
      headerBottom: header?.getBoundingClientRect().bottom ?? Infinity,
      tickerTop: ticker?.getBoundingClientRect().top ?? 0,
      tickerBottom: ticker?.getBoundingClientRect().bottom ?? Infinity,
      headerText: header?.textContent ?? "",
      indexBox: indexBox
        ? {
            top: indexBox.top,
            bottom: indexBox.bottom,
            left: indexBox.left,
            right: indexBox.right,
            width: indexBox.width,
            height: indexBox.height,
            text: index?.textContent?.trim() ?? "",
          }
        : null,
    };
  });

  expect(metrics.viewport.height).toBe(height);
  expect(metrics.docScrollWidth).toBeLessThanOrEqual(metrics.viewport.width);
  expect(metrics.docScrollHeight).toBeLessThanOrEqual(metrics.viewport.height);
  expect(metrics.rows).toHaveLength(10);
  expect(metrics.rankings).toHaveLength(10);
  expect(metrics.companyNames).toHaveLength(10);
  expect(metrics.ceos).toHaveLength(10);
  expect(metrics.charts).toHaveLength(10);
  expect(
    metrics.chartLabels.every((label) => label.includes("Kurshistorik för")),
  ).toBe(true);

  for (const [index, row] of metrics.rows.entries()) {
    expect(row.height).toBeGreaterThan(0);
    expect(row.top).toBeGreaterThanOrEqual(0);
    expect(row.bottom).toBeLessThanOrEqual(metrics.viewport.height + 0.5);
    expect(row.right).toBeLessThanOrEqual(metrics.viewport.width + 0.5);
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
    if (index > 0) {
      expect(row.top).toBeGreaterThanOrEqual(
        metrics.rows[index - 1]!.bottom - 0.5,
      );
    }
  }
  for (const [index, row] of metrics.rankings.entries()) {
    expect(row.height).toBeGreaterThan(0);
    expect(row.top).toBeGreaterThanOrEqual(0);
    expect(row.bottom).toBeLessThanOrEqual(metrics.viewport.height + 0.5);
    expect(row.right).toBeLessThanOrEqual(metrics.viewport.width + 0.5);
    if (index > 0) {
      expect(row.top).toBeGreaterThanOrEqual(
        metrics.rankings[index - 1]!.bottom - 0.5,
      );
    }
  }
  expect(metrics.quoteTableWidth).toBeLessThanOrEqual(metrics.viewport.width);
  expect(metrics.standingsBottom).toBeLessThanOrEqual(metrics.tickerTop + 0.5);
  expect(metrics.headerBottom).toBeLessThanOrEqual(metrics.tickerTop);
  expect(metrics.headerText).toContain("Direktansluten");
  expect(metrics.headerText).toContain("NYÅRS10");
  expect(metrics.indexBox).not.toBeNull();
  expect(metrics.indexBox!.text).toContain("NYÅRS10");
  expect(metrics.indexBox!.width).toBeGreaterThan(0);
  expect(metrics.indexBox!.height).toBeGreaterThan(0);
  expect(metrics.indexBox!.left).toBeGreaterThanOrEqual(0);
  expect(metrics.indexBox!.right).toBeLessThanOrEqual(
    metrics.viewport.width + 0.5,
  );
  expect(metrics.indexBox!.bottom).toBeLessThanOrEqual(
    metrics.headerBottom + 0.5,
  );
  for (const company of metrics.companyNames) {
    expect(company.height).toBeGreaterThan(0);
    expect(company.right).toBeLessThanOrEqual(metrics.viewport.width + 0.5);
  }
  for (const ceo of metrics.ceos) {
    expect(ceo.height).toBeGreaterThan(0);
    expect(ceo.right).toBeLessThanOrEqual(metrics.viewport.width + 0.5);
  }
  for (const chart of metrics.charts) {
    expect(chart.width).toBeGreaterThan(80);
    expect(chart.height).toBeGreaterThan(15);
    expect(chart.left).toBeGreaterThanOrEqual(0);
    expect(chart.right).toBeLessThanOrEqual(metrics.viewport.width + 0.5);
  }
}

test("demo ten-player seed is guarded and creates realistic histories, names and events", async () => {
  test.setTimeout(60_000);
  const rejected = runSeed();
  if (rejected.error) throw rejected.error;
  expect(rejected.status).toBe(1);
  expect(rejected.stderr).toContain("DEMO_SEED_CONFIRM");

  const host = await api<HostSnapshot>(
    "/api/parties/" + seededPartyId + "/snapshot/host",
    {
      token: seededHostToken,
    },
  );
  expect(host.participants).toHaveLength(10);
  expect(host.party.companies).toHaveLength(10);
  expect(host.party.companies.some(({ name }) => name.length > 35)).toBe(true);
  expect(host.participants.some(({ name }) => name.length > 30)).toBe(true);
  expect(host.news.length).toBeGreaterThan(0);
  expect(
    host.news.some(
      (item) => item.kind === "game" && (item.placements?.length ?? 0) === 10,
    ),
  ).toBe(true);
  expect(
    host.tradeTotals.some(
      ({ bought, sold }) => BigInt(bought) > 0n || BigInt(sold) > 0n,
    ),
  ).toBe(true);

  const directions = host.party.companies.map((company) => {
    const points =
      host.history.find(({ companyId }) => companyId === company.id)?.points ??
      [];
    expect(points[0]).toMatchObject({
      revision: 0,
      quote: company.initialQuote,
    });
    const last = points.at(-1)?.quote ?? company.initialQuote;
    return last > company.initialQuote
      ? "up"
      : last < company.initialQuote
        ? "down"
        : "flat";
  });
  expect(directions).toContain("up");
  expect(directions).toContain("down");
  expect(directions).toContain("flat");
  expect(seededJoinCode).toMatch(/^[A-Z0-9]{6}$/);
});

test("ten-participant TV shows every row and ranking at 1920x1080 and 1366x768 and updates in realtime", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const host = await api<LobbyHost & { token: string }>(
    "/api/parties/host-session",
    {
      body: { joinCode: seededJoinCode, hostSecret: getHostSecret() },
    },
  );
  const partyId = host.party.id;
  const tvContext = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
  });
  const tvPage = await tvContext.newPage();
  try {
    await openPage(tvPage, `/tv?party=${partyId}`);
    await expect(
      tvPage.getByRole("heading", { name: host.party.name }),
    ).toBeVisible();
    await expect(tvPage.locator(".tv-status")).toContainText("Direktansluten");
    await expect(
      tvPage.getByRole("button", { name: /^(Rörelse|Ljud) (på|av)$/ }),
    ).toHaveCount(0);
    expect(
      await tvPage.locator("main.tv-board").getAttribute("data-tv-sound"),
    ).toBeNull();
    await expect(
      tvPage.getByRole("button", { name: "Helskärm" }),
    ).toBeVisible();
    await expect(tvPage.locator(".tv-news.tv-ticker")).toBeVisible();
    await expect(
      tvPage.locator(".tv-standings .tv-ranking-return"),
    ).toHaveCount(10);
    await expect(tvPage.locator(".tv-standings .tv-rank-movement")).toHaveCount(
      10,
    );
    await expect(tvPage.locator(".tv-index-name")).toHaveText("NYÅRS10");
    await expect(tvPage.locator(".tv-index-value")).toHaveText(/^\d+,\d{2}$/);
    await expect(tvPage.locator(".tv-index .tv-move")).toContainText("%");
    await expect(tvPage.locator(".tv-index-trend")).toBeVisible();

    await expectTenRowLayout(tvPage, 1080);
    await tvPage.screenshot({
      path: join(repositoryRoot, "test-results", "tv-ten-1920x1080.png"),
    });

    await tvPage.setViewportSize({ width: 1366, height: 768 });
    await expectTenRowLayout(tvPage, 768);
    await tvPage.screenshot({
      path: join(repositoryRoot, "test-results", "tv-ten-1366x768.png"),
    });

    await test.step("reporter overlay is temporary and does not displace the ten-row layout", async () => {
      await tvPage.route("**/snapshot/public", async (route) => {
        const response = await route.fetch();
        const snapshot = (await response.json()) as PublicSnapshot;
        const company = snapshot.party.companies[0]!;
        const now = Date.now();
        snapshot.reporter.active = {
          id: "tv-ten-reporter-overlay",
          revision: snapshot.party.revision,
          createdAt: new Date(now).toISOString(),
          expiresAt: new Date(now + 120_000).toISOString(),
          headline: "Börsen följer kvällens tio bolag",
          report: "Alla tio bolag och investerare hålls synliga på börstavlan.",
          trigger: "manual",
          source: "template",
          companyIds: [company.id],
          sourceEventIds: [],
          changes: [
            {
              companyId: company.id,
              beforeQuote: company.initialQuote,
              quote: company.quote,
            },
          ],
          dismissed: false,
        };
        await route.fulfill({ response, json: snapshot });
      });
      await tvPage.reload();
      await expect(
        tvPage.getByRole("region", { name: "Börsreportern" }),
      ).toBeVisible();
      await expectTenRowLayout(tvPage, 768);
      await tvPage.setViewportSize({ width: 1920, height: 1080 });
      await expectTenRowLayout(tvPage, 1080);
      await tvPage.unroute("**/snapshot/public");
    });

    await test.step("settlement updates quotes and charts without a reload and survives reload", async () => {
      await tvPage.setViewportSize({ width: 1366, height: 768 });
      await tvPage.reload();
      await expect(tvPage.locator(".tv-quote-table tbody tr")).toHaveCount(10);
      const before = await api<PublicSnapshot>(
        `/api/parties/${partyId}/snapshot/public`,
      );
      const company = before.party.companies[0]!;
      const row = tvPage
        .locator(".tv-quote-table tbody tr")
        .filter({ hasText: company.name });
      const quoteBefore = await row.locator(".tv-quote-value").innerText();
      const chartBefore = await row
        .locator(".tv-history-chart")
        .getAttribute("aria-label");
      const countBefore = Number(
        /(\d+) registrerade kurser/.exec(chartBefore ?? "")?.[1] ?? NaN,
      );
      expect(Number.isFinite(countBefore)).toBe(true);
      const indexValueBefore = await tvPage
        .locator(".tv-index-value")
        .innerText();
      const indexTrendBefore = await tvPage
        .locator(".tv-index-trend")
        .getAttribute("aria-label");
      const indexPointsBefore = Number(
        /(\d+) registrerade punkter/.exec(indexTrendBefore ?? "")?.[1] ?? NaN,
      );
      expect(Number.isFinite(indexPointsBefore)).toBe(true);

      const game = await api<{ id: string }>(`/api/parties/${partyId}/games`, {
        token: seededHostToken,
        body: {
          name: "TV-registreringen",
          idempotencyKey: "tv-ten-realtime-game",
        },
      });
      await api(`/api/parties/${partyId}/games/${game.id}/start`, {
        token: seededHostToken,
        body: { idempotencyKey: "tv-ten-realtime-start" },
      });
      await expect(tvPage.locator(".tv-status")).toContainText(
        "Handel pausad – aktivitet pågår",
      );
      await expect(
        tvPage.getByRole("heading", { name: "TV-registreringen" }).first(),
      ).toBeVisible();
      await tvPage
        .getByRole("button", { name: "Visa marknadsöversikt" })
        .click();
      await expectTenRowLayout(tvPage, 768);

      const halted = await api<PublicSnapshot>(
        `/api/parties/${partyId}/snapshot/public`,
      );
      await api(`/api/parties/${partyId}/games/${game.id}/settle`, {
        token: seededHostToken,
        body: {
          outcomes: [
            { companyId: company.id, outcome: "custom", impactBps: 500 },
          ],
          difficulty: "hard",
          expectedRevision: halted.party.revision,
          idempotencyKey: "tv-ten-realtime-settle",
        },
      });
      await expect(
        tvPage.getByRole("region", { name: "Resultat för TV-registreringen" }),
      ).toBeVisible();
      await tvPage.getByRole("button", { name: "Dölj resultat" }).click();
      await tvPage
        .getByRole("button", { name: "Visa marknadsöversikt" })
        .click();
      await expect(row.locator(".tv-quote-value")).not.toHaveText(quoteBefore);
      await expect(row.locator(".tv-history-chart")).toHaveAttribute(
        "aria-label",
        new RegExp(`${countBefore + 1} registrerade kurser`),
      );
      await expect(tvPage.locator(".tv-index-value")).not.toHaveText(
        indexValueBefore,
      );
      await expect(tvPage.locator(".tv-index-trend")).toHaveAttribute(
        "aria-label",
        new RegExp(`${indexPointsBefore + 1} registrerade punkter`),
      );
      await expectTenRowLayout(tvPage, 768);

      await api(`/api/parties/${partyId}/games/${game.id}/close`, {
        token: seededHostToken,
        body: { idempotencyKey: "tv-ten-realtime-close" },
      });
      await expect(tvPage.locator(".tv-status")).toContainText(
        "Handeln är öppen",
      );
      const quoteAfter = await row.locator(".tv-quote-value").innerText();
      await tvPage.reload();
      await expect(tvPage.locator(".tv-quote-table tbody tr")).toHaveCount(10);
      await expect(
        tvPage
          .locator(".tv-quote-table tbody tr")
          .filter({ hasText: company.name })
          .locator(".tv-quote-value"),
      ).toHaveText(quoteAfter);
      await expect(
        tvPage
          .locator(".tv-quote-table tbody tr")
          .filter({ hasText: company.name })
          .locator(".tv-history-chart"),
      ).toHaveAttribute(
        "aria-label",
        new RegExp(`${countBefore + 1} registrerade kurser`),
      );
      await expectTenRowLayout(tvPage, 768);
    });
  } finally {
    await tvContext.close();
  }
});

test("player and host views stay usable with ten participants", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const created = await api<LobbyHost & { token: string }>("/api/parties", {
    body: {
      name: "Tiopartstestet",
      publicBaseUrl: getServerUrl(),
      hostSecret: getHostSecret(),
    },
  });
  const partyId = created.party.id;
  const joinCode = created.party.joinCode;
  const players: (LobbyPlayer & { token: string })[] = [];
  for (const participant of tenPlayers) {
    const joined = await api<LobbyPlayer & { token: string }>(
      "/api/parties/join",
      {
        body: { ...participant, joinCode },
      },
    );
    players.push(joined);
    expect(joined.player.name).toBe(participant.name);
  }
  await api(`/api/parties/${partyId}/market/status`, {
    token: created.token,
    body: { state: "open", idempotencyKey: "tv-ten-usability-open" },
  });

  const sessionFor = (token: string) => ({ partyId, joinCode, token });
  const playerSession = sessionFor(players[0]!.token);
  const hostSession = sessionFor(created.token);
  const playerContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const hostContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  await playerContext.addInitScript(
    ({ id, session }) => {
      localStorage.setItem(`nyarsborsen.player.${id}`, JSON.stringify(session));
      localStorage.setItem("nyarsborsen.player.last", id);
    },
    { id: partyId, session: playerSession },
  );
  await hostContext.addInitScript(
    ({ id, session }) => {
      localStorage.setItem(`nyarsborsen.host.${id}`, JSON.stringify(session));
      localStorage.setItem("nyarsborsen.host.last", id);
    },
    { id: partyId, session: hostSession },
  );
  const playerPage = await playerContext.newPage();
  const hostPage = await hostContext.newPage();
  try {
    await openPage(playerPage, `/play?party=${partyId}`);
    await expect(
      playerPage.getByRole("heading", { name: "Tiopartstestet" }),
    ).toBeVisible();
    await expect(playerPage.locator(".player-quote")).toHaveCount(10);
    await expect(playerPage.locator(".player-quote button")).toHaveCount(18);
    await expect(
      playerPage.locator(".player-quote button:enabled").first(),
    ).toBeVisible();
    const playerMetrics = await playerPage.evaluate(() => ({
      width: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      quotes: [...document.querySelectorAll(".player-quote")].map((item) => {
        const box = item.getBoundingClientRect();
        return { left: box.left, right: box.right, height: box.height };
      }),
    }));
    expect(playerMetrics.scrollWidth).toBeLessThanOrEqual(playerMetrics.width);
    expect(playerMetrics.quotes).toHaveLength(10);
    expect(
      playerMetrics.quotes.every(
        (quote) =>
          quote.height > 0 &&
          quote.left >= 0 &&
          quote.right <= playerMetrics.width + 0.5,
      ),
    ).toBe(true);
    await expect(playerPage.locator(".player-quote").first()).toContainText(
      tenPlayers[0]!.companyName,
    );

    await openPage(hostPage, `/host?party=${partyId}`);
    await expect(
      hostPage.getByRole("heading", { name: "Deltagare" }),
    ).toBeVisible();
    const participantsPanel = hostPage
      .locator("section.lobby-panel")
      .filter({ has: hostPage.getByRole("heading", { name: "Deltagare" }) });
    await expect(participantsPanel.locator("li")).toHaveCount(10);
    await expect(participantsPanel).toContainText(tenPlayers[9]!.name);

    const game = await api<{ id: string }>(`/api/parties/${partyId}/games`, {
      token: created.token,
      body: { name: "Tioplaceringstestet", idempotencyKey: "tv-ten-host-game" },
    });
    await api(`/api/parties/${partyId}/games/${game.id}/start`, {
      token: created.token,
      body: { idempotencyKey: "tv-ten-host-start" },
    });
    const activity = hostPage.locator("details.host-activity").filter({
      hasText: "Tioplaceringstestet",
    });
    await expect(activity).toBeVisible();
    await activity.locator("summary").click();
    await expect(activity.getByLabel("Svårighetsgrad")).toBeVisible();
    for (const player of tenPlayers) {
      const select = activity.getByLabel(player.companyName);
      await expect(select).toBeVisible();
      await expect(
        select.locator("option", { hasText: "Tiondeplats" }),
      ).toHaveCount(1);
    }
    const hostMetrics = await hostPage.evaluate(() => ({
      width: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(hostMetrics.scrollWidth).toBeLessThanOrEqual(hostMetrics.width);
    await playerPage.setViewportSize({ width: 390, height: 844 });
    await expect(playerPage.locator(".player-alerts")).toContainText(
      "Handel pausad – aktivitet pågår",
    );
    const pausedMetrics = await playerPage.evaluate(() => ({
      width: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(pausedMetrics.scrollWidth).toBeLessThanOrEqual(pausedMetrics.width);
  } finally {
    await playerContext.close();
    await hostContext.close();
  }
});
