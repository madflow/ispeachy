import { test, expect } from "./fixtures";

test("administrator creates, edits and assigns typed JSON assertions without HTTP-only agent fallback", async ({
  page,
}) => {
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
  const agent = await createAgent("Browser JSON agent", ["http", "http-json"]),
    old = await createAgent("Browser old HTTP agent", ["http", "tcp", "dns", "tls"]);
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("JSON browser service");
  await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
  await page.getByRole("option", { name: "HTTP JSON", exact: true }).click();
  await page.getByLabel("URL", { exact: true }).fill("https://service.example.com/health");
  await expect(page.getByLabel("JSON pointer 1", { exact: true })).toHaveValue("/status");
  await page.getByLabel("Expected JSON value 1", { exact: true }).fill("secret not JSON");
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(
    page
      .getByRole("alert")
      .getByText("Expected JSON values must be a quoted string, finite number, boolean or null", {
        exact: true,
      }),
  ).toBeVisible();
  await expect(page.getByLabel("Expected JSON value 1", { exact: true })).toBeFocused();
  await expect(page.getByLabel("Expected JSON value 1", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(
    page.getByLabel("Expected JSON value 1", { exact: true }),
  ).toHaveAccessibleDescription(/quoted string, finite number/);
  await expect(page.getByLabel("URL", { exact: true })).toHaveValue(
    "https://service.example.com/health",
  );
  await page.getByLabel("Expected JSON value 1", { exact: true }).fill('"ok"');
  await page.getByRole("button", { name: "Add JSON assertion", exact: true }).click();
  await page.getByLabel("JSON pointer 2", { exact: true }).fill("/ready");
  await page.getByRole("combobox", { name: "JSON operator 2", exact: true }).click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  await page.getByLabel("Expected JSON value 2", { exact: true }).fill("true");
  await page.getByRole("button", { name: "Add JSON assertion", exact: true }).click();
  await page.getByLabel("JSON pointer 3", { exact: true }).fill("/items/0");
  await expect(page.getByLabel("Expected JSON value 3", { exact: true })).not.toBeVisible();
  await page.getByRole("button", { name: "Add JSON assertion", exact: true }).click();
  await page.getByRole("button", { name: "Remove JSON assertion 4", exact: true }).click();
  await page.getByRole("button", { name: "Advanced HTTP settings", exact: true }).click();
  await expect(page.getByLabel("Invert assertion", { exact: true })).not.toBeVisible();
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.getByRole("link", { name: /JSON browser service HTTP-JSON/ }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByLabel("Expected JSON value 1", { exact: true })).toHaveValue('"ok"');
  await expect(page.getByLabel("Expected JSON value 2", { exact: true })).toHaveValue("true");
  await expect(page.getByLabel("JSON pointer 3", { exact: true })).toHaveValue("/items/0");
  await page.getByRole("combobox", { name: "JSON operator 1", exact: true }).click();
  await page.getByRole("option", { name: "Does not equal", exact: true }).click();
  await page.getByLabel("Expected JSON value 1", { exact: true }).fill("null");
  await page.getByRole("combobox", { name: "Executor", exact: true }).click();
  await expect(page.getByRole("option", { name: /Browser old HTTP agent/ })).not.toBeVisible();
  await page.getByRole("option", { name: /Browser JSON agent/ }).click();
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  const monitors = (await (await page.request.get("/api/v1/monitors")).json()) as {
    items: { id: string; name: string }[];
  };
  const id = monitors.items.find((m) => m.name === "JSON browser service")!.id;
  const detail = (await (await page.request.get(`/api/v1/monitors/${id}`)).json()) as {
    agentId: string;
    config: { jsonAssertions: unknown[] };
  };
  expect(detail.agentId).toBe(agent.id);
  expect(detail.config.jsonAssertions).toEqual([
    { pointer: "/status", operator: "notEquals", value: null },
    { pointer: "/ready", operator: "equals", value: true },
    { pointer: "/items/0", operator: "exists" },
  ]);
  const queued = page.waitForResponse(
    (response) => response.url().endsWith("/test") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Test check", exact: true }).press("Enter");
  expect((await queued).status()).toBe(202);
  await expect(page.getByText("Running test check…", { exact: true })).toBeVisible();
  expect((await page.request.delete(`/api/v1/monitors/${id}`, { headers: { origin } })).ok()).toBe(
    true,
  );
  for (const item of [agent, old])
    expect(
      (await page.request.delete(`/api/v1/agents/${item.id}`, { headers: { origin } })).ok(),
    ).toBe(true);
});
