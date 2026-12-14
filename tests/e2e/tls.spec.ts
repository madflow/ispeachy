import { test, expect } from "./fixtures";

test("administrator configures TLS thresholds, sees advisory warnings and selects compatible executors", async ({
  page,
}) => {
  const warning = "TLS expiry warning: certificate expires in 20 days";
  const observation = { status: "up", message: warning };
  await page.route("**/api/v1/monitors", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const body = (await response.json()) as { items: { name: string }[] };
    for (const monitor of body.items)
      if (monitor.name === "TLS browser service") Object.assign(monitor, observation);
    return route.fulfill({ response, json: body });
  });
  await page.route(/\/api\/v1\/monitors\/[^/?]+$/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const monitor = (await response.json()) as { name: string };
    if (monitor.name === "TLS browser service") Object.assign(monitor, observation);
    return route.fulfill({ response, json: monitor });
  });
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  const origin = new URL(page.url()).origin;
  const createAgent = async (name: string, capabilities: string[]) => {
    const response = await page.request.post("/api/v1/agents", {
      headers: { origin },
      data: { name },
    });
    expect(response.status()).toBe(201);
    const agent = (await response.json()) as { id: string; enrollmentToken: string };
    expect(
      (
        await page.request.post("/api/agent/enroll", {
          data: { token: agent.enrollmentToken, protocolVersion: 1, version: "test", capabilities },
        })
      ).status(),
    ).toBe(201);
    return agent;
  };
  const agent = await createAgent("Browser TLS agent", ["tls"]),
    old = await createAgent("Browser non-TLS agent", ["http", "tcp", "dns"]);
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("TLS browser service");
  await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
  await page.getByRole("option", { name: "TLS certificate", exact: true }).click();
  await page.getByLabel("Host", { exact: true }).fill("service.example.com");
  await expect(page.getByLabel("Port", { exact: true })).toHaveValue("443");
  await expect(page.getByLabel("URL", { exact: true })).not.toBeVisible();
  await expect(page.getByLabel("Expiry warning (days)", { exact: true })).toHaveValue("30");
  await expect(page.getByLabel("Expiry failure (days)", { exact: true })).toHaveValue("7");
  await page.getByLabel("Expiry warning (days)", { exact: true }).fill("3");
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByLabel("Expiry warning (days)", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(
    page.getByLabel("Expiry warning (days)", { exact: true }),
  ).toHaveAccessibleDescription(/Warning threshold must be at least the failure threshold/);
  await expect(page.getByLabel("Expiry warning (days)", { exact: true })).toBeFocused();
  await page.getByLabel("Expiry warning (days)", { exact: true }).fill("45");
  await page.getByLabel("Expiry failure (days)", { exact: true }).fill("14");
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(page.getByText(warning, { exact: true })).toBeVisible();
  await page.getByRole("link", { name: /TLS browser service TLS/ }).click();
  await expect(
    page.getByRole("status").and(page.getByText(warning, { exact: true })),
  ).toBeVisible();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByLabel("Host", { exact: true })).toHaveValue("service.example.com");
  await expect(page.getByLabel("Expiry warning (days)", { exact: true })).toHaveValue("45");
  await expect(page.getByLabel("Expiry failure (days)", { exact: true })).toHaveValue("14");
  await page.getByLabel("Expiry warning (days)", { exact: true }).fill("60");
  await page.getByRole("combobox", { name: "Executor", exact: true }).click();
  await expect(page.getByRole("option", { name: /Browser non-TLS agent/ })).not.toBeVisible();
  await page.getByRole("option", { name: /Browser TLS agent/ }).click();
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  const monitors = (await (await page.request.get("/api/v1/monitors")).json()) as {
    items: { id: string; name: string }[];
  };
  const id = monitors.items.find((m) => m.name === "TLS browser service")!.id;
  const detail = (await (await page.request.get(`/api/v1/monitors/${id}`)).json()) as {
    agentId: string;
    config: Record<string, unknown>;
  };
  expect(detail.agentId).toBe(agent.id);
  expect(detail.config).toMatchObject({
    type: "tls",
    host: "service.example.com",
    port: 443,
    tlsWarnDays: 60,
    tlsFailDays: 14,
  });
  const queued = page.waitForResponse(
    (response) => response.url().endsWith("/test") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Test check", exact: true }).press("Enter");
  expect((await queued).status()).toBe(202);
  await expect(page.getByText("Running test check…", { exact: true })).toBeVisible();
  await page.route("**/api/v1/settings", (route) =>
    route.fulfill({ json: { applicationProtocols: ["http"] } }),
  );
  await page.goto("/monitors");
  await page.reload();
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
  await page.getByRole("option", { name: "TLS certificate", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save monitor", exact: true })).toBeDisabled();
  await page.getByRole("combobox", { name: "Executor", exact: true }).click();
  await expect(page.getByRole("option", { name: /Application/ })).not.toBeVisible();
  await page.getByRole("option", { name: /Browser TLS agent/ }).click();
  await expect(page.getByRole("button", { name: "Save monitor", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  expect((await page.request.delete(`/api/v1/monitors/${id}`, { headers: { origin } })).ok()).toBe(
    true,
  );
  for (const item of [agent, old])
    expect(
      (await page.request.delete(`/api/v1/agents/${item.id}`, { headers: { origin } })).ok(),
    ).toBe(true);
});
