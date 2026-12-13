import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { Page } from "@playwright/test";
import type { AgentView } from "../../packages/contracts/src/index";
import { nodeStore } from "../../packages/db/src/node";
import { test, expect } from "./fixtures";

// Do not persist disposable enrollment/credential values in browser traces or recordings.
test.use({ trace: "off", screenshot: "off", video: "off" });
async function login(page: Page) {
  await page.goto("/agents");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Agents", exact: true })).toBeVisible();
}
const metadata = { protocolVersion: 1, version: "browser-test", capabilities: ["http", "tcp"] };
const mutation = (page: Page, suffix: string, method = "POST") =>
  page.waitForResponse(
    (response) => response.url().endsWith(suffix) && response.request().method() === method,
  );
async function privateStorage(page: Page, secret: string) {
  const stored = await page.evaluate(() =>
    JSON.stringify({
      local: { ...localStorage },
      session: { ...sessionStorage },
      history: history.state,
    }),
  );
  expect(stored.includes(secret)).toBe(false);
  expect(page.url().includes(secret)).toBe(false);
}
function updateAgent(id: string, column: "last_seen" | "enrollment_expires_at", value: number) {
  const store = nodeStore(resolve("data/e2e.sqlite"));
  try {
    store.sqlite.prepare(`UPDATE agents SET ${column}=? WHERE id=?`).run(value, id);
  } finally {
    store.sqlite.close();
  }
}

