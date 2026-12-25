import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

describe("HTTP entry points", () => {
  it("reports health in API-only mode", async () => {
    const app = createApp();
    try {
      const response = await app.inject("/health");
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: "ok" });
    } finally {
      await app.close();
    }
  });

  it("serves the shell and static assets without masking unknown API routes", async () => {
    const webRoot = await mkdtemp(join(tmpdir(), "nyarsborsen-web-"));
    const app = createApp(webRoot);
    try {
      await writeFile(join(webRoot, "index.html"), '<html lang="sv"></html>');
      await writeFile(join(webRoot, "style.css"), "body {}");
      for (const path of ["/", "/tv", "/play", "/host"]) {
        const response = await app.inject(path);
        expect(response.statusCode).toBe(200);
        expect(response.body).toContain('lang="sv"');
      }
      expect((await app.inject("/style.css")).body).toBe("body {}");
      expect((await app.inject("/api/missing")).statusCode).toBe(404);
    } finally {
      await app.close();
      await rm(webRoot, { recursive: true, force: true });
    }
  });
});
