import { test, expect } from "./fixtures";
test("ICMP is host-only and requires an opted-in agent across create/edit and manual checks", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  const origin = new URL(page.url()).origin;
  const enroll = async (name: string, capabilities: string[]) => {
    const r = await page.request.post("/api/v1/agents", { headers: { origin }, data: { name } });
    expect(r.status()).toBe(201);
    const a = (await r.json()) as { id: string; enrollmentToken: string };
    expect(
      (
        await page.request.post("/api/agent/enroll", {
          data: { token: a.enrollmentToken, protocolVersion: 1, version: "test", capabilities },
        })
      ).status(),
    ).toBe(201);
    return a;
  };
  const old = await enroll("HTTP-only no-ping", ["http"]),
    agent = await enroll("Opted-in ping agent", ["icmp"]);
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Browser ICMP");
  await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
  await page.getByRole("option", { name: "ICMP ping (agent)", exact: true }).click();
  await expect(page.getByLabel("URL", { exact: true })).not.toBeVisible();
  await expect(page.getByLabel("Port", { exact: true })).not.toBeVisible();
  await expect(page.getByRole("button", { name: "Save monitor", exact: true })).toBeDisabled();
  await page.getByRole("combobox", { name: "Executor", exact: true }).click();
  await expect(
    page.getByRole("option", { name: /Application|HTTP-only no-ping/ }),
  ).not.toBeVisible();
  await page.getByRole("option", { name: /Opted-in ping agent/ }).click();
  await page.getByLabel("Host", { exact: true }).fill("https://example.com/private");
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByLabel("Host", { exact: true }).fill("ping.example.com");
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.getByRole("link", { name: /Browser ICMP ICMP/ }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByLabel("Host", { exact: true })).toHaveValue("ping.example.com");
  await page.getByLabel("Host", { exact: true }).fill("changed.example.com");
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  const list = (await (await page.request.get("/api/v1/monitors")).json()) as {
    items: { id: string; name: string }[];
  };
  const id = list.items.find((m) => m.name === "Browser ICMP")!.id;
  expect(await (await page.request.get("/api/v1/monitors/" + id)).json()).toMatchObject({
    agentId: agent.id,
    config: { host: "changed.example.com", type: "icmp" },
  });
  const queued = page.waitForResponse(
    (response) => response.url().endsWith("/test") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Test check", exact: true }).press("Enter");
  expect((await queued).status()).toBe(202);
  await expect(page.getByText("Running test check…", { exact: true })).toBeVisible();
  expect((await page.request.delete("/api/v1/monitors/" + id, { headers: { origin } })).ok()).toBe(
    true,
  );
  for (const a of [old, agent])
    expect(
      (await page.request.delete("/api/v1/agents/" + a.id, { headers: { origin } })).ok(),
    ).toBe(true);
});
