import { test, expect } from "./fixtures";
test.use({ trace: "off", screenshot: "off", video: "off" });
test("private monitor saves abort on close, ignore late responses and retain drafts after a bounded lost response without automatic retries", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  let requests = 0,
    aborted = 0;
  const releases: (() => void)[] = [];
  page.on("requestfailed", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/monitors")
      aborted++;
  });
  await page.route("**/api/v1/monitors", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    requests++;
    await new Promise<void>((resolve) => releases.push(resolve));
    await route.fulfill({ status: 201, json: { id: "ignored-late-monitor" } }).catch(() => {});
  });
  const draft = async () => {
    await page.getByRole("button", { name: "Add monitor", exact: true }).click();
    await page.getByLabel("Name", { exact: true }).fill("Private save lifecycle");
    await page.getByRole("combobox", { name: "Monitor type", exact: true }).click();
    await page.getByRole("option", { name: "WebSocket", exact: true }).click();
    await page.getByLabel("WebSocket URL", { exact: true }).fill("wss://service.example/socket");
    await page.getByRole("combobox", { name: "WebSocket check", exact: true }).click();
    await page.getByRole("option", { name: "First text message", exact: true }).click();
    await page.getByRole("checkbox", { name: "Send a text message", exact: true }).check();
    await page.getByLabel("Text to send", { exact: true }).fill("private request sentinel");
    await page.getByLabel("Expected text", { exact: true }).fill("private expected sentinel");
  };
  try {
    await draft();
    await page.getByRole("button", { name: "Save monitor", exact: true }).click();
    await expect.poll(() => requests).toBe(1);
    await expect(page.getByRole("button", { name: "Saving…", exact: true })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).not.toBeVisible();
    releases[0]();
    await expect.poll(() => aborted).toBe(1);
    await expect(page.getByRole("dialog")).not.toBeVisible();
    await draft();
    await page.clock.install();
    await page.getByRole("button", { name: "Save monitor", exact: true }).click();
    await expect.poll(() => requests).toBe(2);
    await page.clock.runFor(10001);
    await expect(
      page
        .getByText(
          "Saving timed out and may have completed. Refresh monitors before trying again.",
          { exact: true },
        )
        .first(),
    ).toBeVisible();
    await expect(page.getByLabel("Text to send", { exact: true })).toHaveValue(
      "private request sentinel",
    );
    await expect(page.getByLabel("Expected text", { exact: true })).toHaveValue(
      "private expected sentinel",
    );
    await expect(page.getByRole("button", { name: "Save monitor", exact: true })).toBeEnabled();
    expect(requests).toBe(2);
    await page.keyboard.press("Escape");
    releases[1]();
    await expect(page.getByRole("dialog")).not.toBeVisible();
    expect(
      await page.evaluate(() =>
        JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
      ),
    ).not.toMatch(/private request sentinel|private expected sentinel/);
  } finally {
    for (const release of releases) release();
  }
});
