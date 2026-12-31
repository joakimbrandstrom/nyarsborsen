import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { PublicSnapshot } from "@nyarsborsen/shared/live";
import {
  api,
  expectNoHorizontalOverflow,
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

const tenPlayers = [
  { name: "Snöflingan", companyName: "Flinga AB" },
  { name: "Norrskenet", companyName: "Polaris AB" },
  { name: "Gnistret", companyName: "Gnista AB" },
  {
    name: "Midvintersolens Väktare och Sagoberättare",
    companyName: "Isprismornas Förvaltningsbolag AB",
  },
  {
    name: "Kometen över Taken",
    companyName: "Stjärnfall och Sällskap Aktiebolag",
  },
  {
    name: "Vintergatans Herre",
    companyName: "Vintergatans Småbryggerier AB",
  },
  {
    name: "Frostvindens Drottning",
    companyName: "Frostvindens Teknik och Design AB",
  },
  {
    name: "Lyktan i Fönstret",
    companyName: "Lyktstolpens Försäkringar AB",
  },
  {
    name: "Skymningens Sångare och Berättare",
    companyName: "Skymningsljusets Förlagsverksamhet AB",
  },
  {
    name: "Glödande Gnistan",
    companyName: "Glödande Girlander och Granar AB",
  },
] as const;

const rankLabels = [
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
] as const;

function playerAt(index: number) {
  const player = tenPlayers[index];
  if (!player) throw new Error(`Missing fictional player ${index + 1}.`);
  return player;
}

async function waitForFiniteAnimations(page: Page) {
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

async function expectTenBoardLayout(
  page: Page,
  height: number,
  options: { movementCount?: number } = {},
) {
  await expect(page.locator(".tv-quote-table tbody tr")).toHaveCount(10);
  await expect(page.locator(".tv-standings .tv-ranking li")).toHaveCount(10);
  await expect(page.locator(".tv-standings .tv-ranking-return")).toHaveCount(
    10,
  );
  if (options.movementCount !== undefined) {
    await expect(page.locator(".tv-rank-movement")).toHaveCount(
      options.movementCount,
    );
  }
  await waitForFiniteAnimations(page);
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
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          text: element.textContent?.trim() ?? "",
        };
      });
    const header = document.querySelector<HTMLElement>(".tv-header");
    const index = document.querySelector<HTMLElement>(".tv-index");
    const indexBox = index?.getBoundingClientRect();
    const ticker = document.querySelector<HTMLElement>(".tv-news.tv-ticker");
    const standings = document.querySelector<HTMLElement>(".tv-standings");
    const quoteTable = document.querySelector<HTMLElement>(".tv-quote-table");
    const headerBox = header?.getBoundingClientRect();
    return {
      viewport,
      docScrollWidth: doc.scrollWidth,
      docScrollHeight: doc.scrollHeight,
      rows: rect(".tv-quote-table tbody tr"),
      rankings: rect(".tv-standings .tv-ranking li"),
      returns: rect(".tv-standings .tv-ranking-return"),
      movements: rect(".tv-rank-movement"),
      companyNames: rect(".tv-quote-table .tv-company-name"),
      ceos: rect(".tv-quote-table .tv-company-ceo"),
      charts: rect(".tv-history-chart"),
      chartLabels: [
        ...document.querySelectorAll<HTMLCanvasElement>(".tv-history-chart"),
      ].map((canvas) => canvas.getAttribute("aria-label") ?? ""),
      headerScrollWidth: header?.scrollWidth ?? Infinity,
      headerClientWidth: header?.clientWidth ?? 0,
      headerBottom: headerBox?.bottom ?? Infinity,
      headerText: header?.textContent ?? "",
      indexInsideHeader: Boolean(index && header?.contains(index)),
      indexBox: indexBox
        ? {
            top: indexBox.top,
            bottom: indexBox.bottom,
            left: indexBox.left,
            right: indexBox.right,
            width: indexBox.width,
            height: indexBox.height,
            text: index?.textContent?.trim() ?? "",
            label: index?.getAttribute("aria-label") ?? "",
            trendLabel:
              index
                ?.querySelector(".tv-index-trend")
                ?.getAttribute("aria-label") ?? "",
          }
        : null,
      quoteTableRight: quoteTable?.getBoundingClientRect().right ?? Infinity,
      standingsBottom: standings?.getBoundingClientRect().bottom ?? Infinity,
      tickerTop: ticker?.getBoundingClientRect().top ?? 0,
      smallButtons: [
        ...document.querySelectorAll<HTMLElement>(".tv-board button"),
      ].filter(
        (button) =>
          button.getBoundingClientRect().width < 44 ||
          button.getBoundingClientRect().height < 44,
      ).length,
    };
  });

  expect(metrics.viewport.height).toBe(height);
  expect(metrics.docScrollWidth).toBeLessThanOrEqual(metrics.viewport.width);
  expect(metrics.docScrollHeight).toBeLessThanOrEqual(metrics.viewport.height);
  expect(metrics.rows).toHaveLength(10);
  expect(metrics.rankings).toHaveLength(10);
  expect(metrics.returns).toHaveLength(10);
  expect(metrics.companyNames).toHaveLength(10);
  expect(metrics.ceos).toHaveLength(10);
  expect(metrics.charts).toHaveLength(10);
  expect(
    metrics.chartLabels.every((label) => label.includes("Kurshistorik för")),
  ).toBe(true);
  expect(metrics.headerText).toContain("Direktansluten");
  expect(metrics.headerText).toContain("NYÅRS10");
  expect(metrics.headerScrollWidth).toBeLessThanOrEqual(
    metrics.headerClientWidth + 1,
  );
  expect(metrics.indexInsideHeader).toBe(true);
  expect(metrics.indexBox).not.toBeNull();
  expect(metrics.indexBox!.text).toContain("NYÅRS10");
  expect(metrics.indexBox!.label).toBe("Marknadsindex NYÅRS10");
  expect(metrics.indexBox!.trendLabel).toMatch(
    /^Trend för NYÅRS10: \d+ registrerad(e)? punkt(er)?$/,
  );
  expect(metrics.indexBox!.width).toBeGreaterThan(0);
  expect(metrics.indexBox!.height).toBeGreaterThan(0);
  expect(metrics.indexBox!.left).toBeGreaterThanOrEqual(0);
  expect(metrics.indexBox!.right).toBeLessThanOrEqual(
    metrics.viewport.width + 0.5,
  );
  expect(metrics.indexBox!.bottom).toBeLessThanOrEqual(
    metrics.headerBottom + 0.5,
  );
  expect(metrics.quoteTableRight).toBeLessThanOrEqual(metrics.viewport.width);
  expect(metrics.standingsBottom).toBeLessThanOrEqual(metrics.tickerTop + 0.5);
  expect(metrics.headerBottom).toBeLessThanOrEqual(metrics.tickerTop);
  expect(metrics.smallButtons).toBe(0);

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
  for (const [index, ranking] of metrics.rankings.entries()) {
    expect(ranking.height).toBeGreaterThan(0);
    expect(ranking.top).toBeGreaterThanOrEqual(0);
    expect(ranking.bottom).toBeLessThanOrEqual(metrics.viewport.height + 0.5);
    expect(ranking.right).toBeLessThanOrEqual(metrics.viewport.width + 0.5);
    expect(ranking.scrollWidth).toBeLessThanOrEqual(ranking.clientWidth + 1);
    if (index > 0) {
      expect(ranking.top).toBeGreaterThanOrEqual(
        metrics.rankings[index - 1]!.bottom - 0.5,
      );
    }
    const returned = metrics.returns[index]!;
    expect(returned.width).toBeGreaterThan(0);
    expect(returned.height).toBeGreaterThan(0);
    expect(returned.left).toBeGreaterThanOrEqual(ranking.left - 0.5);
    expect(returned.right).toBeLessThanOrEqual(metrics.viewport.width + 0.5);
    expect(returned.top).toBeGreaterThanOrEqual(ranking.top - 0.5);
    expect(returned.bottom).toBeLessThanOrEqual(ranking.bottom + 0.5);
    expect(returned.scrollWidth).toBeLessThanOrEqual(returned.clientWidth + 1);
    const movement = metrics.movements[index];
    if (movement) {
      expect(movement.width).toBeGreaterThan(0);
      expect(movement.height).toBeGreaterThan(0);
      expect(movement.left).toBeGreaterThanOrEqual(ranking.left - 0.5);
      expect(movement.right).toBeLessThanOrEqual(metrics.viewport.width + 0.5);
      expect(movement.top).toBeGreaterThanOrEqual(ranking.top - 0.5);
      expect(movement.bottom).toBeLessThanOrEqual(ranking.bottom + 0.5);
      expect(movement.scrollWidth).toBeLessThanOrEqual(
        movement.clientWidth + 1,
      );
    }
  }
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

async function freezeFinalStandingsPageOne(page: Page) {
  const standings = page.locator(".tv-final-standings");
  const pager = standings.locator(".tv-pager");
  await pager.getByRole("button", { name: "Nästa sida" }).click();
  for (let step = 0; step < 3; step += 1) {
    if ((await pager.innerText()).includes("Sida 1 av 3")) break;
    await pager.getByRole("button", { name: "Nästa sida" }).click();
  }
  await expect(pager).toContainText("Sida 1 av 3");
  return standings.locator(".tv-ranking").innerText();
}

