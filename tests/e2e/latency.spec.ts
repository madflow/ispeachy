import { test, expect } from "./fixtures";

test("fractional monitor latency stays clear of the Pause button", async ({ page }) => {
  await page.route("**/api/v1/monitors", (route) => {
    if (route.request().method() !== "GET") return route.continue();
    return route.fulfill({
      json: {
        items: [
          {
            id: "latency-regression",
            name: "CP",
            type: "tcp",
            status: "up",
            paused: false,
            latency: 29.49699999999575,
            interval: 60,
            history: [],
          },
        ],
      },
    });
  });
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  const latency = page.getByText("29.5ms", { exact: true });
  const pause = page.getByRole("button", { name: "Pause", exact: true });
  for (const width of [1314, 768, 640]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(latency).toBeVisible();
    await expect(pause).toBeVisible();
    const bounds = await latency.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const rect = range.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    });
    const button = (await pause.boundingBox())!;
    expect(
      bounds.right <= button.x ||
        bounds.bottom <= button.y ||
        bounds.top >= button.y + button.height,
    ).toBe(true);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(latency).not.toBeVisible();
  await expect(pause).toBeVisible();
  await expect(page.getByText("29.49699999999575", { exact: false })).not.toBeVisible();
});
