import { hashPassword } from "better-auth/crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { placeholderDatabaseId } from "../apps/web/cloudflare-target";

export async function bootstrapCloudflareAdministrator(options: {
  env: NodeJS.ProcessEnv;
  account?: string;
  databaseId?: string;
  reset?: boolean;
  run?: (args: string[], env: NodeJS.ProcessEnv) => string;
}) {
  const { env, databaseId, account } = options;
  if (!account || !/^[a-f0-9]{32}$/i.test(account) || account !== env.CLOUDFLARE_ACCOUNT_ID)
    throw new Error(
      "Cloudflare bootstrap requires an explicit --account matching CLOUDFLARE_ACCOUNT_ID",
    );
  if (
    !databaseId ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(databaseId) ||
    databaseId === placeholderDatabaseId
  )
    throw new Error("Cloudflare bootstrap requires a provisioned D1 database ID (--database-id)");

  const email = env.ADMIN_EMAIL?.toLowerCase(),
    password = env.ADMIN_PASSWORD;
  if (!email || !password || password.length < 12 || password.length > 128)
    throw new Error("Set ADMIN_EMAIL and a 12–128 character ADMIN_PASSWORD");

  const hash = await hashPassword(password),
    now = String(Date.now());
  const batch = [
    {
      sql: "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) SELECT ?,'Administrator',?,0,?,? WHERE NOT EXISTS(SELECT 1 FROM user)",
      params: [crypto.randomUUID(), email, now, now],
    },
    {
      sql: "INSERT INTO account(id,account_id,provider_id,user_id,password,created_at,updated_at) SELECT ?,id,'credential',id,?,?,? FROM user WHERE email=? AND NOT EXISTS(SELECT 1 FROM account WHERE provider_id='credential')",
      params: [crypto.randomUUID(), hash, now, now, email],
    },
  ];
  if (options.reset) {
    batch.push(
      {
        sql: "UPDATE account SET password=?,updated_at=? WHERE provider_id='credential' AND user_id IN(SELECT id FROM user WHERE email=?)",
        params: [hash, now, email],
      },
      {
        sql: "DELETE FROM session WHERE user_id IN(SELECT id FROM user WHERE email=?)",
        params: [email],
      },
    );
  }
  const run =
    options.run ??
    ((args, environment) => {
      const result = spawnSync("pnpm", args, {
        env: environment,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (result.status !== 0) throw new Error("D1 request failed");
      return result.stdout;
    });
  const directory = mkdtempSync(join(tmpdir(), "ispeachy-admin-"));
  try {
    const file = join(directory, "bootstrap.json");
    writeFileSync(file, JSON.stringify({ batch }), { mode: 0o600 });
    const results = JSON.parse(
      run(
        ["--filter", "@ispeachy/web", "exec", "cf", "d1", "raw", databaseId, "--body:file", file],
        env,
      ),
    );
    if (
      !Array.isArray(results) ||
      results.length !== batch.length ||
      results.some((result) => result?.success !== true)
    )
      throw new Error("Incomplete batch");
  } catch {
    // Never echo SQL parameters or raw CLI errors.
    throw new Error("D1 administrator bootstrap failed");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({
    options: {
      reset: { type: "boolean" },
      account: { type: "string" },
      "database-id": { type: "string" },
    },
  });
  await bootstrapCloudflareAdministrator({
    env: process.env,
    reset: values.reset,
    account: values.account,
    databaseId: values["database-id"],
  });
  console.log(
    "Administrator bootstrap complete. Existing credentials are unchanged unless --reset was supplied.",
  );
}
