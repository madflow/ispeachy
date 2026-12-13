import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

async function login(page: Page) {
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
}
const monitorResponse = (page: Page) =>
  page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/v1/monitors") && response.request().method() === "POST",
  );

test("monitor errors preserve drafts, associate descriptions and support keyboard correction", async ({
  page,
}) => {
  await login(page);
  const origin = new URL(page.url()).origin;
  let posts = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/v1/monitors") && request.method() === "POST") posts++;
  });
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Validation TLS browser");
  await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
  await page.getByRole("option", { name: "TLS certificate", exact: true }).click();
  const host = page.getByLabel("Host", { exact: true }),
    port = page.getByLabel("Port", { exact: true }),
    warning = page.getByLabel("Expiry warning (days)", { exact: true });
  const draft = "https://user:private-secret@good.badssl.com";
  await host.fill(draft);
  await warning.fill("3");
  await port.fill("0");
  await page.getByLabel("Interval (seconds)", { exact: true }).fill("20");
  const name = page.getByLabel("Name", { exact: true });
  await name.fill("");
  await port.press("Enter");
  await expect(name).toBeFocused();
  await expect(name).toHaveAccessibleDescription("Enter a value for this field.");
  expect(posts).toBe(0);
  await name.fill("Validation TLS browser");
  await port.press("Enter");
  await expect(port).toBeFocused();
  await expect(port).toHaveAccessibleDescription("Enter 1 or more.");
  await expect(page.getByLabel("Interval (seconds)", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  expect(posts).toBe(0);
  await port.fill("443.5");
  await page.getByLabel("Interval (seconds)", { exact: true }).fill("60");
  await port.press("Enter");
  await expect(port).toBeFocused();
  await expect(port).toHaveAccessibleDescription("Enter a whole number.");
  expect(posts).toBe(0);
  await port.fill("443");
  const rejected = monitorResponse(page);
  await port.press("Enter");
  expect((await rejected).status()).toBe(400);
  await expect(host).toBeFocused();
  await expect(host).toHaveAttribute("aria-invalid", "true");
  await expect(host).toHaveAccessibleDescription(
    /good.badssl.com.*Enter a hostname or IP address without a URL, port or credentials/,
  );
  await expect(host).toHaveValue(draft);
  await expect(warning).toHaveValue("3");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Validation TLS browser");
  await expect(page.getByRole("alert")).not.toContainText("private-secret");
  const warningLink = page.getByRole("alert").getByRole("button", {
    name: "Expiry warning (days): Warning threshold must be at least the failure threshold",
    exact: true,
  });
  await warningLink.focus();
  await page.keyboard.press("Enter");
  await expect(warning).toBeFocused();
  await warning.fill("45");
  await host.fill("good.badssl.com");
  const created = monitorResponse(page);
  await host.press("Enter");
  const response = await created;
  expect(response.status()).toBe(201);
  await expect(page.getByRole("dialog")).not.toBeVisible();
  expect(posts).toBe(2);
  const { id } = await response.json();
  expect((await page.request.delete(`/api/v1/monitors/${id}`, { headers: { origin } })).ok()).toBe(
    true,
  );
});

test("HTTP JSON and collapsed advanced errors stay actionable without echoing secrets", async ({
  page,
}) => {
  await login(page);
  const origin = new URL(page.url()).origin;
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Validation JSON browser");
  await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
  await page.getByRole("option", { name: "HTTP JSON", exact: true }).click();
  await page.getByLabel("URL", { exact: true }).fill("https://example.com/health");
  const advanced = page.getByRole("button", { name: "Advanced HTTP settings", exact: true });
  const headers = page.getByLabel("Headers (JSON)", { exact: true }),
    pointer = page.getByLabel("JSON pointer 1", { exact: true }),
    expected = page.getByLabel("Expected JSON value 1", { exact: true });
  await advanced.click();
  await headers.fill('{"Authorization":"private-secret"');
  await advanced.click();
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(advanced).toHaveAttribute("aria-expanded", "true");
  await expect(headers).toBeFocused();
  await expect(headers).toHaveAccessibleDescription(
    /Enter headers as a JSON object with text values/,
  );
  await expect(headers).toHaveValue('{"Authorization":"private-secret"');
  await expect(page.getByRole("alert")).not.toContainText("private-secret");
  await headers.fill('{"Authorization":"private-secret"}');
  await pointer.fill("/bad~2pointer");
  await advanced.click();
  let rejected = monitorResponse(page);
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  expect((await rejected).status()).toBe(400);
  await expect(pointer).toBeFocused();
  await expect(pointer).toHaveAccessibleDescription(/Use a JSON Pointer such as/);
  await pointer.fill("/status");
  await expected.fill("1e400");
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(expected).toBeFocused();
  await expect(expected).toHaveAccessibleDescription(/finite number/);
  await expect(expected).toHaveValue("1e400");
  await expected.fill('"ok"');
  await advanced.click();
  await headers.fill(JSON.stringify({ Authorization: "private-secret".repeat(200) }));
  await advanced.click();
  rejected = monitorResponse(page);
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  expect((await rejected).status()).toBe(400);
  await expect(headers).toBeFocused();
  await expect(headers).toHaveAccessibleDescription(/Use 2048 characters or fewer/);
  await expect(page.getByRole("alert")).not.toContainText("private-secret");
  await headers.fill('{"Authorization":"private-secret"}');
  await page.route("**/api/v1/monitors", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "CONFLICT", message: "Monitor or executor changed; reload and retry" },
          }),
        })
      : route.continue(),
  );
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Monitor or executor changed; reload and retry",
  );
  await expect(page.getByRole("alert")).toBeFocused();
  await expect(headers).not.toHaveAttribute("aria-invalid", "true");
  await expect(expected).toHaveValue('"ok"');
  await expect(headers).toHaveValue('{"Authorization":"private-secret"}');
  await page.unroute("**/api/v1/monitors");
  const created = monitorResponse(page);
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  await expect(page.getByRole("dialog")).not.toBeVisible();
  const { id } = await response.json();
  const detail = await (await page.request.get(`/api/v1/monitors/${id}`)).json();
  expect(detail.config).toMatchObject({
    headers: { Authorization: "private-secret" },
    jsonAssertions: [{ pointer: "/status", operator: "equals", value: "ok" }],
  });
  expect((await page.request.delete(`/api/v1/monitors/${id}`, { headers: { origin } })).ok()).toBe(
    true,
  );
});

