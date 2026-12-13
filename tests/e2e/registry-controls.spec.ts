import { expect, test } from "./fixtures";

test("registry controls retain form values and use in-app confirmation/incident dialogs", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  const origin = new URL(page.url()).origin;
  const channelResponse = await page.request.post("/api/v1/channels", {
    headers: { origin },
    data: { name: "Routing channel", type: "webhook", url: "https://example.com/notify" },
  });
  expect(channelResponse.ok()).toBe(true);
  const channel = (await channelResponse.json()) as { id: string };
  await page.reload();
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Registry controls");
  await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
  await page.getByRole("option", { name: "Push heartbeat", exact: true }).click();
  await expect(page.getByLabel("URL", { exact: true })).not.toBeVisible();
  await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
  await page.getByRole("option", { name: "HTTP / HTTPS", exact: true }).click();
  await page.getByLabel("URL", { exact: true }).fill("https://example.com/health");
  await page.getByRole("button", { name: "Advanced HTTP settings", exact: true }).click();
  await page.getByRole("combobox", { name: "Method", exact: true }).click();
  await page.getByRole("option", { name: "POST", exact: true }).click();
  await page.getByLabel("Headers (JSON)", { exact: true }).fill('{"x-monitor-token":"test-value"}');
  await page.getByLabel("Request body", { exact: true }).fill("test body");
  await page.getByRole("checkbox", { name: "Invert assertion", exact: true }).check();
  await page.getByRole("checkbox", { name: "Routing channel", exact: true }).check();
  await page.getByRole("button", { name: "Advanced HTTP settings", exact: true }).click();
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  const list = (await (await page.request.get("/api/v1/monitors")).json()) as {
    items: { id: string; name: string }[];
  };
  const monitor = list.items.find((item) => item.name === "Registry controls")!;
  const assertConfig = async () => {
    const detail = (await (await page.request.get("/api/v1/monitors/" + monitor.id)).json()) as {
      config: unknown;
    };
    expect(detail.config).toMatchObject({
      method: "POST",
      body: "test body",
      headers: { "x-monitor-token": "test-value" },
      invert: true,
      channelIds: [channel.id],
    });
  };
  await assertConfig();
  await page.getByRole("link", { name: /Registry controls HTTP/ }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Registry controls updated");
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await assertConfig();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("alertdialog")).not.toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Delete monitor", exact: true }).click();
  await expect(page.getByRole("alertdialog")).not.toBeVisible();
  await expect(
    page.getByRole("link", { name: /Registry controls updated HTTP/ }),
  ).not.toBeVisible();

  const createdPage = await page.request.post("/api/v1/pages", {
    headers: { origin },
    data: { title: "Registry status", slug: "registry-status", monitorIds: [], published: true },
  });
  expect(createdPage.ok()).toBe(true);
  await page.getByRole("link", { name: "Status pages", exact: true }).click();
  const card = page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByRole("heading", { name: "Registry status", exact: true }) });
  await card.getByRole("button", { name: "Incident update", exact: true }).click();
  await page.getByLabel("Message", { exact: true }).fill("Planned service update");
  await page.getByRole("button", { name: "Publish update", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  const published = (await (
    await page.request.get("/api/public/status/registry-status")
  ).json()) as { incident: string };
  expect(published.incident).toBe("Planned service update");
});