test("administrator enrolls the real CLI and explicitly renews/revokes without executor fallback", async ({
  page,
  context,
}) => {
  test.setTimeout(60000);
  const logs: string[] = [],
    urls: string[] = [];
  page.on("console", (message) => logs.push(message.text()));
  page.on("request", (request) => urls.push(request.url()));
  await login(page);
  const origin = new URL(page.url()).origin;
  await page.getByRole("button", { name: "Add agent", exact: true }).click();
  await page.getByRole("button", { name: "Create agent", exact: true }).click();
  await expect(page.getByLabel("Name", { exact: true })).toBeFocused();
  await page.getByLabel("Name", { exact: true }).fill("x".repeat(81));
  await page.getByRole("button", { name: "Create agent", exact: true }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveAccessibleDescription(
    /Use 80 characters or fewer/,
  );
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("x".repeat(81));
  await page.getByLabel("Name", { exact: true }).fill("Browser managed agent");
  const created = mutation(page, "/api/v1/agents");
  await page.getByRole("button", { name: "Create agent", exact: true }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect(response.headers()["cache-control"]).toBe("no-store");
  const { id } = await response.json();
  const input = page.getByLabel("Enrollment token", { exact: true });
  await expect(input).toHaveAttribute("type", "password");
  const token = await input.inputValue();
  expect(/^ae1_[a-f0-9]{64}$/.test(token)).toBe(true);
  await privateStorage(page, token);
  await page.getByRole("button", { name: "Reveal token", exact: true }).click();
  await expect(input).toHaveAttribute("type", "text");
  const commands = await page.getByLabel("Enrollment commands", { exact: true }).innerText();
  expect(commands.includes(token)).toBe(false);
  expect(commands).toContain("read -rsp");
  expect(commands).toContain("AGENT_ALLOW_HTTP_LOOPBACK=true");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy setup commands", exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(commands);
  await page.getByRole("button", { name: "Copy token", exact: true }).click();
  expect((await page.evaluate(() => navigator.clipboard.readText())) === token).toBe(true);
  await page.evaluate(() => navigator.clipboard.writeText(""));
  const directory = await mkdtemp(resolve("data/browser-agent-"));
  let monitorId: string | undefined;
  try {
    const output = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "apps/agent/src/cli.ts", "enroll"],
      {
        timeout: 20000,
        env: {
          ...process.env,
          AGENT_SERVER_URL: origin,
          AGENT_ALLOW_HTTP_LOOPBACK: "true",
          AGENT_STATE_DIR: directory,
          AGENT_ENROLLMENT_TOKEN: token,
          AGENT_ENROLLMENT_TOKEN_FILE: "",
        },
      },
    );
    expect(output.stdout).toContain("agent.enrolled");
    expect((output.stdout + output.stderr).includes(token)).toBe(false);
    expect((await stat(resolve(directory, "credential.json"))).mode & 0o777).toBe(0o600);
    const session = JSON.parse(await readFile(resolve(directory, "credential.json"), "utf8")) as {
      credential: string;
    };
    await page.getByRole("button", { name: "Check enrollment status", exact: true }).click();
    await expect(page.getByText(/This enrollment token is no longer active/)).toBeVisible();
    await expect(input).not.toBeAttached();
    await page.getByRole("button", { name: "Done, close", exact: true }).click();
    const card = page.locator(`[data-agent-id="${id}"]`);
    await expect(card.getByText("online", { exact: true })).toBeVisible();
    await expect(card.getByText("http-json", { exact: true })).toBeVisible();
    await expect(card.getByText("0.7.0", { exact: true })).toBeVisible();
    const monitor = await page.request.post("/api/v1/monitors", {
      headers: { origin },
      data: { name: "Managed agent assignment", url: "https://example.com", agentId: id },
    });
    expect(monitor.status()).toBe(201);
    monitorId = (await monitor.json()).id;
    const unchanged = async () => {
      const result = await (await page.request.get(`/api/v1/monitors/${monitorId}`)).json();
      expect(result.agentId).toBe(id);
      expect(result.status).toBe("pending");
      expect(result.lastChecked).toBeNull();
      expect(
        (
          await page.request.post(`/api/v1/monitors/${monitorId}/test`, { headers: { origin } })
        ).status(),
      ).toBe(409);
    };
    updateAgent(id, "last_seen", Date.now() - 91000);
    await page.getByRole("button", { name: "Refresh agents", exact: true }).click();
    await expect(card.getByText("offline", { exact: true })).toBeVisible();
    await unchanged();
    await card
      .getByRole("button", { name: "Renew enrollment for Browser managed agent", exact: true })
      .click();
    await expect(page.getByText(/Stop the agent first/)).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(card.getByText("offline", { exact: true })).toBeVisible();
    await card
      .getByRole("button", { name: "Renew enrollment for Browser managed agent", exact: true })
      .click();
    const renewal = mutation(page, `/api/v1/agents/${id}/enrollment`);
    await page.getByRole("button", { name: "Confirm renewal", exact: true }).click();
    expect((await renewal).status()).toBe(200);
    const nextToken = await page.getByLabel("Enrollment token", { exact: true }).inputValue();
    expect(nextToken !== token).toBe(true);
    expect(
      (
        await page.request.post("/api/agent/heartbeat", {
          headers: { authorization: `Bearer ${session.credential}` },
          data: metadata,
        })
      ).status(),
    ).toBe(401);
    await unchanged();
    await page.getByRole("button", { name: "Done, close", exact: true }).click();
    await expect(card.getByText("pending", { exact: true })).toBeVisible();
    await card.getByRole("button", { name: "Revoke Browser managed agent", exact: true }).click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    const enrollment = await page.request.post("/api/agent/enroll", {
      data: { ...metadata, token: nextToken },
    });
    expect(enrollment.status()).toBe(201);
    const { credential } = await enrollment.json();
    await page.getByRole("button", { name: "Refresh agents", exact: true }).click();
    await expect(card.getByText("online", { exact: true })).toBeVisible();
    await card.getByRole("button", { name: "Revoke Browser managed agent", exact: true }).click();
    const revoked = mutation(page, `/api/v1/agents/${id}`, "DELETE");
    await page.getByRole("button", { name: "Confirm revocation", exact: true }).click();
    expect((await revoked).status()).toBe(200);
    await expect(page.getByRole("dialog")).not.toBeVisible();
    await expect(card.getByText("revoked", { exact: true })).toBeVisible();
    await expect(
      card.getByRole("button", { name: "Revoke Browser managed agent", exact: true }),
    ).toBeDisabled();
    expect(
      (
        await page.request.post("/api/agent/heartbeat", {
          headers: { authorization: `Bearer ${credential}` },
          data: metadata,
        })
      ).status(),
    ).toBe(401);
    await unchanged();
    await card
      .getByRole("button", { name: "Renew enrollment for Browser managed agent", exact: true })
      .click();
    await page.getByRole("button", { name: "Confirm renewal", exact: true }).click();
    await expect(page.getByLabel("Enrollment token", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Done, close", exact: true }).click();
    await expect(card.getByText("pending", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Agents", exact: true })).toBeVisible();
    await expect(page.getByLabel("Enrollment token", { exact: true })).not.toBeAttached();
    for (const value of [token, nextToken, credential, session.credential]) {
      await privateStorage(page, value);
      expect(logs.join(" ").includes(value)).toBe(false);
      expect(urls.join(" ").includes(value)).toBe(false);
      expect((await page.content()).includes(value)).toBe(false);
    }
  } finally {
    await page.request.delete(`/api/v1/agents/${id}`, { headers: { origin } });
    if (monitorId)
      await page.request.delete(`/api/v1/monitors/${monitorId}`, { headers: { origin } });
    await rm(directory, { recursive: true, force: true });
  }
});

test("enrollment secrets disappear on expiry, visibility loss and navigation without being recovered", async ({
  page,
}) => {
  await login(page);
  const origin = new URL(page.url()).origin;
  await page.getByRole("button", { name: "Add agent", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Disposable disclosure agent");
  const created = mutation(page, "/api/v1/agents");
  await page.getByRole("button", { name: "Create agent", exact: true }).click();
  const { id, expiresAt } = await (await created).json();
  const token = await page.getByLabel("Enrollment token", { exact: true }).inputValue();
  await page.clock.setFixedTime(new Date(expiresAt + 1000));
  await expect(page.getByText(/Enrollment token expired/)).toBeVisible();
  await expect(page.getByLabel("Enrollment token", { exact: true })).not.toBeAttached();
  await page.clock.setFixedTime(new Date());
  await page.getByRole("button", { name: "Done, close", exact: true }).click();
  updateAgent(id, "enrollment_expires_at", Date.now() - 1);
  await page.getByRole("button", { name: "Refresh agents", exact: true }).click();
  const card = page.locator(`[data-agent-id="${id}"]`);
  await expect(card.getByText("expired", { exact: true })).toBeVisible();
  await card
    .getByRole("button", { name: "Renew enrollment for Disposable disclosure agent", exact: true })
    .click();
  await page.getByRole("button", { name: "Confirm renewal", exact: true }).click();
  const nextToken = await page.getByLabel("Enrollment token", { exact: true }).inputValue();
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          throw new Error("denied");
        },
      },
    }),
  );
  await page.getByRole("button", { name: "Copy token", exact: true }).click();
  await expect(
    page.getByText("Copy failed. Select and copy the text manually.", { exact: true }),
  ).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByLabel("Enrollment token", { exact: true })).not.toBeAttached();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByText(/Enrollment token hidden or request interrupted/)).toBeVisible();
  await privateStorage(page, nextToken);
  await page.getByRole("button", { name: "Done, close", exact: true }).click();
  await card
    .getByRole("button", { name: "Renew enrollment for Disposable disclosure agent", exact: true })
    .click();
  await page.getByRole("button", { name: "Confirm renewal", exact: true }).click();
  await expect(page.getByLabel("Enrollment token", { exact: true })).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
  );
  await expect(page.getByLabel("Enrollment token", { exact: true })).not.toBeAttached();
  await page.getByRole("button", { name: "Done, close", exact: true }).click();
  await card
    .getByRole("button", { name: "Renew enrollment for Disposable disclosure agent", exact: true })
    .click();
  await page.getByRole("button", { name: "Confirm renewal", exact: true }).click();
  await expect(page.getByLabel("Enrollment token", { exact: true })).toBeVisible();
  await page.route("**/api/v1/agents", (route) =>
    route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Sign in required" } }),
    }),
  );
  await page.getByRole("button", { name: "Check enrollment status", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(page.getByLabel("Enrollment token", { exact: true })).not.toBeAttached();
  await page.unroute("**/api/v1/agents");
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Agents", exact: true })).toBeVisible();
  await expect(page.getByLabel("Enrollment token", { exact: true })).not.toBeAttached();
  expect((await page.content()).includes(token)).toBe(false);
  expect((await page.content()).includes(nextToken)).toBe(false);
  await page.request.delete(`/api/v1/agents/${id}`, { headers: { origin } });
});