async function expectFinalCeremonyLayout(page: Page, height: number) {
  await expect(
    page.getByRole("heading", { name: "Prisceremoni" }),
  ).toBeVisible();
  await expect(page.locator(".tv-award")).toHaveCount(3);
  await waitForFiniteAnimations(page);
  const metrics = await page.evaluate(() => {
    const doc = document.documentElement;
    const boxes = (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)].map((element) => {
        const box = element.getBoundingClientRect();
        return {
          top: box.top,
          bottom: box.bottom,
          left: box.left,
          right: box.right,
          width: box.width,
          height: box.height,
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
        };
      });
    const header = document.querySelector<HTMLElement>(".tv-header");
    const index = document.querySelector<HTMLElement>(".tv-index");
    const indexBox = index?.getBoundingClientRect();
    const headerBox = header?.getBoundingClientRect();
    return {
      width: innerWidth,
      height: innerHeight,
      docScrollWidth: doc.scrollWidth,
      docScrollHeight: doc.scrollHeight,
      awards: boxes(".tv-award"),
      standings: boxes(".tv-final-standings"),
      ceremony: boxes(".tv-ceremony"),
      rankingRows: boxes(".tv-final-standings .tv-ranking li"),
      returns: boxes(".tv-final-standings .tv-ranking-return"),
      movements: boxes(".tv-final-standings .tv-rank-movement"),
      indexInsideHeader: Boolean(index && header?.contains(index)),
      headerBottom: headerBox?.bottom ?? Infinity,
      indexBox: indexBox
        ? {
            top: indexBox.top,
            bottom: indexBox.bottom,
            left: indexBox.left,
            right: indexBox.right,
            width: indexBox.width,
            height: indexBox.height,
            text: index?.textContent?.trim() ?? "",
            trendLabel:
              index
                ?.querySelector(".tv-index-trend")
                ?.getAttribute("aria-label") ?? "",
          }
        : null,
    };
  });

  expect(metrics.height).toBe(height);
  expect(metrics.docScrollWidth).toBeLessThanOrEqual(metrics.width);
  expect(metrics.docScrollHeight).toBeLessThanOrEqual(metrics.height);
  expect(metrics.awards).toHaveLength(3);
  expect(metrics.ceremony).toHaveLength(1);
  expect(metrics.rankingRows.length).toBeGreaterThan(0);
  expect(metrics.returns).toHaveLength(metrics.rankingRows.length);
  expect(metrics.movements).toHaveLength(metrics.rankingRows.length);
  expect(metrics.indexInsideHeader).toBe(true);
  expect(metrics.indexBox).not.toBeNull();
  expect(metrics.indexBox!.text).toContain("NYÅRS10");
  expect(metrics.indexBox!.trendLabel).toMatch(
    /^Trend för NYÅRS10: \d+ registrerad(e)? punkt(er)?$/,
  );
  expect(metrics.indexBox!.width).toBeGreaterThan(0);
  expect(metrics.indexBox!.height).toBeGreaterThan(0);
  expect(metrics.indexBox!.left).toBeGreaterThanOrEqual(0);
  expect(metrics.indexBox!.right).toBeLessThanOrEqual(metrics.width + 0.5);
  expect(metrics.indexBox!.bottom).toBeLessThanOrEqual(
    metrics.headerBottom + 0.5,
  );
  for (const box of [
    ...metrics.awards,
    ...metrics.standings,
    ...metrics.ceremony,
    ...metrics.rankingRows,
    ...metrics.returns,
    ...metrics.movements,
  ]) {
    expect(box.width).toBeGreaterThan(0);
    expect(box.height).toBeGreaterThan(0);
    expect(box.left).toBeGreaterThanOrEqual(-0.5);
    expect(box.right).toBeLessThanOrEqual(metrics.width + 0.5);
    expect(box.bottom).toBeLessThanOrEqual(metrics.height + 0.5);
    expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth + 1);
  }
  for (const box of metrics.standings) {
    expect(box.scrollHeight).toBeLessThanOrEqual(box.clientHeight + 1);
  }
}

async function expectContrast(
  page: Page,
  checks: readonly { name: string; selector: string }[],
) {
  const results = await page.evaluate((checks) => {
    type Rgba = [number, number, number, number];
    function parse(value: string): Rgba | null {
      const match =
        /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)$/i.exec(
          value.trim(),
        );
      if (!match) return null;
      return [
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
        match[4] === undefined ? 1 : Number(match[4]),
      ];
    }
    function composite(top: Rgba, bottom: Rgba): Rgba {
      const alpha = top[3];
      return [
        top[0] * alpha + bottom[0] * (1 - alpha),
        top[1] * alpha + bottom[1] * (1 - alpha),
        top[2] * alpha + bottom[2] * (1 - alpha),
        1,
      ];
    }
    function channel(value: number) {
      const normalized = value / 255;
      return normalized <= 0.04045
        ? normalized / 12.92
        : ((normalized + 0.055) / 1.055) ** 2.4;
    }
    function luminance([red, green, blue]: Rgba) {
      return (
        0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
      );
    }
    function backgroundOf(element: Element): Rgba {
      const layers: Rgba[] = [];
      for (
        let current: Element | null = element;
        current;
        current = current.parentElement
      ) {
        const parsed = parse(getComputedStyle(current).backgroundColor);
        if (parsed && parsed[3] > 0) layers.push(parsed);
      }
      let result: Rgba = [255, 255, 255, 1];
      for (const layer of layers.reverse()) result = composite(layer, result);
      return result;
    }
    return checks.map(({ name, selector }) => {
      const element = document.querySelector(selector);
      if (!element) return { name, selector, ratio: null };
      const foreground = parse(getComputedStyle(element).color);
      if (!foreground) return { name, selector, ratio: null };
      const background = backgroundOf(element);
      const composedForeground = composite(foreground, background);
      const fg = luminance(composedForeground);
      const bg = luminance(background);
      const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
      return { name, selector, ratio: Number(ratio.toFixed(2)) };
    });
  }, checks);
  for (const result of results) {
    expect(result.ratio, `${result.name} (${result.selector})`).not.toBeNull();
    expect(
      result.ratio!,
      `${result.name} (${result.selector}) contrast`,
    ).toBeGreaterThanOrEqual(4.5);
  }
}

async function expectPlayerPhoneLayout(page: Page, expectedPartyName: string) {
  await expect(
    page.getByRole("heading", { name: expectedPartyName }),
  ).toBeVisible();
  await expect(page.locator(".player-quote")).toHaveCount(10);
  await expect(page.locator(".player-quote button")).toHaveCount(18);
  await expectNoHorizontalOverflow(page);
  const metrics = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    quotes: [...document.querySelectorAll(".player-quote")].map((item) => {
      const box = item.getBoundingClientRect();
      return { left: box.left, right: box.right, height: box.height };
    }),
    smallButtons: [
      ...document.querySelectorAll<HTMLElement>(".player-quote button"),
    ].filter(
      (button) =>
        button.getBoundingClientRect().width < 44 ||
        button.getBoundingClientRect().height < 44,
    ).length,
    navTargets: [
      ...document.querySelectorAll<HTMLElement>(
        '.player-view nav[aria-label="Vyer"] a',
      ),
    ].map((link) => link.getBoundingClientRect().height),
  }));
  expect(metrics.quotes).toHaveLength(10);
  expect(
    metrics.quotes.every(
      (quote) =>
        quote.height > 0 &&
        quote.left >= 0 &&
        quote.right <= metrics.width + 0.5,
    ),
  ).toBe(true);
  expect(metrics.smallButtons).toBe(0);
  expect(metrics.navTargets.every((height) => height >= 44)).toBe(true);
}

async function expectTradeRejected(
  page: Page,
  partyId: string,
  token: string,
  companyId: string,
  idempotencyKey: string,
  expectedMessage: RegExp,
) {
  const snapshot = await api<PublicSnapshot>(
    `/api/parties/${partyId}/snapshot/public`,
  );
  const company = snapshot.party.companies.find(({ id }) => id === companyId);
  if (!company) throw new Error("Trade target company was not found.");
  const response = await fetch(
    new URL(`/api/parties/${partyId}/trades`, getServerUrl()),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        companyId,
        side: "buy",
        quantity: 1,
        expectedQuote: company.quote,
        expectedQuoteRevision: company.quoteRevision,
        idempotencyKey,
      }),
    },
  );
  expect(response.status).toBe(409);
  const body = (await response.json()) as { message?: string };
  expect(body.message).toMatch(expectedMessage);
  await expect(page.getByRole("region", { name: "Marknaden" })).toBeVisible();
}

async function readStoredToken(page: Page, key: string): Promise<string> {
  const value = await page.evaluate(
    (storageKey) => localStorage.getItem(storageKey),
    key,
  );
  if (!value) throw new Error(`Missing stored session ${key}.`);
  const session = JSON.parse(value) as { token?: string };
  if (!session.token) throw new Error(`Stored session ${key} has no token.`);
  return session.token;
}

const wholeNumberFormat = new Intl.NumberFormat("sv-SE");

function expectedReturnBps(netValue: string, startingCash: number): string {
  const net = BigInt(netValue);
  const starting = BigInt(startingCash);
  const difference = net - starting;
  const negative = difference < 0n;
  const absolute = negative ? -difference : difference;
  const rounded = (absolute * 20_000n + starting) / (starting * 2n);
  return (negative ? -rounded : rounded).toString();
}

function formatReturnBpsForDisplay(returnBps: string | null): string {
  if (returnBps === null) return "–";
  const bps = BigInt(returnBps);
  const negative = bps < 0n;
  const absolute = negative ? -bps : bps;
  const fraction = (absolute % 100n).toString().padStart(2, "0");
  const sign = negative ? "−" : bps > 0n ? "+" : "";
  return `${sign}${wholeNumberFormat.format(absolute / 100n)},${fraction}\u00a0%`;
}

function expectedMovementDisplay(
  movement: {
    direction: "up" | "down" | "flat";
    positions: number;
  } | null,
) {
  if (!movement) return null;
  if (movement.direction === "up") {
    return {
      label: `▲ +${movement.positions}`,
      ariaLabel: `Plats upp ${movement.positions} jämfört med senaste avslutade aktiviteten`,
    };
  }
  if (movement.direction === "down") {
    return {
      label: `▼ −${movement.positions}`,
      ariaLabel: `Plats ner ${movement.positions} jämfört med senaste avslutade aktiviteten`,
    };
  }
  return {
    label: "= 0",
    ariaLabel: "Plats oförändrad jämfört med senaste avslutade aktiviteten",
  };
}

