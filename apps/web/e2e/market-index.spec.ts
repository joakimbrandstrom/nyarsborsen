import { expect, test } from "@playwright/test";
import type { PublicSnapshot } from "@nyarsborsen/shared/live";
import type { LobbyHost, LobbyPlayer } from "@nyarsborsen/shared/lobby";
import {
  api,
  expectNoHorizontalOverflow,
  getHostSecret,
  openPage,
  startTestServer,
  stopTestServer,
} from "./test-server.js";

test.beforeAll(async () => {
  await startTestServer("market-index.sqlite");
});

test.afterAll(async () => {
  await stopTestServer();
});

test("TV shows NYÅRS10 through lobby, halt, committed change, closure, reconnect and a fresh new game", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const created = await api<LobbyHost & { token: string }>("/api/parties", {
    body: { name: "Indexens repetition", hostSecret: getHostSecret() },
  });
  const partyId = created.party.id;
  const base = `/api/parties/${partyId}`;
  const join = (name: string, companyName: string) =>
    api<LobbyPlayer & { token: string }>("/api/parties/join", {
      body: { joinCode: created.party.joinCode, name, companyName },
    });
  const first = await join("Snöflingan", "Flinga AB");
  await join("Norrskenet", "Midnatt AB");

  const tvContext = await browser.newContext({
    viewport: { width: 1366, height: 768 },
  });
  const tvPage = await tvContext.newPage();
  try {
    await openPage(tvPage, `/tv?party=${partyId}`);
    await expect(
      tvPage.getByRole("heading", { name: "Indexens repetition" }),
    ).toBeVisible();
    await expect(tvPage.locator(".tv-status")).toContainText(
      "Inväntar börsöppning",
    );
    await expect(tvPage.locator(".tv-index")).toHaveCount(0);

    await api(`${base}/market/status`, {
      token: created.token,
      body: { state: "open", idempotencyKey: "index-e2e-open" },
    });
    await expect(tvPage.locator(".tv-status")).toContainText(
      "Handeln är öppen",
    );
    await expect(tvPage.locator(".tv-index-name")).toHaveText("NYÅRS10");
    await expect(tvPage.locator(".tv-index-value")).toHaveText("100,00");
    await expect(tvPage.locator(".tv-index .tv-move")).toContainText("0,00");
    await expect(tvPage.locator(".tv-index-trend")).toHaveAttribute(
      "aria-label",
      "Trend för NYÅRS10: 1 registrerad punkt",
    );
    await expectNoHorizontalOverflow(tvPage);

    await api(`${base}/market/status`, {
      token: created.token,
      body: { state: "halted", idempotencyKey: "index-e2e-halt" },
    });
    await expect(tvPage.locator(".tv-status")).toContainText(
      "Handeln är pausad",
    );
    await expect(tvPage.locator(".tv-index-value")).toHaveText("100,00");

    const companyId = first.player.company.id;
    const preview = await api<{ revision: number }>(
      `${base}/market/corrections/preview`,
      {
        token: created.token,
        body: {
          reason: "E2E-indexrörelse",
          changes: [{ companyId, impactBps: 1000 }],
        },
      },
    );
    await api(`${base}/market/corrections/settle`, {
      token: created.token,
      body: {
        reason: "E2E-indexrörelse",
        changes: [{ companyId, impactBps: 1000 }],
        expectedRevision: preview.revision,
        idempotencyKey: "index-e2e-correction",
      },
    });
    await expect(tvPage.locator(".tv-index-value")).toHaveText("105,00");
    await expect(tvPage.locator(".tv-index .tv-move")).toContainText("+5,00");
    await expect(tvPage.locator(".tv-index-trend")).toHaveAttribute(
      "aria-label",
      "Trend för NYÅRS10: 2 registrerade punkter",
    );
    await expectNoHorizontalOverflow(tvPage);

    await tvPage.route("**/events", (route) => route.abort());
    await tvPage.reload();
    await expect(
      tvPage.getByRole("heading", { name: "Indexens repetition" }),
    ).toBeVisible();
    await expect(tvPage.locator(".tv-status")).toContainText(
      /Återansluter…|Ingen anslutning/,
    );
    await expect(tvPage.locator(".tv-index-value")).toHaveText("105,00");
    await tvPage.unroute("**/events");

    await tvPage.reload();
    await expect(tvPage.locator(".tv-status")).toContainText("Direktansluten");
    const beforeClose = await api<PublicSnapshot>(`${base}/snapshot/public`);
    expect(beforeClose.marketIndex?.value).toBe(105);
    await api(`${base}/market/close`, {
      token: created.token,
      body: {
        expectedRevision: beforeClose.party.revision,
        idempotencyKey: "index-e2e-close",
      },
    });
    await expect(
      tvPage.getByRole("heading", { name: "Prisceremoni" }),
    ).toBeVisible();
    await expect(tvPage.locator(".tv-index-value")).toHaveText("105,00");

    const closed = await api<PublicSnapshot>(`${base}/snapshot/public`);
    const restarted = await api<LobbyHost & { token: string }>(
      `${base}/restart`,
      {
        token: created.token,
        body: {
          expectedRevision: closed.party.revision,
          idempotencyKey: "index-e2e-restart",
        },
      },
    );
    const nextBase = `/api/parties/${restarted.party.id}`;
    await api<LobbyPlayer & { token: string }>("/api/parties/join", {
      body: {
        joinCode: restarted.party.joinCode,
        name: "Ny Deltagare",
        companyName: "Nya Bolaget AB",
      },
    });
    await openPage(tvPage, `/tv?party=${restarted.party.id}`);
    await expect(tvPage.locator(".tv-index")).toHaveCount(0);
    await api(`${nextBase}/market/status`, {
      token: restarted.token,
      body: { state: "open", idempotencyKey: "index-e2e-next-open" },
    });
    await expect(tvPage.locator(".tv-index-value")).toHaveText("100,00");
    await expect(tvPage.locator(".tv-index .tv-move")).toContainText("0,00");
    const oldSnapshot = await api<PublicSnapshot>(`${base}/snapshot/public`);
    expect(oldSnapshot.marketIndex?.value).toBe(105);
  } finally {
    await tvContext.close();
  }
});
