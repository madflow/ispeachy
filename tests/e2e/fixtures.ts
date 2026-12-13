import { test as base, expect } from "@playwright/test";
import { resolve } from "node:path";
import { nodeStore } from "../../packages/db/src/node";

// Each browser scenario gets its own login-rate-limit budget in the dedicated
// E2E database. Production limits stay enabled and unchanged.
export const test = base.extend<{ resetRateLimits: void }>({
  resetRateLimits: [
    async ({ baseURL }, use) => {
      if (!baseURL) throw new Error("E2E baseURL is required");
      const store = nodeStore(resolve("data/e2e.sqlite"));
      try {
        store.sqlite.exec("DELETE FROM rate_limit");
      } finally {
        store.sqlite.close();
      }
      await use();
    },
    { auto: true },
  ],
});
export { expect };