async function expectLeaderboardState(
  page: Page,
  partyId: string,
  expectations: {
    movement?: "absent" | "flat" | "mixed";
  } = {},
) {
  const snapshot = await api<PublicSnapshot>(
    `/api/parties/${partyId}/snapshot/public`,
  );
  const startingCash = snapshot.party.marketRules.initialCash;
  expect(snapshot.standings).toHaveLength(10);
  expect(snapshot).not.toHaveProperty("portfolio");
  expect(snapshot).not.toHaveProperty("player");
  const serialized = JSON.stringify(snapshot.standings);
  expect(serialized).not.toContain('"holdings"');
  expect(serialized).not.toContain('"cash"');
  expect(serialized).not.toContain('"trades"');
  expect(serialized).not.toContain('"quantity"');
  const serializedPublic = JSON.stringify(snapshot);
  expect(serializedPublic).not.toContain('"holdings"');
  expect(serializedPublic).not.toContain('"portfolio"');
  expect(serializedPublic).not.toContain('"trades"');
  expect(serializedPublic).not.toContain('"cash"');
  await expect(page.locator(".tv-standings .tv-panel-heading")).toContainText(
    "Värde · avkastning mot startkapital",
  );
  await expect(page.locator(".tv-standings .tv-ranking-return")).toHaveCount(
    10,
  );
  const rows = page.locator(".tv-standings .tv-ranking li");
  await expect(rows).toHaveCount(10);
  let movementCount = 0;
  for (const standing of snapshot.standings) {
    expect(standing).not.toHaveProperty("holdings");
    expect(standing).not.toHaveProperty("cash");
    expect(standing).not.toHaveProperty("trades");
    expect(standing).not.toHaveProperty("quantity");
    expect(standing.returnBps).toBe(
      expectedReturnBps(standing.netValue, startingCash),
    );
    const row = rows.filter({
      has: page.locator(".tv-ranking-name strong", {
        hasText: standing.investorName,
      }),
    });
    await expect(row).toHaveCount(1);
    const expectedReturn = formatReturnBpsForDisplay(standing.returnBps);
    const returnNode = row.locator(".tv-ranking-return");
    await expect(returnNode.locator('[aria-hidden="true"]')).toHaveText(
      expectedReturn,
    );
    await expect(returnNode).toHaveAttribute(
      "title",
      new RegExp(`Avkastning .* mot startkapitalet 10\\s000,00 virtuella SEK`),
    );
    await expect(returnNode.locator(".tv-sr-only")).toHaveText(
      new RegExp(
        `^Avkastning .* mot startkapitalet 10\\s000,00 virtuella SEK$`,
      ),
    );
    const movementDisplay = expectedMovementDisplay(standing.rankMovement);
    const movementNode = row.locator(".tv-rank-movement");
    if (!movementDisplay) {
      await expect(movementNode).toHaveCount(0);
    } else {
      movementCount += 1;
      await expect(movementNode).toHaveCount(1);
      await expect(movementNode).toHaveAttribute(
        "aria-label",
        movementDisplay.ariaLabel,
      );
      await expect(movementNode.locator('[aria-hidden="true"]')).toHaveText(
        movementDisplay.label,
      );
    }
  }
  if (expectations.movement === "absent") {
    expect(
      snapshot.standings.every(({ rankMovement }) => rankMovement === null),
    ).toBe(true);
    expect(movementCount).toBe(0);
    await expect(page.locator(".tv-rank-movement")).toHaveCount(0);
  } else if (expectations.movement === "flat") {
    expect(movementCount).toBe(10);
    await expect(page.locator(".tv-rank-movement")).toHaveText(
      Array.from({ length: 10 }, () => "= 0"),
    );
    await expect(page.locator(".tv-rank-movement").first()).toHaveAttribute(
      "aria-label",
      "Plats oförändrad jämfört med senaste avslutade aktiviteten",
    );
  } else if (expectations.movement === "mixed") {
    expect(movementCount).toBe(10);
    const player0 = snapshot.standings.find(
      ({ investorName }) => investorName === playerAt(0).name,
    );
    const player2 = snapshot.standings.find(
      ({ investorName }) => investorName === playerAt(2).name,
    );
    expect(player0?.rankMovement).toEqual({
      direction: "up",
      positions: 1,
      previousRank: 2,
    });
    expect(player2?.rankMovement).toEqual({
      direction: "down",
      positions: 1,
      previousRank: 1,
    });
    const player0Row = rows.filter({
      has: page.locator(".tv-ranking-name strong", {
        hasText: playerAt(0).name,
      }),
    });
    const player2Row = rows.filter({
      has: page.locator(".tv-ranking-name strong", {
        hasText: playerAt(2).name,
      }),
    });
    await expect(
      player0Row.locator(".tv-rank-movement [aria-hidden='true']"),
    ).toHaveText("▲ +1");
    await expect(player0Row.locator(".tv-rank-movement")).toHaveAttribute(
      "aria-label",
      "Plats upp 1 jämfört med senaste avslutade aktiviteten",
    );
    await expect(
      player2Row.locator(".tv-rank-movement [aria-hidden='true']"),
    ).toHaveText("▼ −1");
    await expect(player2Row.locator(".tv-rank-movement")).toHaveAttribute(
      "aria-label",
      "Plats ner 1 jämfört med senaste avslutade aktiviteten",
    );
  }
  return snapshot;
}

async function expectIndexState(
  page: Page,
  partyId: string,
  expected: {
    value: string;
    change: string;
    points: number;
    members: number;
  },
) {
  const snapshot = await api<PublicSnapshot>(
    `/api/parties/${partyId}/snapshot/public`,
  );
  const index = snapshot.marketIndex;
  expect(index, "public snapshot marketIndex").not.toBeNull();
  expect(index!.name).toBe("NYÅRS10");
  expect(index!.baseValue).toBe(100);
  expect(index!.value).toBeCloseTo(Number(expected.value.replace(",", ".")));
  expect(index!.changePercent).toBeCloseTo(
    Number(expected.change.replace(",", ".")),
  );
  expect(index!.memberCompanyIds).toHaveLength(expected.members);
  expect(new Set(index!.memberCompanyIds).size).toBe(expected.members);
  expect(index!.points).toHaveLength(expected.points);
  expect(index!.points[0]).toMatchObject({ value: 100, changePercent: 0 });
  expect(index!.points.at(-1)!.value).toBeCloseTo(index!.value);
  const badge = page.locator(".tv-index");
  await expect(badge).toHaveCount(1);
  await expect(badge).toBeVisible();
  await expect(badge).toHaveAttribute("aria-label", "Marknadsindex NYÅRS10");
  await expect(badge).toHaveAttribute(
    "data-direction",
    expected.change.startsWith("+")
      ? "up"
      : expected.change.startsWith("−")
        ? "down"
        : "flat",
  );
  await expect(page.locator(".tv-index-name")).toHaveText("NYÅRS10");
  await expect(page.locator(".tv-index-value")).toHaveText(expected.value);
  await expect(page.locator(".tv-index .tv-move")).toContainText(
    expected.change,
  );
  const pointLabel =
    expected.points === 1
      ? "1 registrerad punkt"
      : `${expected.points} registrerade punkter`;
  await expect(page.locator(".tv-index-trend")).toHaveAttribute(
    "aria-label",
    `Trend för NYÅRS10: ${pointLabel}`,
  );
  return index!;
}

async function expectNoIndex(page: Page, partyId: string) {
  const snapshot = await api<PublicSnapshot>(
    `/api/parties/${partyId}/snapshot/public`,
  );
  expect(snapshot.marketIndex).toBeNull();
  await expect(page.locator(".tv-index")).toHaveCount(0);
}

test.beforeAll(async () => {
  await startTestServer("ten-participant-rehearsal.sqlite");
  mkdirSync(join(repositoryRoot, "test-results"), { recursive: true });
});

test.afterAll(async () => {
  await stopTestServer();
});

