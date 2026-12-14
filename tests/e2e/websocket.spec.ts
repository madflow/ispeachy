import { test, expect } from "./fixtures";
// Enrollment APIs carry real one-time tokens. Never record them in browser artifacts.
test.use({ trace: "off", screenshot: "off", video: "off" });
test("administrator configures bounded WebSocket message checks, accessible validation and explicit compatible executors", async ({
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
  const agent = await createAgent("Browser WebSocket agent", ["websocket"]),
    old = await createAgent("Browser HTTP-only socket agent", [
      "http",
      "http-json",
      "tcp",
      "dns",
      "tls",
    ]);
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("WebSocket browser service");
  await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
  await page.getByRole("option", { name: "WebSocket", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "WebSocket check", exact: true })).toContainText(
    "Handshake only",
  );
  await expect(page.getByLabel("Expected text", { exact: true })).not.toBeVisible();
  await expect(page.getByLabel("Host", { exact: true })).not.toBeVisible();
  await expect(page.getByText("Advanced HTTP assertions", { exact: true })).not.toBeVisible();
  await page.getByLabel("WebSocket URL", { exact: true }).fill("https://service.example/socket");
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByLabel("WebSocket URL", { exact: true })).toBeFocused();
  await expect(page.getByLabel("WebSocket URL", { exact: true })).toHaveAccessibleDescription(
    /Enter a ws:\/\/ or wss:\/\/ URL/,
  );
  await page
    .getByLabel("WebSocket URL", { exact: true })
    .fill("wss://service.example:8443/socket?route=health");
  await page.getByRole("combobox", { name: "WebSocket check", exact: true }).click();
  await page.getByRole("option", { name: "First text message", exact: true }).click();
  await page.getByRole("checkbox", { name: "Send a text message", exact: true }).check();
  await page.getByLabel("Text to send", { exact: true }).fill("private browser request");
  await page.getByRole("combobox", { name: "Text matching", exact: true }).click();
  await page.getByRole("option", { name: "Contains", exact: true }).click();
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByLabel("Expected text", { exact: true })).toBeFocused();
  await expect(page.getByLabel("Expected text", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.getByLabel("Expected text", { exact: true })).toHaveAccessibleDescription(
    /Contains matching requires non-empty expected text/,
  );
  await expect(page.getByLabel("Text to send", { exact: true })).toHaveValue(
    "private browser request",
  );
  await expect(page.getByRole("combobox", { name: "WebSocket check", exact: true })).toContainText(
    "First text message",
  );
  await page.getByLabel("Expected text", { exact: true }).fill("é".repeat(2049));
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByLabel("Expected text", { exact: true })).toHaveAccessibleDescription(
    /at most 4096 UTF-8 bytes/,
  );
  await expect(page.getByRole("alert").first()).not.toContainText("é".repeat(10));
  await page.getByLabel("Expected text", { exact: true }).fill("  Ready\n");
  await page.getByRole("combobox", { name: "Executor", exact: true }).click();
  await expect(
    page.getByRole("option", { name: /Browser HTTP-only socket agent/ }),
  ).not.toBeVisible();
  await page.getByRole("option", { name: /Browser WebSocket agent/ }).click();
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  const inventory = (await (await page.request.get("/api/v1/monitors")).json()) as {
    items: { id: string; name: string }[];
  };
  const id = inventory.items.find((m) => m.name === "WebSocket browser service")!.id;
  const detail = await (await page.request.get(`/api/v1/monitors/${id}`)).json();
  expect(detail).toMatchObject({
    agentId: agent.id,
    config: {
      type: "websocket",
      url: "wss://service.example:8443/socket?route=health",
      wsMode: "message",
      wsMatch: "contains",
      wsSend: "private browser request",
      wsExpected: "  Ready\n",
    },
  });
  await page.getByRole("link", { name: /WebSocket browser service WEBSOCKET/ }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByLabel("Text to send", { exact: true })).toHaveValue(
    "private browser request",
  );
  await expect(page.getByLabel("Expected text", { exact: true })).toHaveValue("  Ready\n");
  await expect(
    page.getByRole("checkbox", { name: "Send a text message", exact: true }),
  ).toBeChecked();
  await page.getByLabel("Text to send", { exact: true }).fill("");
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  expect(await (await page.request.get(`/api/v1/monitors/${id}`)).json()).toMatchObject({
    agentId: agent.id,
    config: { wsSend: "" },
  });
  const queued = page.waitForResponse(
    (response) => response.url().endsWith("/test") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Test check", exact: true }).press("Enter");
  expect((await queued).status()).toBe(202);
  await expect(page.getByText("Running test check…", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() =>
      JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
    ),
  ).not.toContain("private browser request");
  await page.route("**/api/v1/settings", (route) =>
    route.fulfill({ json: { applicationProtocols: ["http", "http-json"] } }),
  );
  await page.goto("/monitors");
  await page.reload();
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
  await page.getByRole("option", { name: "WebSocket", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save monitor", exact: true })).toBeDisabled();
  await page.getByRole("combobox", { name: "Executor", exact: true }).click();
  await expect(page.getByRole("option", { name: /Application/ })).not.toBeVisible();
  await page.getByRole("option", { name: /Browser WebSocket agent/ }).click();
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
