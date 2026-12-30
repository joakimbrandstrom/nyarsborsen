import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { openDatabase } from "./db/database.js";
import { readRateLimitConfig } from "./lobby/rate-limit.js";
import { readReporterLlmConfig } from "./reporter/config.js";

const development = process.argv.includes("--dev");
const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
const webRoot = resolve(repositoryRoot, "apps/web/dist");
const databasePath = resolve(
  repositoryRoot,
  process.env.DB_PATH || "data/nyarsborsen.sqlite",
);

async function start() {
  const rateLimitConfig = readRateLimitConfig();
  const reporterLlm = readReporterLlmConfig();
  const database = openDatabase(databasePath);
  const app = createApp(
    development ? undefined : webRoot,
    database,
    {
      hostSecret: process.env.HOST_SECRET,
      publicBaseUrl:
        process.env.PUBLIC_BASE_URL ??
        `http://127.0.0.1:${development ? 5173 : (process.env.PORT ?? "3000")}`,
    },
    rateLimitConfig,
    reporterLlm ? { llm: reporterLlm } : undefined,
  );

  try {
    const address = await app.listen({
      host: process.env.HOST ?? "127.0.0.1",
      port: Number(process.env.PORT ?? (development ? 3001 : 3000)),
    });
    console.log(`Nyårsbörsen server listening at ${address}`);
  } catch (error) {
    await app.close();
    throw error;
  }

  let closing: Promise<void> | undefined;
  const shutdown = () => {
    closing ??= app.close().catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

try {
  await start();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
