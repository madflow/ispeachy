import { test, expect } from "./fixtures";
test("administrator selects, validates and clears alert dependencies without changing monitor config", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  const origin = new URL(page.url()).origin;
  const create = async (name: string) =>
    (await (
      await page.request.post("/api/v1/monitors", {
        headers: { origin },
        data: { name, url: "https://example.com" },
      })
    ).json()) as { id: string };
  const parent = await create("Dependency parent"),
    child = await create("Dependency child");
  await page.goto("/monitors/" + child.id);
  const section = page.getByRole("region", { name: "Monitor dependencies" });
  await expect(section).toBeVisible();
  await section.getByRole("checkbox", { name: "Parent: Dependency parent", exact: true }).check();
  await section.getByRole("button", { name: "Save dependencies", exact: true }).click();
  await expect(
    section.getByRole("button", { name: "Save dependencies", exact: true }),
  ).toBeDisabled();
  await page.reload();
  await expect(
    section.getByRole("checkbox", { name: "Parent: Dependency parent", exact: true }),
  ).toBeChecked();
  expect(
    (
      await page.request.put("/api/v1/monitors/" + parent.id + "/dependencies", {
        headers: { origin },
        data: { parentIds: [child.id] },
      })
    ).status(),
  ).toBe(409);
  await section.getByRole("button", { name: "Clear parents", exact: true }).click();
  await section.getByRole("button", { name: "Save dependencies", exact: true }).click();
  await expect(
    section.getByRole("button", { name: "Save dependencies", exact: true }),
  ).toBeDisabled();
  expect(
    await (await page.request.get("/api/v1/monitors/" + child.id + "/dependencies")).json(),
  ).toMatchObject({ parentIds: [] });
  for (const m of [parent, child])
    expect(
      (await page.request.delete("/api/v1/monitors/" + m.id, { headers: { origin } })).ok(),
    ).toBe(true);
});
