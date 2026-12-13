import { test, expect } from "./fixtures";
test("published page offers a safely rendered embeddable badge; drafts remain unavailable", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  const origin = new URL(page.url()).origin;
  const m = (await (
    await page.request.post("/api/v1/monitors", {
      headers: { origin },
      data: { name: "Badge monitor", url: "https://example.com" },
    })
  ).json()) as { id: string };
  const title = "Badge <script>bad()</script>";
  const data = { slug: "badge-browser", title, monitorIds: [m.id], published: true };
  const p = (await (
    await page.request.post("/api/v1/pages", { headers: { origin }, data })
  ).json()) as { id: string };
  const badge = "/api/public/status/badge-browser/badge.svg";
  await page.goto("/status-pages");
  await expect(page.locator('a[href="' + badge + '"]')).toBeVisible();
  await expect(page.locator('a[href="/api/public/status/badge-browser/metrics"]')).toBeVisible();
  expect(
    await (await page.request.get("/api/public/status/badge-browser/metrics")).text(),
  ).toContain("ispeachy_monitor_state");
  await page.goto(badge);
  await expect(page.locator("svg")).toHaveAttribute("role", "img");
  await expect(page.locator("svg > title")).toHaveText(title + ": unknown");
  await expect(page.locator("script")).toHaveCount(0);
  await page.goto("/status/badge-browser");
  await page.evaluate((src) => {
    const image = document.createElement("img");
    image.src = src;
    image.alt = "Embedded status badge";
    document.body.appendChild(image);
  }, badge);
  await expect(page.getByAltText("Embedded status badge")).toBeVisible();
  await expect
    .poll(() =>
      page
        .getByAltText("Embedded status badge")
        .evaluate((img) => (img as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  expect(
    (
      await page.request.put("/api/v1/pages/" + p.id, {
        headers: { origin },
        data: { ...data, published: false },
      })
    ).ok(),
  ).toBe(true);
  expect((await page.request.get(badge)).status()).toBe(404);
  expect((await page.request.get("/api/public/status/badge-browser/metrics")).status()).toBe(404);
  expect((await page.request.delete("/api/v1/pages/" + p.id, { headers: { origin } })).ok()).toBe(
    true,
  );
  expect(
    (await page.request.delete("/api/v1/monitors/" + m.id, { headers: { origin } })).ok(),
  ).toBe(true);
});
