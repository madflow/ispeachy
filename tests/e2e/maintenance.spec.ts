import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

test.use({ trace: "off", screenshot: "off", video: "off" });
async function login(page: Page) {
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
}
const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const saved = (page: Page, method: string) =>
  page.waitForResponse(
    (response) =>
      response.url().includes("/api/v1/maintenance") && response.request().method() === method,
  );

test("recurring maintenance validates inline, persists edits and supports pause/resume/delete", async ({
  page,
}) => {
  await login(page);
  const origin = new URL(page.url()).origin;
  const name = "Maintenance target " + crypto.randomUUID().slice(0, 8);
  const monitor = await page.request.post("/api/v1/monitors", {
    headers: { origin },
    data: { name, url: "https://example.com" },
  });
  expect(monitor.ok()).toBe(true);
  const { id: monitorId } = await monitor.json();
  let windowId: string | undefined;
  try {
    await page.goto("/maintenance");
    await page.getByRole("button", { name: "Schedule maintenance", exact: true }).click();
    await page.getByLabel("Title", { exact: true }).fill("Weekly deployments");
    await page.getByRole("combobox", { name: "Schedule type", exact: true }).click();
    await page.getByRole("option", { name: "Recurring", exact: true }).click();
    await page.getByLabel("Timezone", { exact: true }).fill("not-a-timezone");
    await page.getByLabel("Start time", { exact: true }).fill("23:30");
    await page.getByLabel("Duration (wall-clock minutes)", { exact: true }).fill("120");
    await page.getByLabel("First start date", { exact: true }).fill("2030-01-01");
    await page.getByRole("checkbox", { name, exact: true }).check();
    for (const day of days) await page.getByRole("checkbox", { name: day, exact: true }).uncheck();
    await page.getByRole("button", { name: "Schedule", exact: true }).click();
    const zone = page.getByLabel("Timezone", { exact: true });
    await expect(zone).toBeFocused();
    await expect(zone).toHaveAttribute("aria-invalid", "true");
    await expect(zone).toHaveAccessibleDescription(/Enter a valid IANA timezone/);
    await expect(
      page.getByRole("group", { name: "Weekdays", exact: true }),
    ).toHaveAccessibleDescription(/Select at least 1 item/);
    await expect(page.getByLabel("Start time", { exact: true })).toHaveValue("23:30");
    await expect(page.getByRole("checkbox", { name, exact: true })).toBeChecked();
    await zone.fill("Europe/Berlin");
    await page.getByRole("checkbox", { name: "Monday", exact: true }).check();
    await page.getByRole("checkbox", { name: "Wednesday", exact: true }).check();
    const created = saved(page, "POST");
    await page.getByRole("button", { name: "Schedule", exact: true }).click();
    const response = await created;
    expect(response.ok()).toBe(true);
    windowId = (await response.json()).id;
    await expect(page.getByRole("dialog")).not.toBeVisible();
    await expect(page.getByText(/Monday, Wednesday at 23:30/)).toBeVisible();
    await page.getByRole("button", { name: "Edit Weekly deployments", exact: true }).click();
    await expect(page.getByRole("checkbox", { name: "Monday", exact: true })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: "Tuesday", exact: true })).not.toBeChecked();
    await expect(page.getByRole("checkbox", { name, exact: true })).toBeChecked();
    await page.getByLabel("Timezone", { exact: true }).fill("Asia/Kathmandu");
    await page.getByLabel("Last start date", { exact: true }).fill("2029-12-31");
    await page.getByRole("button", { name: "Save schedule", exact: true }).click();
    await expect(page.getByLabel("Last start date", { exact: true })).toBeFocused();
    await expect(page.getByLabel("Timezone", { exact: true })).toHaveValue("Asia/Kathmandu");
    await page.getByLabel("Last start date", { exact: true }).fill("2030-12-31");
    const edited = saved(page, "PUT");
    await page.getByRole("button", { name: "Save schedule", exact: true }).click();
    expect((await edited).ok()).toBe(true);
    await expect(page.getByRole("dialog")).not.toBeVisible();
    const paused = saved(page, "PATCH");
    await page.getByRole("button", { name: "Pause Weekly deployments", exact: true }).click();
    expect((await paused).ok()).toBe(true);
    await expect(
      page.getByRole("button", { name: "Resume Weekly deployments", exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(page.getByText(/Asia\/Kathmandu/)).toBeVisible();
    const resumed = saved(page, "PATCH");
    await page.getByRole("button", { name: "Resume Weekly deployments", exact: true }).click();
    expect((await resumed).ok()).toBe(true);
    const listing = await (await page.request.get("/api/v1/maintenance")).json();
    expect(listing.items.find((window: { id: string }) => window.id === windowId)).toMatchObject({
      enabled: true,
      startsAt: null,
      endsAt: null,
      monitorIds: [monitorId],
      recurrence: {
        timeZone: "Asia/Kathmandu",
        weekdays: [1, 3],
        startTime: "23:30",
        durationMinutes: 120,
        endDate: "2030-12-31",
      },
    });
    await page.getByRole("button", { name: "Delete Weekly deployments", exact: true }).click();
    const deleted = saved(page, "DELETE");
    await page.getByRole("button", { name: "Delete schedule", exact: true }).click();
    expect((await deleted).ok()).toBe(true);
    await expect(
      page.getByRole("heading", { name: "Weekly deployments", exact: true }),
    ).not.toBeVisible();
  } finally {
    if (windowId)
      await page.request.delete("/api/v1/maintenance/" + windowId, { headers: { origin } });
    await page.request.delete("/api/v1/monitors/" + monitorId, { headers: { origin } });
  }
});

test("mobile editing converts a legacy one-off window into a daily schedule", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  const origin = new URL(page.url()).origin;
  const monitor = await page.request.post("/api/v1/monitors", {
    headers: { origin },
    data: { name: "Mobile maintenance target", url: "https://example.com" },
  });
  const { id: monitorId } = await monitor.json();
  const created = await page.request.post("/api/v1/maintenance", {
    headers: { origin },
    data: {
      title: "Legacy mobile",
      monitorIds: [monitorId],
      startsAt: Date.parse("2030-01-01T02:00:00Z"),
      endsAt: Date.parse("2030-01-01T03:00:00Z"),
    },
  });
  expect(created.ok()).toBe(true);
  const { id: windowId } = await created.json();
  try {
    await page.goto("/maintenance");
    await page.getByRole("button", { name: "Edit Legacy mobile", exact: true }).click();
    await expect(page.getByLabel("Starts (local time)", { exact: true })).not.toHaveValue("");
    await page.getByRole("combobox", { name: "Schedule type", exact: true }).click();
    await page.getByRole("option", { name: "Recurring", exact: true }).click();
    await page.getByLabel("Timezone", { exact: true }).fill("UTC");
    await page.getByLabel("First start date", { exact: true }).fill("2030-01-01");
    const updated = saved(page, "PUT");
    await page.getByRole("button", { name: "Save schedule", exact: true }).click();
    expect((await updated).ok()).toBe(true);
    await expect(page.getByRole("dialog")).not.toBeVisible();
    await expect(page.getByText(/Daily at 02:00/)).toBeVisible();
    const listing = await (await page.request.get("/api/v1/maintenance")).json();
    expect(listing.items.find((window: { id: string }) => window.id === windowId)).toMatchObject({
      recurrence: { timeZone: "UTC", weekdays: [0, 1, 2, 3, 4, 5, 6] },
      startsAt: null,
      endsAt: null,
    });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  } finally {
    await page.request.delete("/api/v1/maintenance/" + windowId, { headers: { origin } });
    await page.request.delete("/api/v1/monitors/" + monitorId, { headers: { origin } });
  }
});
