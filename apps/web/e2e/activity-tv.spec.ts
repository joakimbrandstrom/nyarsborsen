import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type {
  ActivityResultSummary,
  PublicSnapshot,
} from "@nyarsborsen/shared/live";
import type { LobbyHost } from "@nyarsborsen/shared/lobby";
import {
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

let partyId = "";
let hostToken = "";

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

function runSeed() {
  return spawnSync(
    process.execPath,
    [join(repositoryRoot, "scripts/seed-demo-ten.mjs")],
    {
      cwd: repositoryRoot,
      env: {
        PATH: process.env.PATH ?? "",
        HOST_SECRET: getHostSecret(),
        NYARSBORSEN_URL: getServerUrl(),
        DEMO_SEED_CONFIRM: "I_UNDERSTAND",
      },
      encoding: "utf8",
    },
  );
}

function formatMoney(minor: number): string {
  const whole = new Intl.NumberFormat("sv-SE");
  const amount = BigInt(minor);
  const fraction = (amount % 100n).toString().padStart(2, "0");
  return `${whole.format(amount / 100n)},${fraction}`;
}

const percentFormat = new Intl.NumberFormat("sv-SE", {
  style: "percent",
  signDisplay: "exceptZero",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function normalizeText(value: string): string {
  return value.replace(/\u00a0/g, " ");
}

const outcomeLabels = {
  first: "Förstaplats",
  second: "Andraplats",
  third: "Tredjeplats",
  fourth: "Fjärdeplats",
  fifth: "Femteplats",
  sixth: "Sjätteplats",
  seventh: "Sjundeplats",
  eighth: "Åttondeplats",
  ninth: "Niondeplats",
  tenth: "Tiondeplats",
  last: "Sistaplats",
  personal_record: "Personligt rekord",
  duel: "Duellvinst",
  custom: "Egen ändring",
} as const;

async function expectNoPageOverflow(page: Page): Promise<void> {
  const dimensions = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
  }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.width);
  expect(dimensions.scrollHeight).toBeLessThanOrEqual(dimensions.height);
}

async function expectPanelFits(page: Page, selector: string): Promise<void> {
  const metrics = await page.locator(selector).evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight + 1);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  await expectNoPageOverflow(page);
}

async function expectActivityStage(page: Page, name: string, settled = false) {
  const stage = page.locator(".tv-activity-stage");
  await expect(stage).toBeVisible();
  await expect(stage.getByRole("heading", { name })).toBeVisible();
  await expect(stage).toContainText(
    settled
      ? "Resultatet är fastställt. Handeln är fortsatt pausad tills värden avslutar aktiviteten."
      : "Handeln är pausad medan aktiviteten pågår.",
  );
  await expect(page.locator(".tv-status")).toContainText(
    "Handel pausad – aktivitet pågår",
  );
}

async function expectTradingBoard(page: Page, marketText: string) {
  await expect(page.locator(".tv-quote-table tbody tr")).toHaveCount(10);
  await expect(page.locator(".tv-standings .tv-ranking li")).toHaveCount(10);
  await expect(page.locator(".tv-status")).toContainText(marketText);
  await expect(page.locator(".tv-activity-stage")).toHaveCount(0);
}

function expectedPlacementText(
  result: ActivityResultSummary,
  company: { id: string; name: string; ceoName: string },
) {
  const placement = result.placements.find(
    ({ companyId }) => companyId === company.id,
  );
  if (!placement) throw new Error(`Missing placement for ${company.name}.`);
  const change = result.changes.find(
    ({ companyId }) => companyId === company.id,
  );
  if (!change) throw new Error(`Missing price change for ${company.name}.`);
  return {
    companyName: company.name,
    ceo: `Vd: ${company.ceoName}`,
    outcome: outcomeLabels[placement.outcome],
    quotes: `${formatMoney(change.beforeQuote)} → ${formatMoney(change.quote)}`,
    move: percentFormat.format(
      (change.quote - change.beforeQuote) / change.beforeQuote,
    ),
    top: ["first", "second", "third"].includes(placement.outcome),
  };
}

test.beforeAll(async () => {
  await startTestServer("activity-tv.sqlite");
  const seeded = runSeed();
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
  const host = await api<LobbyHost & { token: string }>(
    "/api/parties/host-session",
    {
      body: { joinCode, hostSecret: getHostSecret() },
    },
  );
  partyId = host.party.id;
  hostToken = host.token;
  mkdirSync(join(repositoryRoot, "test-results"), { recursive: true });
});

