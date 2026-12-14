import { test, expect } from "./fixtures";

test("administrator configures DNS assertions, resolver and capability-aware execution", async ({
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
  const agent = await createAgent("Browser DNS agent", ["dns"]),
    old = await createAgent("Browser old agent", ["http", "tcp"]);
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("DNS browser service");
  await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
  await page.getByRole("option", { name: "DNS record", exact: true }).click();
  await expect(page.getByLabel("URL", { exact: true })).not.toBeVisible();
  await page.getByLabel("DNS name", { exact: true }).fill("monitor.example.com");
  await page.getByLabel("Resolver IP", { exact: true }).fill("https://1.1.1.1");
  await page
    .getByLabel("Expected answers (one per line, optional)", { exact: true })
    .fill("192.0.2.10\n192.0.2.11");
  await page.getByRole("combobox", { name: "Answer matching", exact: true }).click();
  await page.getByRole("option", { name: "Exact answer set", exact: true }).click();
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByLabel("Resolver IP", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.getByLabel("Resolver IP", { exact: true })).toHaveAccessibleDescription(
    /Enter a resolver IP address without a URL or port/,
  );
  await expect(page.getByLabel("Resolver IP", { exact: true })).toBeFocused();
  await page.getByLabel("Resolver IP", { exact: true }).fill("1.1.1.1");
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.getByRole("link", { name: /DNS browser service DNS/ }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByLabel("DNS name", { exact: true })).toHaveValue("monitor.example.com");
  await expect(
    page.getByLabel("Expected answers (one per line, optional)", { exact: true }),
  ).toHaveValue("192.0.2.10\n192.0.2.11");
  await expect(page.getByRole("combobox", { name: "Answer matching", exact: true })).toContainText(
    "Exact answer set",
  );
  await page.getByRole("combobox", { name: "Record type", exact: true }).click();
  await page.getByRole("option", { name: "AAAA", exact: true }).click();
  await page
    .getByLabel("Expected answers (one per line, optional)", { exact: true })
    .fill("2001:db8::10");
  await page.getByRole("combobox", { name: "Executor", exact: true }).click();
  await expect(page.getByRole("option", { name: /Browser old agent/ })).not.toBeVisible();
  await page.getByRole("option", { name: /Browser DNS agent/ }).click();
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  const monitors = (await (await page.request.get("/api/v1/monitors")).json()) as {
    items: { id: string; name: string }[];
  };
  const id = monitors.items.find((m) => m.name === "DNS browser service")!.id;
  const detail = (await (await page.request.get(`/api/v1/monitors/${id}`)).json()) as {
    agentId: string;
    config: Record<string, unknown>;
  };
  expect(detail.agentId).toBe(agent.id);
  expect(detail.config).toMatchObject({
    dnsName: "monitor.example.com",
    dnsRecord: "AAAA",
    resolver: "1.1.1.1",
    dnsMatch: "exact",
    expectedAnswers: ["2001:db8::10"],
  });
  const queued = page.waitForResponse(
    (response) => response.url().endsWith("/test") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Test check", exact: true }).press("Enter");
  expect((await queued).status()).toBe(202);
  await expect(page.getByText("Running test check…", { exact: true })).toBeVisible();
  await page.route("**/api/v1/settings", (route) =>
    route.fulfill({ json: { applicationProtocols: ["http", "dns"], nativeWorker: true } }),
  );
  await page.goto("/monitors");
  await page.reload();
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
  await page.getByRole("option", { name: "DNS record", exact: true }).click();
  await expect(page.getByText(/Queries go to Cloudflare/)).toBeVisible();
  await expect(page.locator('input[name="resolver"]')).toHaveValue("cloudflare-doh");
  await page.getByRole("combobox", { name: "Executor", exact: true }).click();
  await page.getByRole("option", { name: /Browser DNS agent/ }).click();
  await expect(page.getByLabel("Resolver IP", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.unroute("**/api/v1/settings");
  await page.route("**/api/v1/settings", (route) =>
    route.fulfill({ json: { applicationProtocols: ["http"] } }),
  );
  await page.goto("/monitors");
  await page.reload();
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
  await page.getByRole("option", { name: "DNS record", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save monitor", exact: true })).toBeDisabled();
  await page.getByRole("combobox", { name: "Executor", exact: true }).click();
  await expect(page.getByRole("option", { name: /Application/ })).not.toBeVisible();
  await page.getByRole("option", { name: /Browser DNS agent/ }).click();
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
