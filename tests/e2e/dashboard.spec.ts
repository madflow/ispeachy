import { test, expect } from "./fixtures";
test("administrator manages monitors and publishes a private-data-safe status page", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/theme/);
  await expect(page.locator("body")).toHaveCSS("font-family", /Figtree Variable/);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toHaveCSS(
    "cursor",
    "pointer",
  );
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toHaveCSS(
    "border-top-left-radius",
    "0px",
  );
  expect(
    await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--primary").trim(),
    ),
  ).toBe("oklch(0.205 0 0)");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  const summaryCard = page.locator('[data-slot="card"]').filter({
    has: page.getByText("Total monitors", { exact: true }),
  });
  await expect(summaryCard).toHaveCSS("padding-top", "0px");
  await expect(summaryCard).toHaveCSS("padding-bottom", "0px");
  await expect(summaryCard.locator('[data-slot="card-content"]')).toHaveCSS("padding-top", "20px");
  const monitorList = page.locator('[data-slot="card"]').filter({
    has: page.getByRole("heading", { name: /Your monitors/ }),
  });
  await expect(monitorList).toHaveCSS("padding-top", "0px");
  await expect(monitorList).toHaveCSS("padding-bottom", "0px");
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByLabel("Name", { exact: true }).fill("Main website");
  await page.getByLabel("URL", { exact: true }).fill("https://example.com/health");
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(page.getByRole("link", { name: /Main website HTTP/ })).toBeVisible();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(page.getByRole("button", { name: "Add monitor", exact: true })).toBeFocused();
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  await page.getByRole("button", { name: "Add channel", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Operations");
  await page.getByRole("combobox", { name: "Provider", exact: true }).click();
  await page.getByRole("option", { name: "ntfy", exact: true }).click();
  await page.getByLabel("Endpoint URL", { exact: true }).fill("https://ntfy.sh/ispeachy-test");
  await page.getByRole("button", { name: "Save channel", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Operations", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Status pages", exact: true }).click();
  await page.getByRole("button", { name: "Create status page", exact: true }).click();
  await page.getByLabel("Title", { exact: true }).fill("Our services");
  await page.getByLabel("Slug", { exact: true }).fill("services");
  await page.getByLabel("Description", { exact: true }).fill("Current service availability");
  await page.getByRole("checkbox", { name: "Main website", exact: true }).check();
  await page.getByRole("checkbox", { name: "Publish immediately", exact: true }).check();
  await page.getByRole("button", { name: "Create page", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Our services", exact: true })).toBeVisible();
  await page.goto("/status/services");
  await expect(page.getByRole("heading", { name: "Our services", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Main website", exact: true })).toBeVisible();
  await expect(page.getByText("https://example.com/health")).not.toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("heading", { name: "Our services", exact: true })).toBeVisible();
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle Sidebar", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Sidebar", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
});
test("disabled signup and email routes are unavailable", async ({ request }) => {
  for (const path of ["sign-up/email", "request-password-reset", "email-otp/send-verification-otp"])
    expect((await request.post("/api/auth/" + path, { data: {} })).status()).toBe(404);
});
