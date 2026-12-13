import { expect, test } from "./fixtures";

test("registry sidebar supports desktop collapse, shortcuts, and mobile navigation", async ({
  page,
}) => {
  const componentErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && message.text().includes("Base UI"))
      componentErrors.push(message.text());
  });
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  const sidebar = page.locator('[data-slot="sidebar"][data-state]');
  const trigger = page.getByRole("button", { name: "Toggle Sidebar", exact: true });
  const separator = page.locator('header [data-slot="separator"]');
  await expect(separator).toHaveAttribute("data-orientation", "vertical");
  await expect(separator).toHaveCSS("width", "1px");
  await expect(separator).toHaveCSS("height", "16px");
  await expect(separator).toHaveCSS("align-self", "center");
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Monitors", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await trigger.click();
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await page.keyboard.press("Control+b");
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Notifications", exact: true })).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Notifications", exact: true }),
  ).toHaveAttribute("aria-current", "page");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(separator).toHaveCSS("width", "1px");
  await expect(separator).toHaveCSS("height", "16px");
  await trigger.click();
  const drawer = page.getByRole("dialog", { name: "Sidebar", exact: true });
  await expect(drawer).toBeVisible();
  await drawer.getByRole("link", { name: "Incidents", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Incidents", exact: true })).toBeVisible();
  await expect(drawer).not.toBeVisible();
  await trigger.click();
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).not.toBeVisible();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await drawer.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome back", exact: true })).toBeVisible();
  expect(componentErrors).toEqual([]);
});
