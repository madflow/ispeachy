import { expect, it, vi } from "vitest";
import { cloudflareAuthentication } from "./cloudflare-auth";
import { deploymentEnvironment } from "./cloudflare-environment";

const accountId = "a".repeat(32);
it("allows OAuth without an API token or account ID in deployment configuration", () => {
  expect(
    deploymentEnvironment("/unused", "missing", {
      ADMIN_EMAIL: "admin@example.com",
      ADMIN_PASSWORD: "long-test-password",
      BETTER_AUTH_SECRET: "x".repeat(32),
      ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
    }),
  ).not.toHaveProperty("CLOUDFLARE_API_TOKEN");
});
it("discovers a sole OAuth account and captures the token only through quiet commands", async () => {
  const run = vi.fn(async (args: string[], env: NodeJS.ProcessEnv, quiet?: boolean) => {
    expect(quiet).toBe(true);
    if (args.includes("wrangler")) {
      expect(env.CLOUDFLARE_API_TOKEN).toBeUndefined();
      expect(args.slice(3)).toEqual(["wrangler", "auth", "token", "--json"]);
      return JSON.stringify({ type: "oauth", token: "test-oauth-secret" });
    }
    expect(args.slice(3)).toEqual(["cf", "accounts", "list", "--per-page", "2"]);
    expect(env.CLOUDFLARE_API_TOKEN).toBe("test-oauth-secret");
    return JSON.stringify([{ id: accountId, name: "test" }]);
  });
  expect(await cloudflareAuthentication({}, run)).toEqual({
    accountId,
    token: "test-oauth-secret",
  });
  expect(run).toHaveBeenCalledTimes(2);
});
it("uses an explicit CI token/account without touching OAuth credentials", async () => {
  const run = vi.fn();
  expect(
    await cloudflareAuthentication(
      { CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: "ci-secret" },
      run,
    ),
  ).toEqual({ accountId, token: "ci-secret" });
  expect(run).not.toHaveBeenCalled();
});
it.each([{ accounts: [] }, { accounts: [{ id: accountId }, { id: "b".repeat(32) }] }])(
  "requires selection unless exactly one account is accessible (%j)",
  async ({ accounts }) => {
    const run = vi.fn(async () => JSON.stringify(accounts));
    await expect(
      cloudflareAuthentication({ CLOUDFLARE_API_TOKEN: "ci-secret" }, run),
    ).rejects.toThrow("Set CLOUDFLARE_ACCOUNT_ID");
  },
);
it("reports expired/missing authentication without leaking credential output", async () => {
  const run = vi.fn(async () => {
    throw new Error("private-oauth-secret");
  });
  await expect(cloudflareAuthentication({ CLOUDFLARE_ACCOUNT_ID: accountId }, run)).rejects.toThrow(
    "Unable to obtain Wrangler authentication",
  );
});
it("does not leak malformed token JSON through parsing diagnostics", async () => {
  const run = vi.fn(async () => "private-oauth-secret");
  await expect(cloudflareAuthentication({ CLOUDFLARE_ACCOUNT_ID: accountId }, run)).rejects.toThrow(
    "Unable to obtain Wrangler authentication",
  );
});
it("rejects malformed account IDs", async () => {
  const run = vi.fn(async () => JSON.stringify([{ id: "bad" }]));
  await expect(
    cloudflareAuthentication({ CLOUDFLARE_API_TOKEN: "ci-secret" }, run),
  ).rejects.toThrow("Invalid Cloudflare account ID");
});