test("a lost creation response is not retried and is recovered by deliberate enrollment renewal", async ({
  page,
}) => {
  await login(page);
  const origin = new URL(page.url()).origin;
  let posts = 0,
    id = "",
    lostToken = "";
  await page.route("**/api/v1/agents", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts++;
    const response = await route.fetch();
    const data = await response.json();
    id = data.id;
    lostToken = data.enrollmentToken;
    await route.abort("failed");
  });
  await page.getByRole("button", { name: "Add agent", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Lost response agent");
  await page.getByRole("button", { name: "Create agent", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("It may have succeeded");
  await expect(page.getByRole("alert")).toBeFocused();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Lost response agent");
  await expect(page.getByLabel("Enrollment token", { exact: true })).not.toBeAttached();
  expect(posts).toBe(1);
  await privateStorage(page, lostToken);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.unroute("**/api/v1/agents");
  const card = page.locator(`[data-agent-id="${id}"]`);
  await expect(card.getByText("pending", { exact: true })).toBeVisible();
  await card
    .getByRole("button", { name: "Renew enrollment for Lost response agent", exact: true })
    .click();
  await page.getByRole("button", { name: "Confirm renewal", exact: true }).click();
  await expect(page.getByLabel("Enrollment token", { exact: true })).toBeVisible();
  const nextToken = await page.getByLabel("Enrollment token", { exact: true }).inputValue();
  expect(nextToken !== lostToken).toBe(true);
  expect(
    (
      await page.request.post("/api/agent/enroll", { data: { ...metadata, token: lostToken } })
    ).status(),
  ).toBe(401);
  await page.getByRole("button", { name: "Done, close", exact: true }).click();
  await page.request.delete(`/api/v1/agents/${id}`, { headers: { origin } });
});

test("agent inventory handles loading, capacity, stale errors and mobile layout", async ({
  page,
}) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let mode: "empty" | "full" | "error" = "empty";
  const items: AgentView[] = Array.from({ length: 20 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    name: index === 0 ? "Long agent label ".repeat(5) : `Fixture agent ${index}`,
    capabilities: ["http", "tcp", "dns", "tls", "http-json"],
    version: "v".repeat(80),
    createdAt: 0,
    enrolledAt: 0,
    revokedAt: index === 0 ? 1 : null,
    lastSeen: 0,
    enrollmentExpiresAt: null,
    status: index === 0 ? "revoked" : "offline",
  }));
  await page.route("**/api/v1/agents", async (route) => {
    await gate;
    await route.fulfill({
      status: mode === "error" ? 503 : 200,
      contentType: "application/json",
      body: JSON.stringify(
        mode === "error"
          ? { error: { code: "INTERNAL", message: "Operation failed" } }
          : { items: mode === "full" ? items : [] },
      ),
    });
  });
  await login(page);
  await expect(page.getByText("Loading agents…", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add agent", exact: true })).toBeDisabled();
  release();
  await expect(
    page.getByText("No agents yet. Add an agent to generate a one-time enrollment token.", {
      exact: true,
    }),
  ).toBeVisible();
  mode = "full";
  await page.getByRole("button", { name: "Refresh agents", exact: true }).click();
  await expect(page.getByText(/Agent inventory is full/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Add agent", exact: true })).toBeDisabled();
  await expect(
    page.getByRole("button", { name: `Revoke ${items[0].name}`, exact: true }),
  ).toBeDisabled();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);
  mode = "error";
  await page.getByRole("button", { name: "Refresh agents", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Any displayed inventory may be outdated");
  await expect(page.getByRole("button", { name: "Add agent", exact: true })).toBeDisabled();
  await expect(page.locator("[data-agent-id]")).toHaveCount(20);
});
