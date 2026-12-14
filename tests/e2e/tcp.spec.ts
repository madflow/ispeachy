import { test, expect } from "./fixtures";

test.use({ trace: "off", screenshot: "off", video: "off" });

test("administrator creates, edits and assigns a TCP monitor with protocol-aware executors", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  const origin = new URL(page.url()).origin;
  const createdAgent = await page.request.post("/api/v1/agents", {
    headers: { origin },
    data: { name: "Browser TCP agent" },
  });
  expect(createdAgent.status()).toBe(201);
  const agent = (await createdAgent.json()) as { id: string; enrollmentToken: string };
  const enrollment = await page.request.post("/api/agent/enroll", {
    data: {
      token: agent.enrollmentToken,
      protocolVersion: 1,
      version: "test",
      capabilities: ["tcp"],
    },
  });
  expect(enrollment.status()).toBe(201);
  const headers = { authorization: "Bearer " + (await enrollment.json()).credential };
  const httpOnly = (await (
    await page.request.post("/api/v1/agents", {
      headers: { origin },
      data: { name: "Browser HTTP-only agent" },
    })
  ).json()) as { id: string; enrollmentToken: string };
  expect(
    (
      await page.request.post("/api/agent/enroll", {
        data: {
          token: httpOnly.enrollmentToken,
          protocolVersion: 1,
          version: "old",
          capabilities: ["http"],
        },
      })
    ).status(),
  ).toBe(201);
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("TCP browser service");
  await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
  await page.getByRole("option", { name: "TCP connection", exact: true }).click();
  await expect(page.getByLabel("URL", { exact: true })).not.toBeVisible();
  await page.getByLabel("Host", { exact: true }).fill("service.example.com");
  await page.getByLabel("Failures before DOWN").fill("3");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Successes before recovery")).toBeFocused();
  await page.getByLabel("Successes before recovery").fill("2");
  await page.getByLabel("Retry interval (seconds)").fill("60");
  await page.getByLabel("Port", { exact: true }).fill("0");
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByLabel("Port", { exact: true }).fill("443");
  await expect(page.getByRole("combobox", { name: "Executor", exact: true })).toContainText(
    "Application",
  );
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.getByRole("link", { name: /TCP browser service TCP/ }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByLabel("Host", { exact: true })).toHaveValue("service.example.com");
  await expect(page.getByLabel("Port", { exact: true })).toHaveValue("443");
  await expect(page.getByLabel("Failures before DOWN")).toHaveValue("3");
  await expect(page.getByLabel("Successes before recovery")).toHaveValue("2");
  await expect(page.getByLabel("Retry interval (seconds)")).toHaveValue("60");
  await page.getByLabel("Port", { exact: true }).fill("8443");
  await page.getByRole("combobox", { name: "Executor", exact: true }).click();
  await expect(page.getByRole("option", { name: /Browser HTTP-only agent/ })).not.toBeVisible();
  await page.getByRole("option", { name: /Browser TCP agent/ }).click();
  await page.getByRole("button", { name: "Save monitor", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  const monitors = (await (await page.request.get("/api/v1/monitors")).json()) as {
    items: { id: string; name: string }[];
  };
  const id = monitors.items.find((m) => m.name === "TCP browser service")!.id;
  const detail = (await (await page.request.get(`/api/v1/monitors/${id}`)).json()) as {
    agentId: string;
    config: { type: string; port: number };
  };
  expect(detail.agentId).toBe(agent.id);
  expect(detail.config).toMatchObject({ type: "tcp", port: 8443 });
  const language = page.getByRole("combobox", { name: "Language / Sprache", exact: true });
  await language.click();
  await page.getByRole("option", { name: "Deutsch", exact: true }).click();
  const queued = page.waitForResponse(
    (response) => response.url().endsWith("/test") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Testprüfung", exact: true }).press("Enter");
  const receipt = await queued;
  expect(receipt.status()).toBe(202);
  const { jobId } = await receipt.json();
  await expect(page.getByText("Testprüfung läuft…", { exact: true })).toBeVisible();
  const batch = await page.request.post("/api/agent/jobs/poll", { headers });
  const { lease } = (await batch.json()).items.find(
    (job: { jobId: string }) => job.jobId === jobId,
  );
  const response = await page.request.post("/api/agent/results", {
    headers,
    data: {
      protocolVersion: 1,
      jobId,
      lease,
      result: {
        success: true,
        observation: { ok: false, message: "ignored", latency: 12, observedAt: Date.now() },
      },
    },
  });
  expect(response.status()).toBe(200);
  await expect(page.getByText(/Agentenprüfung fehlgeschlagen · 12/)).toBeVisible();
  await language.click();
  await page.getByRole("option", { name: "English", exact: true }).click();
  await expect(page.getByText(/Agent check failed · 12/)).toBeVisible();
  // A Workers-like profile must require a compatible agent rather than offer native TCP.
  await page.route("**/api/v1/settings", (route) =>
    route.fulfill({ json: { applicationProtocols: ["http"] } }),
  );
  await page.goto("/monitors");
  await page.reload();
  await page.getByRole("button", { name: "Add monitor", exact: true }).click();
  await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
  await page.getByRole("option", { name: "TCP connection", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save monitor", exact: true })).toBeDisabled();
  await page.getByRole("combobox", { name: "Executor", exact: true }).click();
  await expect(page.getByRole("option", { name: /Application/ })).not.toBeVisible();
  await page.getByRole("option", { name: /Browser TCP agent/ }).click();
  await expect(page.getByRole("button", { name: "Save monitor", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  expect(
    (await page.request.delete(`/api/v1/agents/${httpOnly.id}`, { headers: { origin } })).ok(),
  ).toBe(true);
  expect((await page.request.delete(`/api/v1/monitors/${id}`, { headers: { origin } })).ok()).toBe(
    true,
  );
  expect(
    (await page.request.delete(`/api/v1/agents/${agent.id}`, { headers: { origin } })).ok(),
  ).toBe(true);
});