test.afterAll(async () => {
  await stopTestServer();
});

test("TV presents activity and committed result modes on a ten-participant show", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const tvContext = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
  });
  const tvPage = await tvContext.newPage();
  const base = `/api/parties/${partyId}`;
  const snapshot = () => api<PublicSnapshot>(`${base}/snapshot/public`);

  try {
    await openPage(tvPage, `/tv?party=${partyId}&revealMs=10000`);
    await expect(tvPage.locator(".tv-status")).toContainText("Direktansluten");
    await expectTradingBoard(tvPage, "Handeln är öppen");
    await tvPage.screenshot({
      path: join(
        repositoryRoot,
        "test-results",
        "activity-tv-trading-1920x1080.png",
      ),
    });

    const game = await api<{ id: string }>(`${base}/games`, {
      token: hostToken,
      body: {
        name: "Nyårskampen",
        idempotencyKey: "activity-tv-game-1",
      },
    });

    await test.step("starting an activity shows the activity presentation and halted trading", async () => {
      await tvPage.route("**/snapshot/public", async (route) => {
        const response = await route.fetch();
        const data = (await response.json()) as PublicSnapshot;
        const company = data.party.companies[0]!;
        const now = Date.now();
        data.reporter.active = {
          id: "activity-tv-injected-reporter",
          revision: data.party.revision,
          createdAt: new Date(now).toISOString(),
          expiresAt: new Date(now + 120_000).toISOString(),
          headline: "Börsreportern rapporterar inför kampen",
          report:
            "En rapport som aldrig får skymma aktivitets- och resultatläget.",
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
        await route.fulfill({ response, json: data });
      });
      await api(`${base}/games/${game.id}/start`, {
        token: hostToken,
        body: { idempotencyKey: "activity-tv-start-1" },
      });
      await expectActivityStage(tvPage, "Nyårskampen");
      await expect(tvPage.locator(".reporter-overlay")).toHaveCount(0);
      await expect(tvPage.locator(".tv-result-reveal")).toHaveCount(0);
      await tvPage.screenshot({
        path: join(
          repositoryRoot,
          "test-results",
          "activity-tv-activity-mode-1920x1080.png",
        ),
      });
      await expectNoPageOverflow(tvPage);

      const halted = await snapshot();
      expect(halted.party.state).toBe("halted");
      expect(halted.activeActivity).toMatchObject({
        id: game.id,
        name: "Nyårskampen",
        resultState: "announced",
      });
      expect(halted.activeActivityResult).toBeNull();

      await test.step("the host can return to the market overview without changing state", async () => {
        const revisionBefore = halted.party.revision;
        await tvPage
          .getByRole("button", { name: "Visa marknadsöversikt" })
          .click();
        await expectTradingBoard(tvPage, "Handel pausad – aktivitet pågår");
        await expect(
          tvPage.getByRole("button", { name: "Visa aktivitet" }),
        ).toBeVisible();
        await expect(tvPage.locator(".reporter-overlay")).toHaveCount(0);
        await tvPage.screenshot({
          path: join(
            repositoryRoot,
            "test-results",
            "activity-tv-activity-overview-1920x1080.png",
          ),
        });
        const afterOverview = await snapshot();
        expect(afterOverview.party.revision).toBe(revisionBefore);
        expect(afterOverview.party.state).toBe("halted");
        expect(afterOverview.activeActivity?.id).toBe(game.id);
        await expectNoPageOverflow(tvPage);
        await tvPage.getByRole("button", { name: "Visa aktivitet" }).click();
        await expectActivityStage(tvPage, "Nyårskampen");
      });

      await test.step("an uncommitted preview never reaches the result reveal", async () => {
        const current = await snapshot();
        const company = current.party.companies[0]!;
        const preview = await api<{ revision: number }>(
          `${base}/games/${game.id}/preview`,
          {
            token: hostToken,
            body: {
              outcomes: [{ companyId: company.id, outcome: "first" }],
              difficulty: "hard",
            },
          },
        );
        expect(preview.revision).toBe(current.party.revision);
        await expect(tvPage.locator(".tv-result-reveal")).toHaveCount(0);
        await expect(tvPage.locator(".tv-result-winner")).toHaveCount(0);
      });

      await test.step("committed results reveal shared winners, top three and actual price impacts", async () => {
        const current = await snapshot();
        const companies = current.party.companies;
        const outcomes = [
          { companyId: companies[0]!.id, outcome: "first" },
          { companyId: companies[1]!.id, outcome: "first" },
          { companyId: companies[2]!.id, outcome: "second" },
          { companyId: companies[3]!.id, outcome: "third" },
          { companyId: companies[4]!.id, outcome: "fourth" },
          { companyId: companies[5]!.id, outcome: "fifth" },
          { companyId: companies[6]!.id, outcome: "sixth" },
          { companyId: companies[7]!.id, outcome: "seventh" },
          { companyId: companies[8]!.id, outcome: "eighth" },
          { companyId: companies[9]!.id, outcome: "ninth" },
        ];
        await api(`${base}/games/${game.id}/settle`, {
          token: hostToken,
          body: {
            outcomes,
            difficulty: "hard",
            expectedRevision: current.party.revision,
            idempotencyKey: "activity-tv-settle-1",
          },
        });
        const reveal = tvPage.getByRole("region", {
          name: "Resultat för Nyårskampen",
        });
        await expect(reveal).toBeVisible();
        await expect(tvPage.locator(".reporter-overlay")).toHaveCount(0);
        await expect(
          tvPage.getByRole("region", { name: "Delade vinnare" }),
        ).toContainText(companies[0]!.name);
        await expect(
          tvPage.getByRole("region", { name: "Delade vinnare" }),
        ).toContainText(companies[1]!.name);
        await expect(
          tvPage.getByRole("region", { name: "Topp tre" }),
        ).toContainText("Förstaplats");
        await expect(
          tvPage.getByRole("region", { name: "Övriga resultat" }),
        ).toContainText("Niondeplats");
        await expect(tvPage.locator(".tv-result-card")).toHaveCount(4);
        await expect(tvPage.locator(".tv-result-row")).toHaveCount(6);

        const committed = await snapshot();
        const result = committed.activeActivityResult;
        if (!result) throw new Error("Committed result was not projected.");
        expect(result.winnerCompanyIds).toEqual([
          companies[0]!.id,
          companies[1]!.id,
        ]);
        expect(result.placements).toHaveLength(10);
        expect(result.changes).toHaveLength(10);

        const rendered = await tvPage
          .locator(".tv-result-card, .tv-result-row")
          .allInnerTexts()
          .then((items) => items.map(normalizeText));
        for (const company of companies) {
          const expected = expectedPlacementText(result, company);
          const match = rendered.find((text) =>
            text.includes(expected.companyName),
          );
          expect(match, expected.companyName).toBeTruthy();
          expect(match).toContain(expected.ceo);
          expect(match).toContain(expected.outcome);
          expect(match).toContain(normalizeText(expected.quotes));
          expect(match).toContain(normalizeText(expected.move));
        }
        await tvPage.screenshot({
          path: join(
            repositoryRoot,
            "test-results",
            "activity-tv-result-reveal-1920x1080.png",
          ),
        });
        await expectPanelFits(tvPage, ".tv-result-reveal");

        await test.step("the reveal and activity stage fit 1366x768 and 1280x720 without clipping", async () => {
          await tvPage.setViewportSize({ width: 1366, height: 768 });
          await expectPanelFits(tvPage, ".tv-result-reveal");
          await tvPage.screenshot({
            path: join(
              repositoryRoot,
              "test-results",
              "activity-tv-result-reveal-1366x768.png",
            ),
          });
          await tvPage.setViewportSize({ width: 1280, height: 720 });
          await expectPanelFits(tvPage, ".tv-result-reveal");
          await tvPage.screenshot({
            path: join(
              repositoryRoot,
              "test-results",
              "activity-tv-result-reveal-1280x720.png",
            ),
          });
          await tvPage.setViewportSize({ width: 1920, height: 1080 });
        });

        await test.step("the reveal auto-returns without mutating the market", async () => {
          const revision = committed.party.revision;
          await expect(tvPage.locator(".tv-result-reveal")).toHaveCount(0, {
            timeout: 15_000,
          });
          await expectActivityStage(tvPage, "Nyårskampen", true);
          const afterReturn = await snapshot();
          expect(afterReturn.party.revision).toBe(revision);
          expect(afterReturn.party.state).toBe("halted");
          expect(afterReturn.activeActivity?.id).toBe(game.id);

          await tvPage.setViewportSize({ width: 1366, height: 768 });
          await expectPanelFits(tvPage, ".tv-activity-stage");
          await tvPage.setViewportSize({ width: 1280, height: 720 });
          await expectPanelFits(tvPage, ".tv-activity-stage");
          await tvPage.setViewportSize({ width: 1920, height: 1080 });
        });

        await test.step("reload and duplicate messages do not replay a dismissed result", async () => {
          await tvPage.reload();
          await expectActivityStage(tvPage, "Nyårskampen", true);
          await expect(tvPage.locator(".tv-result-reveal")).toHaveCount(0);
          await tvPage.getByRole("button", { name: "Visa resultat" }).click();
          await expect(
            tvPage.getByRole("region", { name: "Resultat för Nyårskampen" }),
          ).toBeVisible();
          await tvPage.getByRole("button", { name: "Dölj resultat" }).click();
          await expect(tvPage.locator(".tv-result-reveal")).toHaveCount(0);
          await expectActivityStage(tvPage, "Nyårskampen", true);
          const beforeDuplicate = await snapshot();
          await api(`${base}/games/${game.id}/settle`, {
            token: hostToken,
            body: {
              outcomes,
              difficulty: "hard",
              expectedRevision: beforeDuplicate.party.revision - 1,
              idempotencyKey: "activity-tv-settle-1",
            },
          });
          await tvPage.reload();
          await expectActivityStage(tvPage, "Nyårskampen", true);
          await expect(tvPage.locator(".tv-result-reveal")).toHaveCount(0);
          const afterDuplicate = await snapshot();
          expect(afterDuplicate.party.revision).toBe(
            beforeDuplicate.party.revision,
          );
        });
      });

      await test.step("cancelling an activity returns to trading and releases the reporter", async () => {
        await api(`${base}/games/${game.id}/close`, {
          token: hostToken,
          body: { idempotencyKey: "activity-tv-close-1" },
        });
        await expectTradingBoard(tvPage, "Handeln är öppen");
        await expect(tvPage.locator(".reporter-overlay")).toBeVisible();
        await tvPage.unroute("**/snapshot/public");
        await tvPage.reload();
        await expectTradingBoard(tvPage, "Handeln är öppen");

        const cancelled = await api<{ id: string }>(`${base}/games`, {
          token: hostToken,
          body: {
            name: "Inställd kamp",
            idempotencyKey: "activity-tv-game-2",
          },
        });
        await api(`${base}/games/${cancelled.id}/start`, {
          token: hostToken,
          body: { idempotencyKey: "activity-tv-start-2" },
        });
        await expectActivityStage(tvPage, "Inställd kamp");
        await api(`${base}/games/${cancelled.id}/cancel`, {
          token: hostToken,
          body: { idempotencyKey: "activity-tv-cancel-2" },
        });
        await expectTradingBoard(tvPage, "Handeln är öppen");
        await expect(tvPage.locator(".tv-result-reveal")).toHaveCount(0);
      });

      await test.step("reload and reconnect recover the active activity from authoritative state", async () => {
        const reconnecting = await api<{ id: string }>(`${base}/games`, {
          token: hostToken,
          body: {
            name: "Återanslutning",
            idempotencyKey: "activity-tv-game-3",
          },
        });
        await api(`${base}/games/${reconnecting.id}/start`, {
          token: hostToken,
          body: { idempotencyKey: "activity-tv-start-3" },
        });
        await expectActivityStage(tvPage, "Återanslutning");
        await tvPage.reload();
        await expectActivityStage(tvPage, "Återanslutning");
        await tvPage.route("**/snapshot/public", (route) => route.abort());
        await tvPage.reload();
        await expect(tvPage.locator(".tv-status")).toContainText(
          "Återansluter…",
        );
        await tvPage.unroute("**/snapshot/public");
        await tvPage.reload();
        await expectActivityStage(tvPage, "Återanslutning");
        await api(`${base}/games/${reconnecting.id}/cancel`, {
          token: hostToken,
          body: { idempotencyKey: "activity-tv-cancel-3" },
        });
        await expectTradingBoard(tvPage, "Handeln är öppen");
      });

      await test.step("final closure shows the award ceremony instead of a stale activity result", async () => {
        const finalGame = await api<{ id: string }>(`${base}/games`, {
          token: hostToken,
          body: {
            name: "Sista kampen",
            idempotencyKey: "activity-tv-game-4",
          },
        });
        await api(`${base}/games/${finalGame.id}/start`, {
          token: hostToken,
          body: { idempotencyKey: "activity-tv-start-4" },
        });
        await expectActivityStage(tvPage, "Sista kampen");
        const settledSnapshot = await snapshot();
        const company = settledSnapshot.party.companies[0]!;
        await api(`${base}/games/${finalGame.id}/settle`, {
          token: hostToken,
          body: {
            outcomes: [{ companyId: company.id, outcome: "first" }],
            difficulty: "hard",
            expectedRevision: settledSnapshot.party.revision,
            idempotencyKey: "activity-tv-settle-4",
          },
        });
        await expect(
          tvPage.getByRole("region", { name: "Resultat för Sista kampen" }),
        ).toBeVisible();
        const beforeClose = await snapshot();
        await api(`${base}/market/close`, {
          token: hostToken,
          body: {
            expectedRevision: beforeClose.party.revision,
            idempotencyKey: "activity-tv-close-market",
          },
        });
        await expect(
          tvPage.getByRole("heading", { name: "Prisceremoni" }),
        ).toBeVisible();
        await expect(tvPage.locator(".tv-result-reveal")).toHaveCount(0);
        await expect(tvPage.locator(".tv-activity-stage")).toHaveCount(0);
        await expect(tvPage.locator(".tv-status")).toContainText(
          "Handeln är stängd",
        );
        await api(`${base}/games/${finalGame.id}/close`, {
          token: hostToken,
          body: { idempotencyKey: "activity-tv-close-4" },
        });
        const closed = await snapshot();
        expect(closed.party.state).toBe("closed");
        expect(closed.finalResults).not.toBeNull();
        expect(closed.activeActivityResult).toBeNull();
        await expect(
          tvPage.getByRole("heading", { name: "Prisceremoni" }),
        ).toBeVisible();
        await expect(tvPage.locator(".tv-result-reveal")).toHaveCount(0);
      });
    });
  } finally {
    await tvContext.close();
  }
});

