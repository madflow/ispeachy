import { defineConfig } from "@playwright/test";
import { resolve } from "node:path";
const port = Number(process.env.PLAYWRIGHT_PORT ?? 3000);
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error("Invalid PLAYWRIGHT_PORT");
const baseURL = `http://localhost:${port}`;
export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/e2e/setup.ts",
  workers: 1,
  use: { baseURL, trace: "retain-on-failure" },
  webServer: {
    command: `pnpm --filter @ispeachy/web dev --host 127.0.0.1 --port ${port}`,
    url: baseURL,
    reuseExistingServer: false,
    env: {
      ISPEACHY_VITE_CACHE_DIR: resolve(`apps/web/node_modules/.vite/playwright-${port}`),
      DATABASE_PATH: resolve("data/e2e.sqlite"),
      ADMIN_EMAIL: "admin@example.com",
      BETTER_AUTH_URL: baseURL,
      BETTER_AUTH_SECRET: "e2e-auth-secret-at-least-thirty-two-characters",
      ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    },
  },
  reporter: "list",
});
