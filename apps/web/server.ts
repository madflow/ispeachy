import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { pathToFileURL, fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { startBackgroundJobs } from "./src/backend/background.ts";
const appRoot = fileURLToPath(new URL(".", import.meta.url));
const server = await import(pathToFileURL(resolve(appRoot, "dist/server/server.js")).href);
const app = new Hono();
app.use("/assets/*", serveStatic({ root: resolve(appRoot, "dist/client") }));
app.use("/docs/*", serveStatic({ root: resolve(appRoot, "dist/client") }));
app.all("*", (c) => server.default.fetch(c.req.raw));
const instance = serve({
  fetch: app.fetch,
  port: Number(process.env.PORT) || 3000,
  hostname: "0.0.0.0",
});
const stopJobs = startBackgroundJobs(
  async (cron) => {
    const tasks: Promise<unknown>[] = [];
    server.default.scheduled({ cron }, null, {
      waitUntil: (task: Promise<unknown>) => tasks.push(task),
    });
    await Promise.all(tasks);
  },
  {
    onError: (cron) =>
      console.error("[jobs] " + cron + " failed; check database and runtime configuration."),
  },
);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    instance.close();
    void stopJobs();
  });
console.log("Ispeachy listening on port", Number(process.env.PORT) || 3000);
