import { expect, test } from "./fixtures";

test("notification editing preserves routing and shows queued delivery failures", async ({
  page,
}) => {
  await page.goto("/notifications");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Add channel", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Editable ntfy");
  await page.getByRole("combobox", { name: "Provider", exact: true }).click();
  await page.getByRole("option", { name: "ntfy", exact: true }).click();
  await page.getByLabel("Endpoint URL", { exact: true }).fill("https://ntfy.sh");
  await page.getByLabel("Topic (optional)", { exact: true }).fill("old-topic");
  await page.getByLabel("Token", { exact: true }).fill("test-token");
  await page.getByRole("button", { name: "Save channel", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  const channels = await (await page.request.get("/api/v1/channels")).json();
  const channel = channels.items.find((c: { name: string }) => c.name === "Editable ntfy");
  const monitor = await page.request.post("/api/v1/monitors", {
    headers: { origin: new URL(page.url()).origin },
    data: { name: "Notification routing", url: "https://example.com", channelIds: [channel.id] },
  });
  const { id } = await monitor.json();
  await page.getByRole("button", { name: "Edit Editable ntfy", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Edit notification channel", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Endpoint URL", { exact: true })).toHaveValue("https://ntfy.sh");
  await expect(page.getByLabel("Topic (optional)", { exact: true })).toHaveValue("old-topic");
  await expect(page.getByLabel("Token", { exact: true })).toHaveValue("test-token");
  await page.getByLabel("Name", { exact: true }).fill("Edited ntfy");
  await page.getByLabel("Endpoint URL", { exact: true }).fill("https://ntfy.sh/new-topic");
  await page.getByLabel("Topic (optional)", { exact: true }).fill("");
  await page.getByRole("button", { name: "Save channel", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.reload();
  const card = page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByRole("heading", { name: "Edited ntfy", exact: true }) });
  await card.getByRole("button", { name: "Test", exact: true }).click();
  await expect(page.getByText("pending", { exact: true })).toBeVisible();
  const detail = await (await page.request.get("/api/v1/channels/" + channel.id)).json();
  expect(detail.config).toMatchObject({
    name: "Edited ntfy",
    url: "https://ntfy.sh/new-topic",
    token: "test-token",
  });
  expect(detail.config.topic).toBeUndefined();
  const monitorDetail = await (await page.request.get("/api/v1/monitors/" + id)).json();
  expect(monitorDetail.config.channelIds).toEqual([channel.id]);
  await page.route("**/api/v1/deliveries", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: "failed",
            kind: "test",
            status: "dead",
            attempts: 5,
            lastError: "Provider returned HTTP 403",
          },
        ],
      },
    }),
  );
  await page.reload();
  await expect(page.getByText("Provider returned HTTP 403", { exact: true })).toBeVisible();
  await expect(page.getByText("dead", { exact: true })).toBeVisible();
});