test("reduced-motion TV still shows the reveal and auto-dismisses it", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const created = await api<LobbyHost & { token: string }>("/api/parties", {
    body: {
      name: "Rörelseprovbörsen",
      publicBaseUrl: getServerUrl(),
      hostSecret: getHostSecret(),
    },
  });
  const id = created.party.id;
  const joinCode = created.party.joinCode;
  for (const [name, companyName] of [
    ["Snöflingan", "Flinga AB"],
    ["Norrskenet", "Polaris AB"],
  ] as const) {
    await api("/api/parties/join", {
      body: { joinCode, name, companyName },
    });
  }
  const base = `/api/parties/${id}`;
  await api(`${base}/market/status`, {
    token: created.token,
    body: { state: "open", idempotencyKey: "reduced-open" },
  });
  const game = await api<{ id: string }>(`${base}/games`, {
    token: created.token,
    body: { name: "Rörelsekampen", idempotencyKey: "reduced-game" },
  });
  await api(`${base}/games/${game.id}/start`, {
    token: created.token,
    body: { idempotencyKey: "reduced-start" },
  });
  const beforeSettle = await api<PublicSnapshot>(`${base}/snapshot/public`);
  const company = beforeSettle.party.companies[0]!;
  await api(`${base}/games/${game.id}/settle`, {
    token: created.token,
    body: {
      outcomes: [{ companyId: company.id, outcome: "first" }],
      difficulty: "hard",
      expectedRevision: beforeSettle.party.revision,
      idempotencyKey: "reduced-settle",
    },
  });

  const reducedContext = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    reducedMotion: "reduce",
  });
  const page = await reducedContext.newPage();
  try {
    await openPage(page, `/tv?party=${id}&revealMs=2500`);
    await expect(page.locator("main.tv-board")).toHaveAttribute(
      "data-tv-motion",
      "off",
    );
    const reveal = page.getByRole("region", {
      name: "Resultat för Rörelsekampen",
    });
    await expect(reveal).toBeVisible();
    expect(
      await reveal.evaluate(
        (element) => getComputedStyle(element).animationName,
      ),
    ).toBe("none");
    await expectPanelFits(page, ".tv-result-reveal");
    await expect(reveal).toHaveCount(0, { timeout: 8_000 });
    await expect(page.locator(".tv-activity-stage")).toBeVisible();
    await expect(page.locator(".tv-result-reveal")).toHaveCount(0);
    const after = await api<PublicSnapshot>(`${base}/snapshot/public`);
    expect(after.party.state).toBe("halted");
    expect(after.activeActivity?.id).toBe(game.id);
  } finally {
    await reducedContext.close();
  }
});
