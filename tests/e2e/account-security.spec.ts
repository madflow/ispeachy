import { symmetricDecrypt } from "better-auth/crypto";
import { createAuth } from "../../packages/auth/src/index";
import { nodeStore } from "../../packages/db/src/node";
import { test, expect } from "./fixtures";

test.use({ trace: "off", screenshot: "off", video: "off" });
test("enrolls an authenticator, recovers a login and disables the second factor", async ({
  page,
  baseURL,
}) => {
  const store = nodeStore("data/e2e.sqlite");
  const secret = "e2e-auth-secret-at-least-thirty-two-characters";
  const adminEmail = "admin@example.com";
  const auth = createAuth(store.db, { secret, url: baseURL!, adminEmail });
  const password = () =>
    page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  const signIn = async () => {
    await page.getByLabel("Email", { exact: true }).fill(adminEmail);
    await password();
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
  };
  try {
    await page.goto("/settings");
    await signIn();
    const enable = page.getByRole("button", { name: "Set up two-factor authentication" });
    await expect(enable).toBeVisible();
    await password();
    await enable.click();
    const input = page.getByLabel("Authenticator code", { exact: true });
    await expect(input).toBeVisible();
    const recovery = (await page.locator("form code").last().innerText()).split("\n")[0]!;
    const factor = (await store.db.query.twoFactor.findFirst())!;
    const raw = await symmetricDecrypt({ key: secret, data: factor.secret });
    const { code } = await auth.api.generateTOTP({ body: { secret: raw } });
    await input.fill(code);
    await input.press("Enter");
    const disable = page.getByRole("button", { name: "Disable two-factor authentication" });
    await expect(disable).toBeVisible();
    await page.getByRole("button", { name: "Sign out" }).click();
    await signIn();
    const challenge = page.getByLabel("Authenticator or recovery code");
    await challenge.fill(recovery);
    await challenge.press("Enter");
    await expect(disable).toBeVisible();
    await password();
    await disable.click();
    await expect(enable).toBeVisible();
  } finally {
    store.sqlite.exec("DELETE FROM two_factor; UPDATE user SET two_factor_enabled=0");
    store.sqlite.close();
  }
});