test("provider, status-page and maintenance errors retain credentials and selections safely", async ({
  page,
}) => {
  await login(page);
  const origin = new URL(page.url()).origin;
  const target = await page.request.post("/api/v1/monitors", {
    headers: { origin },
    data: { name: "Validation selection target", type: "push" },
  });
  expect(target.status()).toBe(201);
  const { id: monitorId } = await target.json();
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  await page.getByRole("button", { name: "Add channel", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Validation Telegram");
  await page.getByRole("combobox", { name: "Provider", exact: true }).click();
  await page.getByRole("option", { name: "telegram", exact: true }).click();
  const token = page.getByLabel("Token", { exact: true });
  const secret = "provider-private-secret".repeat(30);
  await token.fill(secret);
  await page.getByLabel("Chat ID", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "Save channel", exact: true }).click();
  await expect(token).toBeFocused();
  await expect(token).toHaveAccessibleDescription("Use 512 characters or fewer.");
  await expect(token).toHaveValue(secret);
  await expect(page.getByLabel("Chat ID", { exact: true })).toHaveValue("123456");
  await expect(page.getByRole("alert")).not.toContainText("provider-private-secret");
  await token.fill("test-token");
  let created = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/v1/channels") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Save channel", exact: true }).click();
  const { id: channelId } = await (await created).json();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.getByRole("link", { name: "Status pages", exact: true }).click();
  await page.getByRole("button", { name: "Create status page", exact: true }).click();
  await page.getByLabel("Title", { exact: true }).fill("Validation page");
  await page.getByLabel("Slug", { exact: true }).fill("Invalid Slug");
  await page.getByLabel("Description", { exact: true }).fill("Preserve this description");
  await page.getByRole("checkbox", { name: "Validation selection target", exact: true }).check();
  await page.getByRole("button", { name: "Create page", exact: true }).click();
  await expect(page.getByLabel("Slug", { exact: true })).toBeFocused();
  await expect(page.getByLabel("Slug", { exact: true })).toHaveAccessibleDescription(
    /Use lowercase letters, numbers and single hyphens/,
  );
  await expect(page.getByLabel("Description", { exact: true })).toHaveValue(
    "Preserve this description",
  );
  await expect(
    page.getByRole("checkbox", { name: "Validation selection target", exact: true }),
  ).toBeChecked();
  await page.getByLabel("Slug", { exact: true }).fill("validation-page");
  created = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/v1/pages") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Create page", exact: true }).click();
  const { id: pageId } = await (await created).json();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.getByRole("link", { name: "Maintenance", exact: true }).click();
  await page.getByRole("button", { name: "Schedule maintenance", exact: true }).click();
  await page.getByLabel("Title", { exact: true }).fill("Validation maintenance");
  const starts = page.getByLabel("Starts (local time)", { exact: true }),
    ends = page.getByLabel("Ends (local time)", { exact: true });
  await starts.fill("2030-01-02T12:00");
  await ends.fill("2030-01-01T12:00");
  await page.getByRole("button", { name: "Schedule", exact: true }).click();
  await expect(ends).toBeFocused();
  await expect(ends).toHaveAccessibleDescription(/End time must be after start time/);
  await expect(starts).toHaveValue("2030-01-02T12:00");
  await ends.fill("2030-01-03T12:00");
  await page.getByRole("button", { name: "Schedule", exact: true }).click();
  await expect(
    page.getByRole("group", { name: "Monitors", exact: true }),
  ).toHaveAccessibleDescription("Select at least 1 item.");
  await expect(page.locator(":focus")).toHaveAttribute("data-validation-field", "monitorIds");
  const choice = page.getByRole("checkbox", { name: "Validation selection target", exact: true });
  await choice.focus();
  await page.keyboard.press("Space");
  await expect(choice).toBeChecked();
  created = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/v1/maintenance") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Schedule", exact: true }).click();
  const { id: windowId } = await (await created).json();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  for (const path of [
    `maintenance/${windowId}`,
    `pages/${pageId}`,
    `channels/${channelId}`,
    `monitors/${monitorId}`,
  ])
    expect((await page.request.delete(`/api/v1/${path}`, { headers: { origin } })).ok()).toBe(true);
});
