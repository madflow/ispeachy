import { test, expect } from "./fixtures";
test("tag/status filters limit bulk selection and atomic pause/resume", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  const origin = new URL(page.url()).origin;
  const create = async (name: string, tags: string[]) =>
    (await (
      await page.request.post("/api/v1/monitors", {
        headers: { origin },
        data: { name, url: "https://example.com", tags },
      })
    ).json()) as { id: string };
  const a = await create("Bulk frontend", ["organization-prod"]),
    b = await create("Bulk API", ["organization-prod"]),
    other = await create("Bulk database", ["organization-db"]);
  await page.reload();
  await page.getByRole("combobox", { name: "Filter by tag", exact: true }).click();
  await page.getByRole("option", { name: "organization-prod", exact: true }).click();
  await expect(
    page.getByRole("checkbox", { name: "Select monitor: Bulk database", exact: true }),
  ).not.toBeVisible();
  await page.getByRole("checkbox", { name: "Select visible monitors", exact: true }).check();
  await expect(page.getByText("2 selected · 2 shown", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Pause selected", exact: true }).click();
  await expect(page.getByText("0 selected · 2 shown", { exact: true })).toBeVisible();
  const detail = async (id: string) =>
    (await (await page.request.get("/api/v1/monitors/" + id)).json()) as { paused: boolean };
  expect((await detail(a.id)).paused).toBe(true);
  expect((await detail(b.id)).paused).toBe(true);
  expect((await detail(other.id)).paused).toBe(false);
  await page.getByRole("combobox", { name: "Filter by status", exact: true }).click();
  await page.getByRole("option", { name: "Paused", exact: true }).click();
  await page.getByRole("checkbox", { name: "Select visible monitors", exact: true }).check();
  await page.getByLabel("Search monitors", { exact: true }).fill("Bulk API");
  await expect(page.getByText("0 selected · 1 shown", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Resume selected", exact: true })).toBeDisabled();
  await page.getByRole("checkbox", { name: "Select visible monitors", exact: true }).check();
  await page.getByRole("button", { name: "Resume selected", exact: true }).click();
  await expect(page.getByText("0 selected · 0 shown", { exact: true })).toBeVisible();
  expect((await detail(b.id)).paused).toBe(false);
  expect((await detail(a.id)).paused).toBe(true);
  for (const m of [a, b, other])
    expect(
      (await page.request.delete("/api/v1/monitors/" + m.id, { headers: { origin } })).ok(),
    ).toBe(true);
});
