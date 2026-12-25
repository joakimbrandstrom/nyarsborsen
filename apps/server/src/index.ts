import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";

const development = process.argv.includes("--dev");
const webRoot = fileURLToPath(new URL("../../web/dist/", import.meta.url));
const app = createApp(development ? undefined : webRoot);

try {
  const address = await app.listen({
    host: process.env.HOST ?? "127.0.0.1",
    port: Number(process.env.PORT ?? (development ? 3001 : 3000)),
  });
  console.log(`Nyårsbörsen server listening at ${address}`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
