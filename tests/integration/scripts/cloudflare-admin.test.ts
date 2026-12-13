import { afterEach, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyPassword } from "better-auth/crypto";
import { bootstrapCloudflareAdministrator } from "../../../scripts/cloudflare-admin";
import { fixture } from "../../../tests/support/database";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));
function target(databaseId = "11111111-1111-4111-8111-111111111111") {
  const root = mkdtempSync(join(tmpdir(), "ispeachy-admin-test-"));
  roots.push(root);
  const config = join(root, "wrangler.json");
  const accountId = "a".repeat(32);
  writeFileSync(
    config,
    JSON.stringify({
      account_id: accountId,
      d1_databases: [{ binding: "DB", database_name: "ispeachy", database_id: databaseId }],
    }),
  );
  return {
    env: {
      CLOUDFLARE_ACCOUNT_ID: accountId,
      ISPEACHY_CF_CONFIG: config,
      ISPEACHY_CF_DATABASE: "DB",
      ADMIN_EMAIL: "admin@example.com",
      ADMIN_PASSWORD: "test-bootstrap-password-123",
    },
  };
}
it("rejects implicit database targeting before running Wrangler", async () => {
  await expect(
    bootstrapCloudflareAdministrator({
      env: { ADMIN_EMAIL: "admin@example.com", ADMIN_PASSWORD: "test-password-123" },
      run: () => {
        throw new Error("must not run");
      },
    }),
  ).rejects.toThrow("explicit ISPEACHY_CF_CONFIG");
});
it.each(["00000000-0000-0000-0000-000000000000", "placeholder"])(
  "rejects unprovisioned database ID %s",
  async (id) => {
    await expect(
      bootstrapCloudflareAdministrator({
        ...target(id),
        run: () => {
          throw new Error("must not run");
        },
      }),
    ).rejects.toThrow("provisioned D1 database ID");
  },
);
it("rejects a missing binding or mismatched account", async () => {
  const { env } = target();
  await expect(
    bootstrapCloudflareAdministrator({ env: { ...env, ISPEACHY_CF_DATABASE: "missing" } }),
  ).rejects.toThrow("provisioned D1 database ID");
  await expect(
    bootstrapCloudflareAdministrator({ env: { ...env, CLOUDFLARE_ACCOUNT_ID: "b".repeat(32) } }),
  ).rejects.toThrow("account must match");
});
it("keeps bootstrap idempotent and only resets password/sessions explicitly", async () => {
  const { env } = target(),
    store = fixture();
  const files: string[] = [];
  const run = (args: string[]) => {
    expect(args).toContain("--remote");
    expect(args).toContain("--config");
    const path = args[args.indexOf("--file") + 1];
    files.push(path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const sql = readFileSync(path, "utf8");
    expect(sql).not.toContain(env.ADMIN_PASSWORD);
    expect(sql).not.toContain("BEGIN TRANSACTION");
    expect(sql).not.toContain("COMMIT");
    store.sqlite.exec(sql);
    return 0;
  };
  try {
    await bootstrapCloudflareAdministrator({ env, run });
    const first = store.sqlite.prepare("SELECT user_id,password FROM account").get() as {
      user_id: string;
      password: string;
    };
    expect(await verifyPassword({ hash: first.password, password: env.ADMIN_PASSWORD })).toBe(true);
    store.sqlite
      .prepare(
        "INSERT INTO session(id,expires_at,token,created_at,updated_at,user_id) VALUES('session',0,'token',0,0,?)",
      )
      .run(first.user_id);
    const changed = { ...env, ADMIN_PASSWORD: "different-test-password-123" };
    await bootstrapCloudflareAdministrator({ env: changed, run });
    expect(store.sqlite.prepare("SELECT password FROM account").get()).toEqual({
      password: first.password,
    });
    expect(store.sqlite.prepare("SELECT count(*) AS n FROM user").get()).toEqual({ n: 1 });
    expect(store.sqlite.prepare("SELECT count(*) AS n FROM session").get()).toEqual({ n: 1 });
    await bootstrapCloudflareAdministrator({ env: changed, reset: true, run });
    const updated = store.sqlite.prepare("SELECT password FROM account").get() as {
      password: string;
    };
    expect(await verifyPassword({ hash: updated.password, password: changed.ADMIN_PASSWORD })).toBe(
      true,
    );
    expect(store.sqlite.prepare("SELECT count(*) AS n FROM session").get()).toEqual({ n: 0 });
    expect(files.every((path) => !existsSync(path))).toBe(true);
  } finally {
    store.sqlite.close();
  }
});
it("removes private SQL files after bootstrap failure", async () => {
  let file = "";
  await expect(
    bootstrapCloudflareAdministrator({
      ...target(),
      run: (args) => {
        file = args[args.indexOf("--file") + 1];
        return 1;
      },
    }),
  ).rejects.toThrow("administrator bootstrap failed");
  expect(existsSync(file)).toBe(false);
});
