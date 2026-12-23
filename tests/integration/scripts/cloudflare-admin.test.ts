import { expect, it } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import { verifyPassword } from "better-auth/crypto";
import { bootstrapCloudflareAdministrator } from "../../../scripts/cloudflare-admin";
import { fixture } from "../../../tests/support/database";

const account = "a".repeat(32);
const databaseId = "11111111-1111-4111-8111-111111111111";
const env = {
  CLOUDFLARE_ACCOUNT_ID: account,
  ADMIN_EMAIL: "o'brien@example.com",
  ADMIN_PASSWORD: "test-bootstrap-password-123",
};
const target = { env, account, databaseId };

it.each([undefined, "b".repeat(32)])(
  "rejects a missing or mismatched account %s",
  async (account) => {
    await expect(bootstrapCloudflareAdministrator({ ...target, account })).rejects.toThrow(
      "matching CLOUDFLARE_ACCOUNT_ID",
    );
  },
);
it.each([undefined, "00000000-0000-0000-0000-000000000000", "placeholder"])(
  "rejects unprovisioned database ID %s",
  async (databaseId) => {
    await expect(bootstrapCloudflareAdministrator({ ...target, databaseId })).rejects.toThrow(
      "provisioned D1 database ID",
    );
  },
);
it("keeps bootstrap idempotent and only resets password/sessions explicitly", async () => {
  const store = fixture();
  const files: string[] = [];
  const run = (args: string[]) => {
    expect(args.slice(0, -1)).toEqual([
      "--filter",
      "@ispeachy/web",
      "exec",
      "cf",
      "d1",
      "raw",
      databaseId,
      "--body:file",
    ]);
    const path = args.at(-1)!;
    files.push(path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const body = readFileSync(path, "utf8");
    expect(body).not.toContain(env.ADMIN_PASSWORD);
    const { batch } = JSON.parse(body) as { batch: { sql: string; params: string[] }[] };
    store.sqlite.transaction(() => {
      for (const { sql, params } of batch) {
        expect(sql).not.toContain(env.ADMIN_EMAIL);
        store.sqlite.prepare(sql).run(...params);
      }
    })();
    return JSON.stringify(batch.map(() => ({ success: true })));
  };
  try {
    await bootstrapCloudflareAdministrator({ ...target, run });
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
    await bootstrapCloudflareAdministrator({ ...target, env: changed, run });
    expect(store.sqlite.prepare("SELECT password FROM account").get()).toEqual({
      password: first.password,
    });
    expect(store.sqlite.prepare("SELECT count(*) AS n FROM user").get()).toEqual({ n: 1 });
    expect(store.sqlite.prepare("SELECT count(*) AS n FROM session").get()).toEqual({ n: 1 });
    await bootstrapCloudflareAdministrator({ ...target, env: changed, reset: true, run });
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
it.each(["private-error", "[]", '[{"success":true},{"success":false}]'])(
  "rejects invalid batch output and removes the private request file: %s",
  async (output) => {
    let file = "";
    await expect(
      bootstrapCloudflareAdministrator({
        ...target,
        run: (args) => {
          file = args.at(-1)!;
          return output;
        },
      }),
    ).rejects.toThrow(/^D1 administrator bootstrap failed$/);
    expect(existsSync(file)).toBe(false);
  },
);
