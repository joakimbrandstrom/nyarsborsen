import { expect, test } from "@playwright/test";
import {
  api,
  expectNoHorizontalOverflow,
  getHostSecret,
  getServerUrl,
  openPage,
  startTestServer,
  stopTestServer,
} from "./test-server.js";

test.beforeAll(async () => {
  await startTestServer("reporter.sqlite");
});

test.afterAll(async () => {
  await stopTestServer();
});

test("host controls the reporter and TV shows a dismissible grounded no-LLM overlay", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const hostContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const tvContext = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    reducedMotion: "reduce",
  });
  const hostPage = await hostContext.newPage();
  const tvPage = await tvContext.newPage();
  try {
    await openPage(hostPage, "/host");
    await hostPage.getByLabel("Sällskapets namn").fill("Reporterrepetition");
    await hostPage.getByLabel("Värdlösenord").fill(getHostSecret());
    await hostPage.getByRole("button", { name: "Skapa sällskap" }).click();
    await expect(
      hostPage.getByRole("heading", { name: "Deltagare" }),
    ).toBeVisible();
    await expect(hostPage.getByText("Direktansluten")).toBeVisible();

    const partyId = new URL(hostPage.url()).searchParams.get("party");
    if (!partyId) throw new Error("Host view has no party id.");
    const joinCode = (await hostPage.locator(".join-code").innerText()).trim();
    const hostLink = await hostPage
      .getByRole("link", { name: "Öppna sällskapets börstavla" })
      .getAttribute("href");
    if (!hostLink) throw new Error("Host view has no TV link.");

    for (const [name, companyName] of [
      ["Frostvaktaren", "Frostbolaget AB"],
      ["Vinterljuset", "Vinterljus AB"],
    ] as const) {
      await api("/api/parties/join", {
        body: { joinCode, name, companyName },
      });
    }
    const hostSession = await api<{ token: string }>(
      "/api/parties/host-session",
      { body: { joinCode, hostSecret: getHostSecret() } },
    );
    const base = `/api/parties/${partyId}`;
    await api(`${base}/market/status`, {
      token: hostSession.token,
      body: {
        state: "open",
        idempotencyKey: "e2e-open",
      },
    });
    const publicResponse = await fetch(
      new URL(`${base}/snapshot/public`, getServerUrl()),
    );
    expect(publicResponse.ok).toBe(true);
    const publicSnapshot = (await publicResponse.json()) as {
      party: { companies: { id: string; name: string }[] };
    };
    const company = publicSnapshot.party.companies.find(
      ({ name }) => name === "Frostbolaget AB",
    );
    if (!company) throw new Error("Seeded company was not found.");
    await api(`${base}/market/status`, {
      token: hostSession.token,
      body: {
        state: "halted",
        idempotencyKey: "e2e-halt",
      },
    });
    const preview = await api<{ revision: number }>(
      `${base}/market/corrections/preview`,
      {
        token: hostSession.token,
        body: {
          reason: "E2E-kursrörelse",
          changes: [{ companyId: company.id, impactBps: 1000 }],
        },
      },
    );
    await api(`${base}/market/corrections/settle`, {
      token: hostSession.token,
      body: {
        reason: "E2E-kursrörelse",
        changes: [{ companyId: company.id, impactBps: 1000 }],
        expectedRevision: preview.revision,
        idempotencyKey: "e2e-correction",
      },
    });
    await api(`${base}/market/status`, {
      token: hostSession.token,
      body: {
        state: "open",
        idempotencyKey: "e2e-reopen",
      },
    });

    await openPage(tvPage, hostLink);
    await expect(
      tvPage.getByRole("heading", { name: "Reporterrepetition" }),
    ).toBeVisible();

    const reporterPanel = hostPage
      .locator("section.host-control-panel")
      .filter({ hasText: "Reporterinställningar" });
    await expect(
      reporterPanel.getByText("Ingen AI-modell är konfigurerad", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(
      reporterPanel.getByText("Börsreportern är avstängd."),
    ).toBeVisible();
    await expect(
      tvPage.getByRole("region", { name: "Börsreportern" }),
    ).toHaveCount(0);
    await expect(
      reporterPanel.getByLabel("Visningstid (sekunder)"),
    ).toHaveValue("20");

    await reporterPanel.getByLabel("Aktivera börsreportern").check();
    await reporterPanel.getByLabel("Kortaste intervall (minuter)").fill("1");
    await reporterPanel.getByLabel("Längsta intervall (minuter)").fill("2");
    await reporterPanel.getByLabel("Visningstid (sekunder)").fill("25");
    await reporterPanel
      .getByRole("button", { name: "Spara reporterinställningar" })
      .click();
    await expect(
      reporterPanel.getByText("Reporterinställningarna sparades."),
    ).toBeVisible();
    await expect(
      reporterPanel.getByLabel("Kortaste intervall (minuter)"),
    ).toHaveValue("1");
    await expect(
      reporterPanel.getByLabel("Visningstid (sekunder)"),
    ).toHaveValue("25");
    await expect(
      reporterPanel.getByRole("button", { name: "Skicka rapport nu" }),
    ).toBeEnabled();

    await reporterPanel
      .getByRole("button", { name: "Skicka rapport nu" })
      .click();
    await expect(
      reporterPanel.getByText("En ny rapport skickades till börstavlan."),
    ).toBeVisible();

    const overlay = tvPage.getByRole("region", { name: "Börsreportern" });
    await expect(overlay).toBeVisible();
    await expect(overlay.getByRole("heading")).toContainText("Frostbolaget AB");
    await expect(overlay.locator(".reporter-report")).toContainText(
      "Frostbolaget AB",
    );
    await expect(overlay.locator(".reporter-changes")).toContainText(
      "Frostbolaget AB",
    );
    await expect(overlay.locator(".reporter-move")).toContainText("%");
    const animationName = await overlay.evaluate(
      (element) => getComputedStyle(element).animationName,
    );
    expect(animationName).toBe("none");
    const box = await overlay.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(300);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(1280);
    await expectNoHorizontalOverflow(tvPage);

    await overlay
      .getByRole("button", { name: "Dölj börsreporterns rapport" })
      .click();
    await expect(overlay).toHaveCount(0);

    await expect(
      reporterPanel.getByRole("button", { name: "Dölj aktuell rapport" }),
    ).toBeVisible();
    await reporterPanel
      .getByRole("button", { name: "Dölj aktuell rapport" })
      .click();
    await expect(
      reporterPanel.getByText("Rapporten döljs nu på börstavlan."),
    ).toBeVisible();
    await expect(
      reporterPanel.getByRole("button", { name: "Dölj aktuell rapport" }),
    ).toHaveCount(0);
    await expect(reporterPanel.locator(".host-records")).toContainText(
      "· Dold",
    );
    await expect(overlay).toHaveCount(0);
  } finally {
    await hostContext.close();
    await tvContext.close();
  }
});

