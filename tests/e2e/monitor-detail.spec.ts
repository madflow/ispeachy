import { expect, test } from "./fixtures";
import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import { nodeStore } from "../../packages/db/src/node";
import { checkBuckets, monitors } from "../../packages/db/src/schema";

test("opening an observed monitor renders chart and dialog primitives without hook errors", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && /hook|dispatcher|useContext/i.test(message.text()))
      errors.push(message.text());
  });
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  const created = await page.request.post("/api/v1/monitors", {
    headers: { origin: new URL(page.url()).origin },
    data: { name: "Chart regression monitor", url: "https://example.com/health" },
  });
  expect(created.ok()).toBe(true);
  const { id } = (await created.json()) as { id: string };
  const store = nodeStore(resolve("data/e2e.sqlite"));
  try {
    const minute = Math.floor(Date.now() / 60000) * 60000;
    const buckets = new Map<number, Record<string, unknown>>();
    for (let i = 2; i > 0; i--) {
      const at = minute - i * 60000,
        hour = Math.floor(at / 3600000) * 3600000;
      const samples = buckets.get(hour) ?? {};
      samples[at] = { s: "up", d: 60, ms: 20 + i * 5 };
      buckets.set(hour, samples);
    }
    for (const [hour, samples] of buckets)
      await store.db.insert(checkBuckets).values({ monitorId: id, hour, samples }).run();
    await store.db
      .update(monitors)
      .set({ status: "up", lastChecked: minute - 60000, latency: 25, message: "OK" })
      .where(eq(monitors.id, id))
      .run();
  } finally {
    store.sqlite.close();
  }
  await page.reload();
  await page.getByRole("link", { name: /Chart regression monitor HTTP/ }).click();
  await expect(
    page.getByRole("heading", { name: "Chart regression monitor", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".recharts-wrapper")).toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("alertdialog")).not.toBeVisible();
  await expect(page.locator(".recharts-wrapper")).toBeVisible();
  expect(errors).toEqual([]);
});