test("host, TV and ten fictional participants complete the full rehearsal with restart and new-game isolation", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const partyName = "Nyårsrepetitionen med tio deltagare";
  const newGameName = "Nästa nyårsrepetition";
  const activityName = "Stjärnstafetten";
  const hostSecret = getHostSecret();
  const hostContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const tvContext = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
  });
  const playerContexts = await Promise.all(
    tenPlayers.map(() =>
      browser.newContext({ viewport: { width: 390, height: 844 } }),
    ),
  );
  let hostPage = await hostContext.newPage();
  let tvPage = await tvContext.newPage();
  let playerPages = await Promise.all(
    playerContexts.map((context) => context.newPage()),
  );
  let recoveryHostContext: BrowserContext | undefined;
  let partyId = "";
  let joinCode = "";
  let tvHref = "";
  let newPartyId = "";
  let newCode = "";
  let missionText = "";
  let frozenFinalPageOneText = "";
  let frozenClosedStandingsJson = "";
  let slowestNavigationMs = 0;
  const getPlayerPage = (index: number) => {
    const page = playerPages[index];
    if (!page) throw new Error(`Missing browser page for player ${index + 1}.`);
    return page;
  };
  const timedOpen = async (page: Page, path: string) => {
    const startedAt = Date.now();
    await openPage(page, path);
    slowestNavigationMs = Math.max(slowestNavigationMs, Date.now() - startedAt);
  };

  try {
    await test.step("create the party, verify QR onboarding, and join ten fictional players", async () => {
      await timedOpen(hostPage, "/host");
      await expect(
        hostPage.getByRole("heading", { name: "Skapa sällskap" }),
      ).toBeVisible();
      await hostPage.getByLabel("Sällskapets namn").focus();
      await hostPage.keyboard.press("Tab");
      await expect(hostPage.getByLabel("Adress på nätverket")).toBeFocused();
      await hostPage.getByLabel("Sällskapets namn").fill(partyName);
      await hostPage.getByLabel("Värdlösenord").fill(hostSecret);
      await hostPage.getByRole("button", { name: "Skapa sällskap" }).click();
      await expect(
        hostPage.getByRole("heading", { name: "Deltagare", exact: true }),
      ).toBeVisible();
      await expect(hostPage.getByText("Direktansluten")).toBeVisible();
      await expect(hostPage).toHaveURL(/\/host\?party=/);
      partyId = new URL(hostPage.url()).searchParams.get("party") ?? "";
      expect(partyId).not.toBe("");
      joinCode = (await hostPage.locator(".join-code").innerText()).trim();
      expect(joinCode).toMatch(/^[A-Z0-9]{6}$/);
      tvHref =
        (await hostPage
          .getByRole("link", { name: "Öppna sällskapets börstavla" })
          .getAttribute("href")) ?? "";
      expect(tvHref).toContain(`party=${partyId}`);
      const hostQr = hostPage.getByRole("img", {
        name: "Skanna QR-koden för att gå med i sällskapet",
      });
      await expect(hostQr).toBeVisible();
      const qrResponse = await fetch(
        new URL(`/api/parties/${partyId}/join-qr`, getServerUrl()),
      );
      expect(qrResponse.ok).toBe(true);
      expect(qrResponse.headers.get("content-type")).toContain("image/png");
      const qrBytes = new Uint8Array(await qrResponse.arrayBuffer());
      expect(qrBytes.length).toBeGreaterThan(100);

      await timedOpen(tvPage, tvHref);
      await expect(
        tvPage.getByRole("heading", { name: partyName }),
      ).toBeVisible();
      await expect(
        tvPage.getByRole("img", {
          name: "Skanna QR-koden för att gå med i sällskapet",
        }),
      ).toBeVisible();
      await expect(tvPage.getByText(`Spelkod ${joinCode}`)).toBeVisible();
      await expect(tvPage.locator(".tv-status")).toContainText(
        "Direktansluten",
      );
      const tvNav = tvPage.getByRole("navigation", { name: "Vyer" });
      await expect(
        tvNav.getByRole("link", { name: "Spelare" }),
      ).toHaveAttribute("href", `/play?party=${partyId}`);
      await expect(tvNav.getByRole("link", { name: "Värd" })).toHaveAttribute(
        "href",
        `/host?party=${partyId}`,
      );
      await tvNav.getByRole("link", { name: "Spelare" }).focus();
      await expect(tvNav.getByRole("link", { name: "Spelare" })).toBeFocused();

      for (const [index, player] of tenPlayers.entries()) {
        const page = getPlayerPage(index);
        await timedOpen(page, `/play?code=${encodeURIComponent(joinCode)}`);
        await expect(
          page.getByRole("heading", { name: "Gå med i sällskapet" }),
        ).toBeVisible();
        await expect(page.getByLabel("Spelarnamn")).toHaveAttribute(
          "aria-describedby",
          "player-name-public-notice",
        );
        await expect(
          page.getByText(
            "Ditt namn visas offentligt på TV:n och är synligt för andra deltagare.",
            { exact: true },
          ),
        ).toBeVisible();
        await page.getByLabel("Spelarnamn").focus();
        await page.keyboard.press("Tab");
        await expect(page.getByLabel("Bolagsnamn")).toBeFocused();
        await page.getByLabel("Spelkod").fill(joinCode);
        await page.getByLabel("Spelarnamn").fill(player.name);
        await page.getByLabel("Bolagsnamn").fill(player.companyName);
        await page.getByRole("button", { name: "Gå med" }).click();
        await expect(
          page.getByText(`${player.name} · ${player.companyName}`, {
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Marknaden" }),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", { name: partyName }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Byt sällskap" }),
        ).toHaveCount(0);
      }
      for (const index of tenPlayers.keys()) {
        const page = getPlayerPage(index);
        await expectPlayerPhoneLayout(page, partyName);
        await expect(
          page.getByRole("button", {
            name: `Köp aktier i ${playerAt(index === 0 ? 1 : 0).companyName}`,
          }),
        ).toBeVisible();
      }

      const participantsPanel = hostPage.locator("section.lobby-panel").filter({
        has: hostPage.getByRole("heading", {
          name: "Deltagare",
          exact: true,
        }),
      });
      await expect(participantsPanel.locator("li")).toHaveCount(10);
      for (const player of tenPlayers) {
        await expect(
          participantsPanel.getByText(
            `${player.name} · ${player.companyName}`,
            { exact: true },
          ),
        ).toBeVisible();
      }
      await expectNoHorizontalOverflow(hostPage);
      await getPlayerPage(9).setViewportSize({ width: 320, height: 780 });
      await expectNoHorizontalOverflow(getPlayerPage(9));
      await expectPlayerPhoneLayout(getPlayerPage(9), partyName);
      await getPlayerPage(9).setViewportSize({ width: 390, height: 844 });
    });

    await test.step("open trading, trade, manually halt, reject direct trades, and resume", async () => {
      await expectNoIndex(tvPage, partyId);
      await hostPage.getByRole("button", { name: "Öppna handeln" }).click();
      await hostPage.getByRole("button", { name: "Bekräfta öppning" }).click();
      await expect(
        hostPage.getByText("Handeln är öppen", { exact: true }),
      ).toBeVisible();
      await expect(tvPage.locator(".tv-status")).toContainText(
        "Handeln är öppen",
      );
      await expectIndexState(tvPage, partyId, {
        value: "100,00",
        change: "0,00",
        points: 1,
        members: 10,
      });
      await expectTenBoardLayout(tvPage, 1080, { movementCount: 0 });
      await expectLeaderboardState(tvPage, partyId, { movement: "absent" });

      const buyer = getPlayerPage(0);
      const holder = getPlayerPage(2);
      const targetCompany = playerAt(1).companyName;
      const portfolioBeforeTrade = await buyer
        .locator(".player-balances")
        .innerText();
      await buyer
        .getByRole("button", { name: `Köp aktier i ${targetCompany}` })
        .click();
      await buyer.getByLabel("Antal aktier").fill("2");
      await buyer.getByRole("button", { name: "Förhandsgranska" }).click();
      await buyer.getByRole("button", { name: "Bekräfta köp" }).click();
      await expect(
        buyer.getByRole("status").filter({ hasText: "Köpte 2 aktier" }),
      ).toBeVisible();
      await expect(
        buyer.getByText(`${targetCompany} · 2 aktier`),
      ).toBeVisible();
      const companyRow = tvPage.getByRole("row").filter({
        has: tvPage.getByRole("rowheader", { name: targetCompany }),
      });
      await expect(
        companyRow.getByRole("cell", { name: "2 / 0" }),
      ).toBeVisible();

      const portfolioBeforeTradeHolder = await holder
        .locator(".player-balances")
        .innerText();
      await holder
        .getByRole("button", {
          name: `Köp aktier i ${playerAt(0).companyName}`,
        })
        .click();
      await holder.getByLabel("Antal aktier").fill("2");
      await holder.getByRole("button", { name: "Förhandsgranska" }).click();
      await holder.getByRole("button", { name: "Bekräfta köp" }).click();
      await expect(
        holder.getByRole("status").filter({ hasText: "Köpte 2 aktier" }),
      ).toBeVisible();
      await expect(
        holder.getByText(`${playerAt(0).companyName} · 2 aktier`),
      ).toBeVisible();
      const holderCompanyRow = tvPage.getByRole("row").filter({
        has: tvPage.getByRole("rowheader", { name: playerAt(0).companyName }),
      });
      await expect(
        holderCompanyRow.getByRole("cell", { name: "2 / 0" }),
      ).toBeVisible();
      expect(await holder.locator(".player-balances").innerText()).not.toBe(
        portfolioBeforeTradeHolder,
      );
      await expectIndexState(tvPage, partyId, {
        value: "100,00",
        change: "0,00",
        points: 1,
        members: 10,
      });
      await expectLeaderboardState(tvPage, partyId, { movement: "absent" });

      await hostPage
        .getByLabel("Anledning till ändringen (valfri)")
        .fill("Manuell paus i repetitionen");
      await hostPage.getByRole("button", { name: "Pausa handeln" }).click();
      await hostPage.getByRole("button", { name: "Bekräfta paus" }).click();
      await expect(
        buyer.getByText("Handeln är pausad.", { exact: true }),
      ).toBeVisible();
      await expect(
        buyer.getByRole("region", { name: "Börshändelser" }),
      ).toContainText("Handeln är pausad");
      await expect(
        buyer.getByRole("button", { name: `Köp aktier i ${targetCompany}` }),
      ).toBeDisabled();
      await expect(tvPage.locator(".tv-status")).toContainText(
        "Handeln är pausad",
      );
      await expectIndexState(tvPage, partyId, {
        value: "100,00",
        change: "0,00",
        points: 1,
        members: 10,
      });
      const publicSnapshot = await api<PublicSnapshot>(
        `/api/parties/${partyId}/snapshot/public`,
      );
      const target = publicSnapshot.party.companies.find(
        ({ name }) => name === targetCompany,
      );
      if (!target) throw new Error("Trade target was not found.");
      const playerToken = await readStoredToken(
        getPlayerPage(2),
        `nyarsborsen.player.${partyId}`,
      );
      await expectTradeRejected(
        getPlayerPage(2),
        partyId,
        playerToken,
        target.id,
        "ten-rehearsal-halted-trade",
        /stängd eller pausad/,
      );

      await hostPage.getByRole("button", { name: "Återuppta handeln" }).click();
      await hostPage.getByRole("button", { name: "Bekräfta öppning" }).click();
      await expect(
        buyer.getByText("Handeln är öppen", { exact: true }),
      ).toBeVisible();
      await expect(
        buyer.getByRole("button", { name: `Köp aktier i ${targetCompany}` }),
      ).toBeEnabled();
      await expectIndexState(tvPage, partyId, {
        value: "100,00",
        change: "0,00",
        points: 1,
        members: 10,
      });
      expect(await buyer.locator(".player-balances").innerText()).not.toBe(
        portfolioBeforeTrade,
      );
    });

    await test.step("start a physical activity, settle ranked results through tenth place, reveal, and reopen automatically", async () => {
      const buyer = getPlayerPage(0);
      const provider = getPlayerPage(1);
      const holder = getPlayerPage(2);
      const quoteRow = (companyName: string) =>
        tvPage.getByRole("row").filter({
          has: tvPage.getByRole("rowheader", { name: companyName }),
        });
      const firstQuoteBefore = await quoteRow(playerAt(0).companyName)
        .locator(".tv-quote-value")
        .innerText();
      const secondQuoteBefore = await quoteRow(playerAt(1).companyName)
        .locator(".tv-quote-value")
        .innerText();
      const tenthQuoteBefore = await quoteRow(playerAt(9).companyName)
        .locator(".tv-quote-value")
        .innerText();
      const firstChartBefore = await quoteRow(playerAt(0).companyName)
        .locator(".tv-history-chart")
        .getAttribute("aria-label");
      const firstPointCount = Number(
        /(\d+) registrerad(?:e)? kurs(?:er)?/.exec(
          firstChartBefore ?? "",
        )?.[1] ?? NaN,
      );
      expect(Number.isFinite(firstPointCount)).toBe(true);
      const portfolioBeforeActivity = await buyer
        .locator(".player-balances")
        .innerText();
      const portfolioBeforeActivityHolder = await holder
        .locator(".player-balances")
        .innerText();

      await hostPage.getByLabel("Aktivitetens namn").fill(activityName);
      await hostPage
        .getByRole("button", { name: "Lägg till aktivitet" })
        .click();
      await expect(hostPage.getByText("Aktiviteten lades till.")).toBeVisible();
      const activityEntry = hostPage
        .locator(".host-activity-entry")
        .filter({ hasText: activityName });
      await activityEntry
        .getByRole("button", { name: "Starta aktivitet" })
        .click();
      await expect(
        hostPage.getByText("Aktiviteten startade och handeln pausades."),
      ).toBeVisible();
      await expect(tvPage.locator(".tv-status")).toContainText(
        "Handel pausad – aktivitet pågår",
      );
      await expect(tvPage.locator(".tv-status")).toContainText(activityName);
      await expectIndexState(tvPage, partyId, {
        value: "100,00",
        change: "0,00",
        points: 1,
        members: 10,
      });
      await expect(
        buyer.getByRole("region", { name: "Börshändelser" }),
      ).toContainText("Handel pausad – aktivitet pågår");
      await expect(
        buyer.getByRole("region", { name: "Börshändelser" }),
      ).toContainText(`Aktivitet pågår: ${activityName}`);
      await expect(
        buyer.getByRole("button", {
          name: `Köp aktier i ${playerAt(1).companyName}`,
        }),
      ).toBeDisabled();
      const publicSnapshot = await api<PublicSnapshot>(
        `/api/parties/${partyId}/snapshot/public`,
      );
      const target = publicSnapshot.party.companies.find(
        ({ name }) => name === playerAt(1).companyName,
      );
      if (!target) throw new Error("Activity trade target was not found.");
      const playerToken = await readStoredToken(
        getPlayerPage(2),
        `nyarsborsen.player.${partyId}`,
      );
      await expectTradeRejected(
        getPlayerPage(2),
        partyId,
        playerToken,
        target.id,
        "ten-rehearsal-activity-trade",
        /aktivitet pågår/,
      );

      const activity = hostPage.locator("details.host-activity").filter({
        hasText: activityName,
      });
      await activity.locator("summary").click();
      await expect(activity.getByLabel("Svårighetsgrad")).toHaveValue("normal");
      await activity.getByLabel("Svårighetsgrad").selectOption("hard");
      await expect(activity).toContainText("Förstaplats: +20,00 %");
      const unrankedPool = hostPage.getByRole("region", {
        name: "Ej placerade deltagare",
      });
      for (const player of tenPlayers) {
        const card = unrankedPool
          .locator(".rank-card")
          .filter({ hasText: player.companyName });
        await card
          .getByRole("button", { name: "Placera", exact: true })
          .click();
      }
      await expect(unrankedPool).toContainText("Alla deltagare är placerade.");
      await expect(hostPage.locator(".rank-card")).toHaveCount(10);
      for (const [index, player] of tenPlayers.entries()) {
        const slot = hostPage.getByRole("region", {
          name: `Placering ${index + 1}: ${rankLabels[index]}`,
        });
        await expect(slot).toContainText(player.companyName);
      }
      await expectNoHorizontalOverflow(hostPage);

      await activity
        .getByRole("button", { name: "Förhandsgranska resultat" })
        .click();
      await expect(
        hostPage.getByRole("heading", { name: "Förhandsgranskade kurser" }),
      ).toBeVisible();
      const confirm = hostPage.locator(".host-confirm");
      await expect(confirm).toContainText("Svårighetsgrad: Svår (1×)");
      await expect(confirm.locator(".host-records > li")).toHaveCount(10);
      await expect(confirm).toContainText("Tiondeplats");
      await expect(confirm).toContainText("120,00");
      await expectIndexState(tvPage, partyId, {
        value: "100,00",
        change: "0,00",
        points: 1,
        members: 10,
      });
      await hostPage
        .getByRole("button", { name: "Fastställ resultat" })
        .click();
      await expect(
        hostPage.locator(".host-activities").filter({ hasText: activityName }),
      ).toContainText("Fastställd · Aktivitet pågår");
      await expect(
        hostPage.getByRole("button", { name: "Återuppta handeln" }),
      ).toBeDisabled();
      await expect(tvPage.locator(".tv-status")).toContainText(
        "Handel pausad – aktivitet pågår",
      );
      await expectIndexState(tvPage, partyId, {
        value: "105,90",
        change: "+5,90",
        points: 2,
        members: 10,
      });
      const settledPublic = await api<PublicSnapshot>(
        `/api/parties/${partyId}/snapshot/public`,
      );
      expect(
        settledPublic.standings.every(
          ({ rankMovement }) => rankMovement === null,
        ),
      ).toBe(true);
      const reveal = tvPage.getByRole("region", {
        name: `Resultat för ${activityName}`,
      });
      await expect(reveal).toBeVisible();
      await expect(reveal).toContainText("Förstaplats");
      await expect(reveal).toContainText("Tiondeplats");
      await expect(reveal).toContainText(playerAt(0).companyName);
      await expect(reveal).toContainText(playerAt(9).companyName);
      await expect(tvPage.locator('.tv-sr-only[role="status"]')).toContainText(
        `Resultat för ${activityName}`,
      );
      await tvPage.getByRole("button", { name: "Dölj resultat" }).click();
      await expect(reveal).toHaveCount(0);
      await expect(
        tvPage.getByRole("heading", { name: activityName }).first(),
      ).toBeVisible();

      await hostPage.getByRole("button", { name: "Avsluta aktivitet" }).click();
      await expect(hostPage.getByText("Aktiviteten avslutades.")).toBeVisible();
      await expect(tvPage.locator(".tv-status")).toContainText(
        "Handeln är öppen",
      );
      await expect(
        buyer.getByText("Handeln är öppen", { exact: true }),
      ).toBeVisible();
      await expect(
        buyer.getByRole("button", {
          name: `Köp aktier i ${playerAt(1).companyName}`,
        }),
      ).toBeEnabled();
      await expectIndexState(tvPage, partyId, {
        value: "105,90",
        change: "+5,90",
        points: 2,
        members: 10,
      });
      const afterActivityLeaderboard = await expectLeaderboardState(
        tvPage,
        partyId,
        { movement: "flat" },
      );
      const afterActivityByInvestor = new Map(
        afterActivityLeaderboard.standings.map((standing) => [
          standing.investorName,
          standing,
        ]),
      );
      expect(afterActivityByInvestor.get(playerAt(0).name)).toMatchObject({
        netValue: "1002000",
        returnBps: "20",
        rankMovement: { direction: "flat", positions: 0, previousRank: 2 },
      });
      expect(afterActivityByInvestor.get(playerAt(2).name)).toMatchObject({
        netValue: "1004000",
        returnBps: "40",
        rankMovement: { direction: "flat", positions: 0, previousRank: 1 },
      });
      await expect(
        tvPage.getByRole("region", { name: "Börsnytt" }),
      ).toContainText(`Resultat för ${activityName}`);
      const buyerAlerts = buyer.getByRole("region", { name: "Börshändelser" });
      const expandAlerts = buyerAlerts.getByRole("button", {
        name: "Visa fler händelser",
      });
      await expect(expandAlerts).toBeVisible();
      await expandAlerts.click();
      await expect(buyerAlerts).toContainText(`Resultat för ${activityName}`);
      await expect(buyerAlerts).toContainText("Vinnare:");
      await expect(buyerAlerts).toContainText(playerAt(0).name);

      await expect(
        quoteRow(playerAt(0).companyName).locator(".tv-quote-value"),
      ).not.toHaveText(firstQuoteBefore);
      await expect(
        quoteRow(playerAt(1).companyName).locator(".tv-quote-value"),
      ).not.toHaveText(secondQuoteBefore);
      await expect(
        quoteRow(playerAt(9).companyName).locator(".tv-quote-value"),
      ).toHaveText(tenthQuoteBefore);
      await expect(
        quoteRow(playerAt(0).companyName).locator(".tv-history-chart"),
      ).toHaveAttribute(
        "aria-label",
        new RegExp(`${firstPointCount + 1} registrerade kurser`),
      );
      await expect(buyer.locator(".player-balances")).not.toHaveText(
        portfolioBeforeActivity,
      );
      await expect(holder.locator(".player-balances")).not.toHaveText(
        portfolioBeforeActivityHolder,
      );
      await expect(provider.locator(".player-quote").first()).toBeVisible();
      await expectTenBoardLayout(tvPage, 1080, { movementCount: 10 });
    });

    await test.step("approve a private mission, verify privacy/refresh/portfolio updates, and capture ten-row TV screenshots", async () => {
      const buyer = getPlayerPage(0);
      const provider = getPlayerPage(1);
      const portfolioBeforeMission = await buyer
        .locator(".player-balances")
        .innerText();
      const providerQuoteRow = tvPage.getByRole("row").filter({
        has: tvPage.getByRole("rowheader", {
          name: playerAt(1).companyName,
        }),
      });
      const providerQuoteBeforeMission = await providerQuoteRow
        .locator(".tv-quote-value")
        .innerText();
      await provider.getByRole("button", { name: "Hämta ett uppdrag" }).click();
      const missionContent = provider.locator(".player-mission-content");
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
      await expect(tvPage.getByText(missionText, { exact: true })).toHaveCount(
        0,
      );
      for (const index of tenPlayers.keys()) {
        if (index === 1) continue;
        await expect(
          getPlayerPage(index).getByText(missionText, { exact: true }),
        ).toHaveCount(0);
      }

      await provider.getByRole("button", { name: "Anmäl som utfört" }).click();
      const missionCard = hostPage
        .locator(".host-mission-card")
        .filter({ hasText: playerAt(1).companyName });
      await expect(
        missionCard.getByRole("button", { name: "Godkänn" }),
      ).toBeVisible();
      await missionCard.getByRole("button", { name: "Godkänn" }).click();
      await missionCard
        .getByRole("button", { name: "Bekräfta godkännande" })
        .click();
      await expect(provider.locator(".player-mission-state")).toHaveText(
        "Godkänt",
      );
      await expect(tvPage.getByText(missionText, { exact: true })).toHaveCount(
        0,
      );
      for (const index of tenPlayers.keys()) {
        if (index === 1) continue;
        await expect(
          getPlayerPage(index).getByText(missionText, { exact: true }),
        ).toHaveCount(0);
      }
      await expect(buyer.locator(".player-balances")).not.toHaveText(
        portfolioBeforeMission,
      );
      await expect(providerQuoteRow.locator(".tv-quote-value")).not.toHaveText(
        providerQuoteBeforeMission,
      );
      await expectIndexState(tvPage, partyId, {
        value: "107,55",
        change: "+7,55",
        points: 3,
        members: 10,
      });
      const afterMissionLeaderboard = await expectLeaderboardState(
        tvPage,
        partyId,
        { movement: "mixed" },
      );
      const afterMissionByInvestor = new Map(
        afterMissionLeaderboard.standings.map((standing) => [
          standing.investorName,
          standing,
        ]),
      );
      expect(afterMissionByInvestor.get(playerAt(0).name)).toMatchObject({
        netValue: "1005300",
        returnBps: "53",
        rankMovement: { direction: "up", positions: 1, previousRank: 2 },
      });
      expect(afterMissionByInvestor.get(playerAt(2).name)).toMatchObject({
        netValue: "1004000",
        returnBps: "40",
        rankMovement: { direction: "down", positions: 1, previousRank: 1 },
      });
      expect(afterMissionByInvestor.get(playerAt(1).name)).toMatchObject({
        netValue: "1000000",
        returnBps: "0",
        rankMovement: { direction: "flat", positions: 0, previousRank: 3 },
      });
      const publicAfterMission = await api<PublicSnapshot>(
        `/api/parties/${partyId}/snapshot/public`,
      );
      const buyerToken = await readStoredToken(
        buyer,
        `nyarsborsen.player.${partyId}`,
      );
      expect(JSON.stringify(publicAfterMission)).not.toContain(buyerToken);
      const leaderboardStableText = await tvPage
        .locator(".tv-standings .tv-ranking")
        .innerText();

      await provider.reload();
      await expect(
        provider.getByRole("heading", { name: partyName }),
      ).toBeVisible();
      await expect(
        provider.getByText(missionText, { exact: true }),
      ).toBeVisible();
      await expect(provider.locator(".player-mission-state")).toHaveText(
        "Godkänt",
      );
      await expectPlayerPhoneLayout(provider, partyName);
      await buyer.reload();
      await expect(
        buyer.getByRole("heading", { name: partyName }),
      ).toBeVisible();
      await expect(buyer.getByText(missionText, { exact: true })).toHaveCount(
        0,
      );
      await expectPlayerPhoneLayout(buyer, partyName);
      await tvPage.reload();
      await expect(
        tvPage.getByRole("heading", { name: partyName }),
      ).toBeVisible();
      await tvPage.setViewportSize({ width: 1920, height: 1080 });
      await expectIndexState(tvPage, partyId, {
        value: "107,55",
        change: "+7,55",
        points: 3,
        members: 10,
      });
      await expectLeaderboardState(tvPage, partyId, { movement: "mixed" });
      expect(
        await tvPage.locator(".tv-standings .tv-ranking").innerText(),
      ).toBe(leaderboardStableText);
      await expectTenBoardLayout(tvPage, 1080, { movementCount: 10 });
      await expect(tvPage.getByText(missionText, { exact: true })).toHaveCount(
        0,
      );
      await tvPage.screenshot({
        path: join(
          repositoryRoot,
          "test-results",
          "ten-rehearsal-tv-1920x1080.png",
        ),
      });
      await tvPage.setViewportSize({ width: 1366, height: 768 });
      await expectTenBoardLayout(tvPage, 768, { movementCount: 10 });
      await tvPage.screenshot({
        path: join(
          repositoryRoot,
          "test-results",
          "ten-rehearsal-tv-1366x768.png",
        ),
      });

      await test.step("honour reduced motion, keyboard focus, labels, contrast and navigation performance with ten players", async () => {
        await tvPage.emulateMedia({ reducedMotion: "reduce" });
        await expect(tvPage.locator("main.tv-board")).toHaveAttribute(
          "data-tv-motion",
          "off",
        );
        await expect(
          tvPage.getByRole("button", { name: /^(Rörelse|Ljud) (på|av)$/ }),
        ).toHaveCount(0);
        expect(
          await tvPage
            .locator(".tv-quote-value")
            .first()
            .evaluate((element) => getComputedStyle(element).animationName),
        ).toBe("none");
        await expectTenBoardLayout(tvPage, 768, { movementCount: 10 });
        await tvPage.emulateMedia({ reducedMotion: "no-preference" });
        await expect(tvPage.locator("main.tv-board")).toHaveAttribute(
          "data-tv-motion",
          "on",
        );
        await expectContrast(tvPage, [
          { name: "TV title", selector: ".tv-header h1" },
          { name: "TV status", selector: ".tv-status p" },
          { name: "TV panel heading", selector: ".tv-panel-heading h2" },
          { name: "TV quote", selector: ".tv-quote-table tbody td" },
          { name: "TV CEO name", selector: ".tv-company-ceo" },
          { name: "TV up move", selector: '.tv-move[data-direction="up"]' },
          { name: "TV ranking name", selector: ".tv-ranking-name strong" },
          { name: "TV index value", selector: ".tv-index-value" },
          { name: "TV index change", selector: ".tv-index .tv-move" },
          { name: "TV ranking return", selector: ".tv-ranking-return" },
          { name: "TV rank movement", selector: ".tv-rank-movement" },
        ]);
        await expectContrast(getPlayerPage(0), [
          { name: "Player heading", selector: ".player-panel h2" },
          { name: "Player body", selector: ".player-panel p" },
          {
            name: "Player primary button",
            selector: ".player-panel button:not(.player-secondary)",
          },
          {
            name: "Player secondary button",
            selector: ".player-panel button.player-secondary",
          },
          { name: "Player gain", selector: ".player-gain" },
          { name: "Player alerts heading", selector: ".player-alerts h2" },
        ]);
        await expectContrast(hostPage, [
          { name: "Host panel heading", selector: ".lobby-panel h2" },
          { name: "Host panel text", selector: ".lobby-panel p" },
          { name: "Host button", selector: ".lobby-stack button" },
        ]);
        await expectNoHorizontalOverflow(hostPage);
        expect(slowestNavigationMs).toBeLessThan(10_000);
        await tvPage.setViewportSize({ width: 1920, height: 1080 });
      });
    });

    await test.step("close the market, reveal ten-investor awards, capture final screenshots, and preserve privacy", async () => {
      await hostPage.getByRole("button", { name: "Stäng börsen" }).click();
      await hostPage
        .getByRole("button", { name: "Bekräfta stängning" })
        .click();
      await expect(
        hostPage.getByRole("heading", { name: "Slutresultat" }),
      ).toBeVisible();

      const investorAward = tvPage
        .locator(".tv-award")
        .filter({ hasText: "Årets investerare" });
      const growthAward = tvPage
        .locator(".tv-award")
        .filter({ hasText: "Kvällens kursraket" });
      const missionAward = tvPage
        .locator(".tv-award")
        .filter({ hasText: "Flest godkända uppdrag" });
      await expect(
        investorAward.getByText(playerAt(0).name, { exact: true }),
      ).toBeVisible();
      await expect(
        investorAward.getByText(playerAt(0).companyName, { exact: true }),
      ).toHaveCount(0);
      await expect(
        growthAward.getByText(playerAt(1).companyName, { exact: true }),
      ).toBeVisible();
      await expect(
        growthAward.getByText(`Vd: ${playerAt(1).name}`, { exact: true }),
      ).toBeVisible();
      await expect(missionAward.getByText("1", { exact: true })).toBeVisible();
      await expect(
        missionAward.getByText(playerAt(1).companyName, { exact: true }),
      ).toBeVisible();
      await expect(
        missionAward.getByText(`Vd: ${playerAt(1).name}`, { exact: true }),
      ).toBeVisible();
      await expect(tvPage.getByText(missionText, { exact: true })).toHaveCount(
        0,
      );
      await expect(tvPage.locator(".tv-status")).toContainText(
        "Direktansluten",
      );
      await expectIndexState(tvPage, partyId, {
        value: "107,55",
        change: "+7,55",
        points: 3,
        members: 10,
      });
      const closedSnapshot = await api<PublicSnapshot>(
        `/api/parties/${partyId}/snapshot/public`,
      );
      expect(closedSnapshot.finalResults).not.toBeNull();
      const closedByInvestor = new Map(
        closedSnapshot.standings.map((standing) => [
          standing.investorName,
          standing,
        ]),
      );
      expect(closedByInvestor.get(playerAt(0).name)).toMatchObject({
        netValue: "1005300",
        returnBps: "53",
        rankMovement: { direction: "up", positions: 1, previousRank: 2 },
      });
      expect(closedByInvestor.get(playerAt(2).name)).toMatchObject({
        netValue: "1004000",
        returnBps: "40",
        rankMovement: { direction: "down", positions: 1, previousRank: 1 },
      });
      frozenClosedStandingsJson = JSON.stringify(
        closedSnapshot.standings.map(
          ({ investorName, netValue, returnBps, rankMovement }) => ({
            investorName,
            netValue,
            returnBps,
            rankMovement,
          }),
        ),
      );

      async function verifyFinalStandingsPages() {
        const standings = tvPage.locator(".tv-final-standings");
        const pager = standings.locator(".tv-pager");
        await expect(pager).toContainText("Sida 1 av 3");
        const seen = new Set<string>();
        for (const [pageIndex, expectedPage] of [
          "Sida 1 av 3",
          "Sida 2 av 3",
          "Sida 3 av 3",
        ].entries()) {
          if (pageIndex > 0) {
            await pager.getByRole("button", { name: "Nästa sida" }).click();
          }
          await expect(pager).toContainText(expectedPage);
          const expectedCount = pageIndex === 2 ? 2 : 4;
          const rows = standings.locator(".tv-ranking li");
          await expect(rows).toHaveCount(expectedCount);
          await expect(standings.locator(".tv-ranking-return")).toHaveCount(
            expectedCount,
          );
          await expect(standings.locator(".tv-rank-movement")).toHaveCount(
            expectedCount,
          );
          await expect(
            standings.locator(".tv-ranking-return .tv-sr-only"),
          ).toHaveCount(expectedCount);
          if (pageIndex === 0) {
            const player0Row = rows.filter({
              has: tvPage.locator(".tv-ranking-name strong", {
                hasText: playerAt(0).name,
              }),
            });
            const player2Row = rows.filter({
              has: tvPage.locator(".tv-ranking-name strong", {
                hasText: playerAt(2).name,
              }),
            });
            await expect(player0Row).toHaveCount(1);
            await expect(player2Row).toHaveCount(1);
            await expect(
              player0Row.locator(".tv-ranking-return [aria-hidden='true']"),
            ).toHaveText("+0,53\u00a0%");
            await expect(
              player0Row.locator(".tv-rank-movement [aria-hidden='true']"),
            ).toHaveText("▲ +1");
            await expect(
              player0Row.locator(".tv-rank-movement"),
            ).toHaveAttribute(
              "aria-label",
              "Plats upp 1 jämfört med senaste avslutade aktiviteten",
            );
            await expect(
              player2Row.locator(".tv-ranking-return [aria-hidden='true']"),
            ).toHaveText("+0,40\u00a0%");
            await expect(
              player2Row.locator(".tv-rank-movement [aria-hidden='true']"),
            ).toHaveText("▼ −1");
            await expect(
              player2Row.locator(".tv-rank-movement"),
            ).toHaveAttribute(
              "aria-label",
              "Plats ner 1 jämfört med senaste avslutade aktiviteten",
            );
          }
          seen.add(await standings.innerText());
        }
        const combined = [...seen].join("\n");
        for (const player of tenPlayers) {
          expect(combined).toContain(player.name);
        }
        expect(combined).toContain("▲ +1");
        expect(combined).toContain("▼ −1");
        expect(combined).toContain("= 0");
        expect(combined).toContain("+0,53");
        await pager.getByRole("button", { name: "Nästa sida" }).click();
        await expect(pager).toContainText("Sida 1 av 3");
      }

      await tvPage.setViewportSize({ width: 1920, height: 1080 });
      await expectFinalCeremonyLayout(tvPage, 1080);
      await verifyFinalStandingsPages();
      await expectFinalCeremonyLayout(tvPage, 1080);
      frozenFinalPageOneText = await freezeFinalStandingsPageOne(tvPage);
      await tvPage.screenshot({
        path: join(
          repositoryRoot,
          "test-results",
          "ten-rehearsal-final-awards-1920x1080.png",
        ),
      });
      await tvPage.setViewportSize({ width: 1366, height: 768 });
      await expectFinalCeremonyLayout(tvPage, 768);
      await verifyFinalStandingsPages();
      await expectFinalCeremonyLayout(tvPage, 768);
      expect(
        await tvPage.locator(".tv-final-standings .tv-ranking").innerText(),
      ).toBe(frozenFinalPageOneText);
      await tvPage.screenshot({
        path: join(
          repositoryRoot,
          "test-results",
          "ten-rehearsal-final-awards-1366x768.png",
        ),
      });
      await expectNoHorizontalOverflow(tvPage);
    });

    await test.step("restart the server, recover the host, reconnect TV and all ten players, and verify connectivity", async () => {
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
      await timedOpen(hostPage, "/host");
      await expect(
        hostPage.getByRole("heading", { name: `Gå med i ${partyName}` }),
      ).toBeVisible();
      await expect(
        hostPage.getByRole("heading", { name: "Slutresultat" }),
      ).toBeVisible();
      await expect(hostPage).toHaveURL(new RegExp(`/host\\?party=${partyId}$`));

      recoveryHostContext = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      const recoveryHostPage = await recoveryHostContext.newPage();
      await timedOpen(recoveryHostPage, `/host?party=${partyId}`);
      await expect(
        recoveryHostPage.getByRole("heading", {
          name: "Öppna befintligt sällskap",
        }),
      ).toBeVisible();
      await expect(
        recoveryHostPage.getByText(/Länken pekar på ett bestämt sällskap/),
      ).toBeVisible();
      await recoveryHostPage
        .getByLabel("Spelkod", { exact: true })
        .fill(joinCode);
      await recoveryHostPage.getByLabel("Värdlösenord").fill(hostSecret);
      await recoveryHostPage
        .getByRole("button", { name: "Öppna sällskap" })
        .click();
      await expect(
        recoveryHostPage.getByRole("heading", {
          name: `Gå med i ${partyName}`,
        }),
      ).toBeVisible();
      await expect(
        recoveryHostPage.getByRole("heading", { name: "Slutresultat" }),
      ).toBeVisible();
      await expect(recoveryHostPage).toHaveURL(
        new RegExp(`/host\\?party=${partyId}$`),
      );
      await recoveryHostContext.close();
      recoveryHostContext = undefined;

      await timedOpen(tvPage, tvHref);
      await expect(
        tvPage.getByRole("heading", { name: "Prisceremoni" }),
      ).toBeVisible();
      await expect(tvPage.locator(".tv-status")).toContainText(
        "Direktansluten",
      );
      await tvPage.route("**/snapshot/public", (route) => route.abort());
      await tvPage.reload();
      await expect(tvPage.locator(".tv-status")).toContainText("Återansluter…");
      await tvPage.unroute("**/snapshot/public");
      await tvPage.reload();
      await expect(
        tvPage.getByRole("heading", { name: "Prisceremoni" }),
      ).toBeVisible();
      await expect(tvPage.locator(".tv-status")).toContainText(
        "Direktansluten",
      );
      await tvPage.setViewportSize({ width: 1920, height: 1080 });
      await expectIndexState(tvPage, partyId, {
        value: "107,55",
        change: "+7,55",
        points: 3,
        members: 10,
      });
      await expectFinalCeremonyLayout(tvPage, 1080);
      expect(await freezeFinalStandingsPageOne(tvPage)).toBe(
        frozenFinalPageOneText,
      );
      const restartedClosedSnapshot = await api<PublicSnapshot>(
        `/api/parties/${partyId}/snapshot/public`,
      );
      expect(
        JSON.stringify(
          restartedClosedSnapshot.standings.map(
            ({ investorName, netValue, returnBps, rankMovement }) => ({
              investorName,
              netValue,
              returnBps,
              rankMovement,
            }),
          ),
        ),
      ).toBe(frozenClosedStandingsJson);
      await expectNoHorizontalOverflow(tvPage);

      await tvPage.route("**/events", (route) => route.abort());
      await tvPage.reload();
      await expect(tvPage.locator(".tv-status")).toContainText(
        /Återansluter…|Ingen anslutning/,
      );
      await expectIndexState(tvPage, partyId, {
        value: "107,55",
        change: "+7,55",
        points: 3,
        members: 10,
      });
      expect(await freezeFinalStandingsPageOne(tvPage)).toBe(
        frozenFinalPageOneText,
      );
      await tvPage.unroute("**/events");
      await tvPage.reload();
      await expect(
        tvPage.getByRole("heading", { name: "Prisceremoni" }),
      ).toBeVisible();
      await expect(tvPage.locator(".tv-status")).toContainText(
        "Direktansluten",
      );
      await expectIndexState(tvPage, partyId, {
        value: "107,55",
        change: "+7,55",
        points: 3,
        members: 10,
      });
      expect(await freezeFinalStandingsPageOne(tvPage)).toBe(
        frozenFinalPageOneText,
      );

      for (const index of tenPlayers.keys()) {
        const page = getPlayerPage(index);
        await timedOpen(page, `/play?party=${partyId}`);
        await expect(
          page.getByRole("heading", { name: partyName }),
        ).toBeVisible();
        await expect(page.getByText("Handeln är stängd.")).toBeVisible();
        await expectNoHorizontalOverflow(page);
        if (index === 1) {
          await expect(
            page.getByText(missionText, { exact: true }),
          ).toBeVisible();
          await expect(page.locator(".player-mission-state")).toHaveText(
            "Godkänt",
          );
        } else {
          await expect(
            page.getByText(missionText, { exact: true }),
          ).toHaveCount(0);
        }
      }
    });

    await test.step("start a separate new game, join from an old view, adjust lobby rules, and verify isolation", async () => {
      await hostPage.getByRole("button", { name: "Starta nytt spel" }).click();
      await expect(
        hostPage.getByText(/Ett nytt, oberoende spel skapas/),
      ).toBeVisible();
      await hostPage.getByLabel("Namn på nytt sällskap").fill(newGameName);
      const share = hostPage.getByRole("checkbox", {
        name: /Gå med i nästa spel/,
      });
      await expect(share).toBeChecked();
      await hostPage
        .getByRole("button", { name: "Bekräfta nytt spel" })
        .click();
      await expect(
        hostPage.getByRole("heading", { name: `Gå med i ${newGameName}` }),
      ).toBeVisible();
      await expect(hostPage).toHaveURL(/\/host\?party=/);
      newPartyId = new URL(hostPage.url()).searchParams.get("party") ?? "";
      expect(newPartyId).not.toBe("");
      expect(newPartyId).not.toBe(partyId);
      newCode = (await hostPage.locator(".join-code").innerText()).trim();
      expect(newCode).not.toBe(joinCode);
      await expect(hostPage.getByText("Inga deltagare ännu.")).toBeVisible();
      const newHostNav = hostPage.getByRole("navigation", { name: "Vyer" });
      await expect(
        newHostNav.getByRole("link", { name: "Börstavla" }),
      ).toHaveAttribute("href", `/tv?party=${newPartyId}`);
      await hostPage
        .getByLabel("Startkurs (virtuella SEK)", { exact: true })
        .fill("150");
      await hostPage.getByRole("button", { name: "Spara börsregler" }).click();
      await expect(hostPage.getByText("Reglerna sparades.")).toBeVisible();

      await expect(
        tvPage.getByRole("heading", { name: "Prisceremoni" }),
      ).toBeVisible();
      await expect(
        tvPage.getByRole("heading", { name: "Gå med i nästa spel" }),
      ).toBeVisible({ timeout: 10_000 });
      await expect(tvPage.getByText(newGameName)).toBeVisible();
      await expect(tvPage.getByText(`Spelkod ${newCode}`)).toBeVisible();

      const oldHostPage = await hostContext.newPage();
      await timedOpen(oldHostPage, `/host?party=${partyId}`);
      await expect(
        oldHostPage.getByRole("heading", { name: `Gå med i ${partyName}` }),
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

      const oldHostToken = await readStoredToken(
        oldHostPage,
        `nyarsborsen.host.${partyId}`,
      );
      const oldHostOnNew = await fetch(
        new URL(`/api/parties/${newPartyId}/snapshot/host`, getServerUrl()),
        { headers: { Authorization: `Bearer ${oldHostToken}` } },
      );
      expect([401, 403]).toContain(oldHostOnNew.status);
      const oldPlayerToken = await readStoredToken(
        getPlayerPage(0),
        `nyarsborsen.player.${partyId}`,
      );
      const oldPlayerOnNew = await fetch(
        new URL(`/api/parties/${newPartyId}/snapshot/player`, getServerUrl()),
        { headers: { Authorization: `Bearer ${oldPlayerToken}` } },
      );
      expect([401, 403]).toContain(oldPlayerOnNew.status);

      const joiningPlayer = getPlayerPage(1);
      await expect(
        joiningPlayer.getByRole("heading", { name: "Gå med i nästa spel" }),
      ).toBeVisible({ timeout: 10_000 });
      const nextLink = joiningPlayer.getByRole("link", {
        name: "Gå med i nästa spel",
      });
      await expect(nextLink).toHaveAttribute(
        "href",
        new RegExp(`/play\\?code=${newCode}`),
      );
      await nextLink.click();
      await expect(
        joiningPlayer.getByRole("heading", { name: "Gå med i sällskapet" }),
      ).toBeVisible();
      await expect(
        joiningPlayer.getByRole("textbox", { name: "Spelkod" }),
      ).toHaveValue(newCode);
      await joiningPlayer.getByLabel("Spelarnamn").fill("Snöflingan");
      await joiningPlayer.getByLabel("Bolagsnamn").fill("Flinga AB");
      await joiningPlayer.getByRole("button", { name: "Gå med" }).click();
      await expect(
        joiningPlayer.getByRole("heading", { name: newGameName }),
      ).toBeVisible();
      await expect(joiningPlayer).toHaveURL(
        new RegExp(`/play\\?party=${newPartyId}$`),
      );
      await expect(joiningPlayer.locator(".current-game-code")).toHaveText(
        `Spelkod ${newCode}`,
      );
      await expect(
        joiningPlayer
          .getByRole("navigation", { name: "Vyer" })
          .getByRole("link", { name: "Börstavla" }),
      ).toHaveAttribute("href", `/tv?party=${newPartyId}`);

      await timedOpen(getPlayerPage(1), `/play?party=${partyId}`);
      await expect(
        getPlayerPage(1).getByRole("heading", { name: partyName }),
      ).toBeVisible();
      await expect(
        getPlayerPage(1).getByText(missionText, { exact: true }),
      ).toBeVisible();
      await expect(
        getPlayerPage(1).getByRole("heading", { name: "Gå med i nästa spel" }),
      ).toBeVisible();
      await timedOpen(getPlayerPage(1), "/play");
      await expect(
        getPlayerPage(1).getByRole("heading", { name: newGameName }),
      ).toBeVisible();

      const newTvPage = await tvContext.newPage();
      await timedOpen(newTvPage, `/tv?party=${newPartyId}`);
      await expect(
        newTvPage.getByRole("heading", { name: newGameName }),
      ).toBeVisible();
      await expect(newTvPage.locator(".tv-status")).toContainText(
        "Inväntar börsöppning",
      );
      await expectNoIndex(newTvPage, newPartyId);

      await hostPage.getByRole("button", { name: "Öppna handeln" }).click();
      await hostPage.getByRole("button", { name: "Bekräfta öppning" }).click();
      await expect(
        hostPage.getByText("Handeln är öppen", { exact: true }),
      ).toBeVisible();
      await expect(hostPage.getByText("Snöflingan · Flinga AB")).toBeVisible();
      await expect(newTvPage.locator(".tv-status")).toContainText(
        "Handeln är öppen",
      );
      await expectIndexState(newTvPage, newPartyId, {
        value: "100,00",
        change: "0,00",
        points: 1,
        members: 1,
      });
      await expect(newTvPage.locator(".tv-quote-table tbody tr")).toHaveCount(
        1,
      );
      await expect(
        newTvPage.locator(".tv-standings .tv-ranking li"),
      ).toHaveCount(1);
      await expect(
        newTvPage.locator(".tv-standings .tv-panel-heading"),
      ).toContainText("Värde · avkastning mot startkapital");
      await expect(
        newTvPage.locator(
          ".tv-standings .tv-ranking-return [aria-hidden='true']",
        ),
      ).toHaveText("0,00\u00a0%");
      await expect(newTvPage.locator(".tv-rank-movement")).toHaveCount(0);
      const newPublicSnapshot = await api<PublicSnapshot>(
        `/api/parties/${newPartyId}/snapshot/public`,
      );
      expect(newPublicSnapshot.standings).toHaveLength(1);
      expect(newPublicSnapshot.standings[0]).toMatchObject({
        returnBps: "0",
        rankMovement: null,
      });
      expect(JSON.stringify(newPublicSnapshot)).not.toContain('"holdings"');

      await expect(
        tvPage.getByRole("heading", { name: "Prisceremoni" }),
      ).toBeVisible();
      await expectIndexState(tvPage, partyId, {
        value: "107,55",
        change: "+7,55",
        points: 3,
        members: 10,
      });
      expect(await freezeFinalStandingsPageOne(tvPage)).toBe(
        frozenFinalPageOneText,
      );
      const oldAfterNewGame = await api<PublicSnapshot>(
        `/api/parties/${partyId}/snapshot/public`,
      );
      expect(
        JSON.stringify(
          oldAfterNewGame.standings.map(
            ({ investorName, netValue, returnBps, rankMovement }) => ({
              investorName,
              netValue,
              returnBps,
              rankMovement,
            }),
          ),
        ),
      ).toBe(frozenClosedStandingsJson);
      await oldHostPage.close();
      await newTvPage.close();
      expect(slowestNavigationMs).toBeLessThan(10_000);
    });

    await test.step("restart again and keep the old closed game and the new game separate", async () => {
      const newHostPage = await hostContext.newPage();
      await timedOpen(newHostPage, "/host");
      await expect(
        newHostPage.getByRole("heading", { name: `Gå med i ${newGameName}` }),
      ).toBeVisible();
      await expect(
        newHostPage.getByText("Handeln är öppen", { exact: true }),
      ).toBeVisible();
      expect(new URL(newHostPage.url()).searchParams.get("party")).toBe(
        newPartyId,
      );
      expect(newPartyId).not.toBe(partyId);

      await Promise.all([
        hostPage.close(),
        newHostPage.close(),
        tvPage.close(),
        ...playerPages.map((page) => page.close()),
      ]);
      await restartTestServer();

      const recoveredHost = await hostContext.newPage();
      await timedOpen(recoveredHost, "/host");
      await expect(
        recoveredHost.getByRole("heading", { name: `Gå med i ${newGameName}` }),
      ).toBeVisible();
      await expect(
        recoveredHost.getByText("Handeln är öppen", { exact: true }),
      ).toBeVisible();
      await timedOpen(recoveredHost, `/host?party=${partyId}`);
      await expect(
        recoveredHost.getByRole("heading", { name: `Gå med i ${partyName}` }),
      ).toBeVisible();
      await expect(
        recoveredHost.getByRole("heading", { name: "Slutresultat" }),
      ).toBeVisible();

      const oldTv = await tvContext.newPage();
      await timedOpen(oldTv, tvHref);
      await expect(
        oldTv.getByRole("heading", { name: "Prisceremoni" }),
      ).toBeVisible();
      await expect(
        oldTv.getByRole("heading", { name: "Gå med i nästa spel" }),
      ).toBeVisible();
      await expectIndexState(oldTv, partyId, {
        value: "107,55",
        change: "+7,55",
        points: 3,
        members: 10,
      });
      expect(await freezeFinalStandingsPageOne(oldTv)).toBe(
        frozenFinalPageOneText,
      );
      expect(
        JSON.stringify(
          (
            await api<PublicSnapshot>(`/api/parties/${partyId}/snapshot/public`)
          ).standings.map(
            ({ investorName, netValue, returnBps, rankMovement }) => ({
              investorName,
              netValue,
              returnBps,
              rankMovement,
            }),
          ),
        ),
      ).toBe(frozenClosedStandingsJson);
      await expectNoHorizontalOverflow(oldTv);

      const restartedNewTv = await tvContext.newPage();
      await timedOpen(restartedNewTv, `/tv?party=${newPartyId}`);
      await expect(
        restartedNewTv.getByRole("heading", { name: newGameName }),
      ).toBeVisible();
      await expect(restartedNewTv.locator(".tv-status")).toContainText(
        "Handeln är öppen",
      );
      await expectIndexState(restartedNewTv, newPartyId, {
        value: "100,00",
        change: "0,00",
        points: 1,
        members: 1,
      });
      await expect(
        restartedNewTv.locator(
          ".tv-standings .tv-ranking-return [aria-hidden='true']",
        ),
      ).toHaveText("0,00\u00a0%");
      await expect(restartedNewTv.locator(".tv-rank-movement")).toHaveCount(0);
      expect(
        (
          await api<PublicSnapshot>(
            `/api/parties/${newPartyId}/snapshot/public`,
          )
        ).standings[0]?.rankMovement,
      ).toBeNull();

      playerPages[1] = await playerContexts[1]!.newPage();
      const newPlayer = getPlayerPage(1);
      await timedOpen(newPlayer, "/play");
      await expect(
        newPlayer.getByRole("heading", { name: newGameName }),
      ).toBeVisible();
      await expect(newPlayer.locator(".current-game-code")).toHaveText(
        `Spelkod ${newCode}`,
      );
      await timedOpen(newPlayer, `/play?party=${partyId}`);
      await expect(
        newPlayer.getByRole("heading", { name: partyName }),
      ).toBeVisible();
      await expect(
        newPlayer.getByRole("heading", { name: "Gå med i nästa spel" }),
      ).toBeVisible();
      await expect(
        newPlayer.getByText(missionText, { exact: true }),
      ).toBeVisible();
      await expectNoHorizontalOverflow(newPlayer);
      await oldTv.close();
      await restartedNewTv.close();
      await recoveredHost.close();
    });
  } finally {
    await recoveryHostContext?.close();
    await Promise.all([
      hostContext.close(),
      tvContext.close(),
      ...playerContexts.map((context) => context.close()),
    ]);
  }
});
