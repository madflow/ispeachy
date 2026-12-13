import { expect, test } from "./fixtures";

test("root URL stays unchanged and login is centered on desktop and mobile", async ({ page }) => {
  for (const path of ["/", "/notifications"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
    await expect(page).toHaveURL(new URL(path, page.url()).href);
    for (const viewport of [
      { width: 1280, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      const card = page.getByRole("main").locator('[data-slot="card"]');
      await expect
        .poll(async () => {
          const box = await card.boundingBox();
          return box ? Math.abs(box.x + box.width / 2 - viewport.width / 2) : Infinity;
        })
        .toBeLessThan(2);
      await expect
        .poll(async () => {
          const box = await card.boundingBox();
          return box ? Math.abs(box.y + box.height / 2 - viewport.height / 2) : Infinity;
        })
        .toBeLessThan(2);
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  await expect(page).toHaveURL(new URL("/", page.url()).href);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  await expect(page).toHaveURL(new URL("/", page.url()).href);
});

test("dashboard routes support deep links, reloads, history, and missing monitors", async ({
  page,
}) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  for (const [name, path] of [
    ["Monitors", "/monitors"],
    ["Incidents", "/incidents"],
    ["Notifications", "/notifications"],
    ["Status pages", "/status-pages"],
    ["Agents", "/agents"],
    ["Maintenance", "/maintenance"],
    ["Settings", "/settings"],
  ]) {
    await navigation.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(path + "$"));
    await expect(navigation.getByRole("link", { name, exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  }
  await page.reload();
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/maintenance$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/settings$/);

  const created = await page.request.post("/api/v1/monitors", {
    headers: { origin: new URL(page.url()).origin },
    data: { name: "Deep linked monitor", url: "https://example.com" },
  });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  await navigation.getByRole("link", { name: "Monitors", exact: true }).click();
  const monitorLink = page.getByRole("link", { name: /Deep linked monitor HTTP/ });
  await expect(monitorLink).toHaveAttribute("href", "/monitors/" + id);
  await monitorLink.click();
  await expect(page).toHaveURL(new RegExp("/monitors/" + id + "$"));
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Deep linked monitor", exact: true }),
  ).toBeVisible();
  await expect(navigation.getByRole("link", { name: "Monitors", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.getByRole("button", { name: "← All monitors", exact: true }).click();
  await expect(page).toHaveURL(/\/monitors$/);
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "Deep linked monitor", exact: true }),
  ).toBeVisible();

  await page.goto("/monitors/00000000-0000-4000-8000-000000000000");
  await expect(page.getByRole("link", { name: "Back to monitors", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Back to monitors", exact: true }).click();
  await expect(page).toHaveURL(/\/monitors$/);
  await page.request.delete("/api/v1/monitors/" + id, {
    headers: { origin: new URL(page.url()).origin },
  });

  await page.goto("/settings");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expect(page).toHaveURL(/\/settings$/);
});
