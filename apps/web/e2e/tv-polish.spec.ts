import { expect, test, type Page } from "@playwright/test";
import type { MarketNews, PublicSnapshot } from "@nyarsborsen/shared/live";
import {
  getHostSecret,
  openPage,
  startTestServer,
  stopTestServer,
} from "./test-server.js";

async function mockPublicSnapshotNews(
  page: Page,
  build: (snapshot: PublicSnapshot) => MarketNews[],
): Promise<void> {
  await page.route("**/snapshot/public", async (route) => {
    const response = await route.fetch();
    const snapshot = (await response.json()) as PublicSnapshot;
    snapshot.news = build(snapshot);
    await route.fulfill({ response, json: snapshot });
  });
}

async function reloadExpectParty(page: Page, partyName: string): Promise<void> {
  await page.reload();
  await expect(page.getByRole("heading", { name: partyName })).toBeVisible();
}

async function expectTickerStaticItems(
  page: Page,
  count: number,
): Promise<void> {
  await expect(page.locator(".tv-ticker-static .tv-ticker-item")).toHaveCount(
    count,
  );
}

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

test("TV header keeps fullscreen/status and the board follows OS reduced motion without TV-only toggles", async ({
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
      // A single event is shown once, statically: no repeating marquee loop.
      await expect(ticker.locator(".tv-ticker-track")).toHaveCount(0);
      await expectTickerStaticItems(tvPage, 1);
      await expect(ticker.locator(".tv-ticker-static")).toContainText(
        "Handeln är öppen.",
      );
      await expect(tvPage.locator('.tv-sr-only[role="status"]')).toContainText(
        "Handeln är öppen",
      );
      await expect(
        tvPage.getByRole("img", {
          name: /Kurshistorik för Flinga AB/,
        }),
      ).toBeVisible();
      await expect(
        tvPage.getByRole("button", { name: /^(Rörelse|Ljud) (på|av)$/ }),
      ).toHaveCount(0);
      expect(
        await tvPage.locator("main.tv-board").getAttribute("data-tv-sound"),
      ).toBeNull();
      await expect(tvPage.locator(".tv-status")).toContainText(
        "Direktansluten",
      );

      await tvPage.setViewportSize({ width: 1280, height: 720 });
      await expectNoHorizontalOverflow(tvPage);
      await tvPage.setViewportSize({ width: 320, height: 780 });
      await expectNoHorizontalOverflow(tvPage);
      await tvPage.setViewportSize({ width: 1920, height: 1080 });
    });

    await test.step("scrolls a single long event instead of clipping it", async () => {
      await mockPublicSnapshotNews(tvPage, (snapshot) => [
        {
          id: "long-single-e2e",
          revision: snapshot.party.revision,
          kind: "game",
          reason: "MycketInformation. ".repeat(10),
          createdAt: new Date().toISOString(),
          placements: [],
          changes: [],
        },
      ]);
      await reloadExpectParty(tvPage, partyName);
      const ticker = tvPage.getByRole("region", { name: "Börsnytt" });
      await expect(ticker.locator(".tv-ticker-static")).toHaveCount(0);
      await expect(ticker.locator(".tv-ticker-track")).toBeVisible();
      // One event scrolls once per loop: no repeated placeholder copies.
      await expect(
        ticker.locator(
          '.tv-ticker-group:not([aria-hidden="true"]) .tv-ticker-item',
        ),
      ).toHaveCount(1);
      await tvPage.unroute("**/snapshot/public");
      await reloadExpectParty(tvPage, partyName);
      await expectTickerStaticItems(tvPage, 1);
    });

    await test.step("follows the operating system reduced-motion setting without TV-only controls", async () => {
      await expect(
        tvPage.getByRole("button", { name: /^(Rörelse|Ljud) (på|av)$/ }),
      ).toHaveCount(0);
      await tvPage.emulateMedia({ reducedMotion: "reduce" });
      await expect(tvPage.locator("main.tv-board")).toHaveAttribute(
        "data-tv-motion",
        "off",
      );
      await expect(tvPage.locator(".tv-ticker-track")).toHaveCount(0);
      await expect(tvPage.locator(".tv-ticker-static")).toHaveCount(0);
      await expect(tvPage.locator(".tv-ticker-list")).toBeVisible();
      // The scrollable reduced-motion list stays keyboard reachable with
      // explicit list semantics.
      const tickerList = tvPage.locator(".tv-ticker-list");
      await expect(tickerList).toHaveAttribute("tabindex", "0");
      await expect(tickerList).toHaveAttribute("role", "list");
      await tickerList.focus();
      await expect(tickerList).toBeFocused();
      await expect(tickerList).toContainText("Handeln är öppen.");
      const quoteAnimation = await tvPage
        .locator(".tv-quote-value")
        .first()
        .evaluate((element) => getComputedStyle(element).animationName);
      expect(quoteAnimation).toBe("none");

      await tvPage.emulateMedia({ reducedMotion: "no-preference" });
      await expect(tvPage.locator("main.tv-board")).toHaveAttribute(
        "data-tv-motion",
        "on",
      );
      // Still one event: static strip, no scrolling loop and no list.
      await expect(tvPage.locator(".tv-ticker-track")).toHaveCount(0);
      await expectTickerStaticItems(tvPage, 1);
      await expect(tvPage.locator(".tv-ticker-list")).toHaveCount(0);
      await tvPage.reload();
      await expect(
        tvPage.getByRole("heading", { name: partyName }),
      ).toBeVisible();
      await expect(tvPage.locator("main.tv-board")).toHaveAttribute(
        "data-tv-motion",
        "on",
      );
      expect(
        await tvPage.evaluate(() =>
          localStorage.getItem("nyarsborsen.tv.preferences"),
        ),
      ).toBeNull();
      await expectNoHorizontalOverflow(tvPage);
    });

    await test.step("keeps reconnecting status visible when the snapshot connection fails", async () => {
      await tvPage.route("**/snapshot/public", (route) => route.abort());
      await tvPage.reload();
      await expect(tvPage.locator(".tv-status")).toContainText("Återansluter…");
      await tvPage.unroute("**/snapshot/public");
      await tvPage.reload();
      await expect(
        tvPage.getByRole("heading", { name: partyName }),
      ).toBeVisible();
      await expect(tvPage.locator(".tv-status")).toContainText(
        "Direktansluten",
      );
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

    await test.step("keeps ranked results bounded at 1280x720 and rotates pages with motion off", async () => {
      await tvPage.setViewportSize({ width: 1280, height: 720 });
      await tvPage.emulateMedia({ reducedMotion: "reduce" });

      await mockPublicSnapshotNews(tvPage, (snapshot) => {
        const company = snapshot.party.companies[0];
        if (!company) throw new Error("TV snapshot has no company.");
        const outcomes = [
          "first",
          "second",
          "third",
          "fourth",
          "fifth",
          "sixth",
          "seventh",
          "eighth",
          "ninth",
          "tenth",
        ] as const;
        return [
          {
            id: "ranked-result-e2e",
            revision: snapshot.party.revision,
            kind: "game",
            reason: "Resultat för Tiokampen",
            createdAt: new Date().toISOString(),
            placements: outcomes.map((outcome, index) => ({
              companyId: company.id,
              outcome,
              impactBps: 2_000 - index * 200,
              lastPlace: false,
              lastPlaceChoice: null,
            })),
            changes: [],
          },
          ...snapshot.news,
        ];
      });
      await reloadExpectParty(tvPage, partyName);
      await expect(tvPage.locator(".tv-ticker-list")).toContainText(
        "Tiondeplats",
      );
      await expectNoHorizontalOverflow(tvPage);
      const bounded = await tvPage.evaluate(() => {
        const list = document.querySelector<HTMLElement>(".tv-ticker-list");
        const ticker =
          document.querySelector<HTMLElement>(".tv-news.tv-ticker");
        if (!list || !ticker) return null;
        const tickerBox = ticker.getBoundingClientRect();
        return {
          overflowY: getComputedStyle(list).overflowY,
          listScrollHeight: list.scrollHeight,
          listClientHeight: list.clientHeight,
          tickerBottom: tickerBox.bottom,
          viewportHeight: window.innerHeight,
          documentScrollHeight: document.documentElement.scrollHeight,
        };
      });
      expect(bounded).not.toBeNull();
      expect(bounded?.overflowY).toBe("auto");
      expect(bounded?.listScrollHeight).toBeGreaterThan(
        bounded?.listClientHeight ?? 0,
      );
      expect(bounded?.tickerBottom ?? Infinity).toBeLessThanOrEqual(
        bounded?.viewportHeight ?? 0,
      );
      expect(bounded?.documentScrollHeight ?? Infinity).toBeLessThanOrEqual(
        bounded?.viewportHeight ?? 0,
      );

      await tvPage.unroute("**/snapshot/public");
      await tvPage.route("**/snapshot/public", async (route) => {
        const response = await route.fetch();
        const snapshot = (await response.json()) as PublicSnapshot;
        const company = snapshot.party.companies[0];
        if (!company) throw new Error("TV snapshot has no company.");
        snapshot.party.companies = [
          company,
          ...Array.from({ length: 10 }, (_, index) => ({
            ...company,
            id: `extra-company-${index + 2}`,
            name: `Bolag ${index + 2}`,
            ceoName: `Vd ${index + 2}`,
            quote: 10_000,
            initialQuote: 10_000,
            quoteRevision: 1,
          })),
        ];
        await route.fulfill({ response, json: snapshot });
      });
      await tvPage.clock.install();
      await tvPage.reload();
      await expect(
        tvPage.getByRole("heading", { name: partyName }),
      ).toBeVisible();
      await expect(tvPage.getByText("Sida 1 av 2")).toBeVisible();
      await expect(
        tvPage
          .locator(".tv-quote-table")
          .getByText("Flinga AB", { exact: true }),
      ).toBeVisible();
      await expect(
        tvPage
          .locator(".tv-quote-table")
          .getByText("Bolag 11", { exact: true }),
      ).toHaveCount(0);
      await expect(tvPage.locator(".tv-value-changed")).toHaveCount(0);

      await tvPage.clock.fastForward(12_000);
      await expect(tvPage.getByText("Sida 2 av 2")).toBeVisible();
      await expect(
        tvPage
          .locator(".tv-quote-table")
          .getByText("Bolag 11", { exact: true }),
      ).toBeVisible();
      await expect(tvPage.locator(".tv-value-changed")).toHaveCount(0);
      await expectNoHorizontalOverflow(tvPage);
      await tvPage.unroute("**/snapshot/public");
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
          reducedPage.getByRole("button", { name: /^(Rörelse|Ljud) (på|av)$/ }),
        ).toHaveCount(0);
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

    await test.step("draws history charts with the system color in forced-colors mode", async () => {
      const forcedContext = await browser.newContext({
        viewport: { width: 1280, height: 720 },
        forcedColors: "active",
      });
      await forcedContext.addInitScript(() => {
        const original = CanvasRenderingContext2D.prototype.stroke;
        const target = window as unknown as { __tvStrokes?: string[] };
        target.__tvStrokes = [];
        CanvasRenderingContext2D.prototype.stroke = function (
          this: CanvasRenderingContext2D,
          ...args: unknown[]
        ) {
          target.__tvStrokes?.push(String(this.strokeStyle));
          return (original as (...input: unknown[]) => void).apply(this, args);
        };
      });
      const forcedPage = await forcedContext.newPage();
      try {
        await openPage(forcedPage, tvHref);
        await expect(
          forcedPage.getByRole("img", { name: /Kurshistorik för/ }),
        ).toBeVisible();
        const drawing = await forcedPage.evaluate(() => {
          const canvas = document.querySelector<HTMLCanvasElement>("canvas");
          const computedColor = canvas ? getComputedStyle(canvas).color : "";
          const context = canvas?.getContext("2d");
          let normalizedColor = computedColor;
          if (context) {
            context.strokeStyle = computedColor;
            normalizedColor = String(context.strokeStyle);
          }
          return {
            strokes:
              (window as unknown as { __tvStrokes?: string[] }).__tvStrokes ??
              [],
            computedColor,
            normalizedColor,
          };
        });
        expect(drawing.computedColor).not.toBe("");
        expect(drawing.strokes).toContain(drawing.normalizedColor);
        expect(drawing.strokes).not.toContain("#65d6ad");
      } finally {
        await forcedContext.close();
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
