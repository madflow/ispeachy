import { test, expect } from "./fixtures";

test.use({ trace: "off", screenshot: "off", video: "off" });

test("device appearance, keyboard overrides, first paint and cross-tab preferences", async ({
  page,
  context,
}) => {
  const warnings: string[] = [];
  page.on("console", (message) => {
    if (/hydration|hydrated|did not match/i.test(message.text())) warnings.push(message.text());
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const html = page.locator("html");
  const theme = page.getByRole("combobox", { name: "Theme", exact: true });
  await expect(theme).toContainText("System");
  await expect(html).toHaveCSS("color-scheme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(html).toHaveCSS("color-scheme", "light");
  const email = page.getByLabel("Email", { exact: true });
  await email.fill("admin@example.com");
  await theme.press("Enter");
  await expect(page.getByRole("option", { name: "Dark" })).toBeVisible();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(theme).toContainText("Dark");
  await expect(email).toHaveValue("admin@example.com");
  await expect(html).toHaveCSS("color-scheme", "dark");

  // Capture the root when the parser creates the body, before hydration can fix a wrong theme.
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (!document.body) return;
      observer.disconnect();
      performance.mark(
        document.documentElement.classList.contains("dark") ? "initial-dark" : "initial-light",
      );
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  await expect(theme).toContainText("Dark");
  expect(await page.evaluate(() => performance.getEntriesByName("initial-dark").length)).toBe(1);
  await email.fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  await expect(theme).toContainText("Dark");
  const visitor = await context.newPage();
  await visitor.emulateMedia({ colorScheme: "dark" });
  await visitor.route("**/api/public/status/theme-test", (route) =>
    route.fulfill({
      json: {
        title: "Status",
        description: "",
        incident: null,
        monitors: [],
      },
    }),
  );
  await visitor.goto("/status/theme-test");
  const banner = visitor.getByText("All systems operational");
  await expect(banner).toBeVisible();
  const contrast = () =>
    banner.evaluate((el) => {
      // Let the browser convert the palette's OKLCH colors to sRGB.
      const ctx = document.createElement("canvas").getContext("2d")!;
      function luminance(color: string) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, (byte) => {
          const c = byte / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      const style = getComputedStyle(el);
      return (luminance(style.color) + 0.05) / (luminance(style.backgroundColor) + 0.05);
    });
  expect(await contrast()).toBeGreaterThanOrEqual(4.5);
  await theme.click();
  await page.getByRole("option", { name: "Light", exact: true }).click();
  await expect(visitor.locator("html")).toHaveCSS("color-scheme", "light");
  expect(1 / (await contrast())).toBeGreaterThanOrEqual(4.5);
  await visitor.setViewportSize({ width: 320, height: 680 });
  await visitor.getByRole("combobox", { name: "Language / Sprache" }).click();
  await visitor.getByRole("option", { name: "Deutsch" }).click();
  const design = visitor.getByRole("combobox", { name: "Design" });
  await expect(design).toContainText("Hell");
  await design.click();
  await expect(visitor.getByRole("option", { name: "Dunkel" })).toBeVisible();
  await visitor.getByRole("option", { name: "System" }).click();
  await expect(visitor.locator("html")).toHaveCSS("color-scheme", "dark");
  await expect(page.getByRole("combobox", { name: "Design" })).toContainText("System");
  await expect(html).toHaveCSS("color-scheme", "light");
  expect(
    await visitor.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  expect(warnings).toEqual([]);
});