test("closed market shows the closing crawl before the final ceremony", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const hostContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const tvContext = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
  });
  const hostPage = await hostContext.newPage();
  const tvPage = await tvContext.newPage();
  try {
    await openPage(hostPage, "/host");
    await hostPage.getByLabel("Sällskapets namn").fill("Slutrapportbörsen");
    await hostPage.getByLabel("Värdlösenord").fill(getHostSecret());
    await hostPage.getByRole("button", { name: "Skapa sällskap" }).click();
    await expect(
      hostPage.getByRole("heading", { name: "Deltagare" }),
    ).toBeVisible();

    const partyId = new URL(hostPage.url()).searchParams.get("party");
    if (!partyId) throw new Error("Host view has no party id.");
    const joinCode = (await hostPage.locator(".join-code").innerText()).trim();
    const hostLink = await hostPage
      .getByRole("link", { name: "Öppna sällskapets börstavla" })
      .getAttribute("href");
    if (!hostLink) throw new Error("Host view has no TV link.");
    for (const [name, companyName] of [
      ["Frostvaktaren", "Frostbolaget AB"],
      ["Vinterljuset", "Vinterljus AB"],
    ] as const) {
      await api("/api/parties/join", {
        body: { joinCode, name, companyName },
      });
    }
    const hostSession = await api<{ token: string }>(
      "/api/parties/host-session",
      { body: { joinCode, hostSecret: getHostSecret() } },
    );
    const base = `/api/parties/${partyId}`;
    await api(`${base}/market/status`, {
      token: hostSession.token,
      body: { state: "open", idempotencyKey: "closing-open" },
    });
    await api(`${base}/market/status`, {
      token: hostSession.token,
      body: { state: "halted", idempotencyKey: "closing-halt" },
    });
    const publicSnapshot = await api<{
      party: {
        revision: number;
        companies: { id: string; name: string }[];
      };
    }>(`${base}/snapshot/public`);
    const company = publicSnapshot.party.companies.find(
      ({ name }) => name === "Frostbolaget AB",
    );
    if (!company) throw new Error("Seeded company was not found.");
    const preview = await api<{ revision: number }>(
      `${base}/market/corrections/preview`,
      {
        token: hostSession.token,
        body: {
          reason: "Kvällens sista kursrörelse",
          changes: [{ companyId: company.id, impactBps: 1000 }],
        },
      },
    );
    await api(`${base}/market/corrections/settle`, {
      token: hostSession.token,
      body: {
        reason: "Kvällens sista kursrörelse",
        changes: [{ companyId: company.id, impactBps: 1000 }],
        expectedRevision: preview.revision,
        idempotencyKey: "closing-correction",
      },
    });
    await api(`${base}/reporter/settings`, {
      token: hostSession.token,
      body: {
        enabled: true,
        quiet: false,
        minIntervalSeconds: 30,
        maxIntervalSeconds: 60,
        displaySeconds: 4,
      },
    });

    await openPage(tvPage, hostLink);
    await expect(
      tvPage.getByRole("heading", { name: "Slutrapportbörsen" }),
    ).toBeVisible();
    await expect(
      tvPage.getByRole("region", { name: "Slutrapport från Nyårsbörsen" }),
    ).toHaveCount(0);

    const beforeClose = await api<{ party: { revision: number } }>(
      `${base}/snapshot/public`,
    );
    await api(`${base}/market/close`, {
      token: hostSession.token,
      body: {
        expectedRevision: beforeClose.party.revision,
        idempotencyKey: "closing-close-market",
      },
    });

    const crawl = tvPage.getByRole("region", {
      name: "Slutrapport från Nyårsbörsen",
    });
    await expect(crawl).toBeVisible();
    await expect(crawl).toContainText("Slutrapport från Nyårsbörsen");
    await expect(crawl).toContainText("Frostbolaget AB");
    await expect(tvPage.locator(".tv-ceremony")).toHaveCount(0);
    await expect(
      tvPage.getByRole("heading", { name: "Prisceremoni" }),
    ).toHaveCount(0);
    expect(
      await crawl
        .locator(".closing-crawl-plane")
        .evaluate((element) => getComputedStyle(element).animationName),
    ).toBe("closing-crawl-scroll");
    await expectNoHorizontalOverflow(tvPage);

    await expect(
      tvPage.getByRole("heading", { name: "Prisceremoni" }),
    ).toBeVisible({ timeout: 12_000 });
    await expect(crawl).toHaveCount(0);
    await expect(
      tvPage.locator(".tv-final-standings .tv-ranking li"),
    ).toHaveCount(2);
  } finally {
    await hostContext.close();
    await tvContext.close();
  }
});
