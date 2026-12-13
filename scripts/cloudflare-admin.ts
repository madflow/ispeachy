import { hashPassword } from "better-auth/crypto";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

export async function bootstrapCloudflareAdministrator(options: {
  env: NodeJS.ProcessEnv;
  reset?: boolean;
  run?: (args: string[], env: NodeJS.ProcessEnv) => number | null;
}) {
  const { env } = options;
  const email = env.ADMIN_EMAIL?.toLowerCase(),
    password = env.ADMIN_PASSWORD;
  const configPath = env.ISPEACHY_CF_CONFIG,
    database = env.ISPEACHY_CF_DATABASE;
  // No implicit database names or source Wrangler templates: those contain build
  // placeholders, not the provisioned database ID.
  if (!configPath || !database)
    throw new Error(
      "Cloudflare bootstrap requires explicit ISPEACHY_CF_CONFIG and ISPEACHY_CF_DATABASE; normal bootstrap runs through pnpm deploy:cf",
    );
  const config = JSON.parse(readFileSync(configPath, "utf8")) as {
    account_id?: string;
    d1_databases?: { binding: string; database_name: string; database_id: string }[];
  };
  const binding = config.d1_databases?.find(
    (d) => d.binding === database || d.database_name === database,
  );
  if (
    !binding ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(binding.database_id) ||
    binding.database_id === "00000000-0000-0000-0000-000000000000"
  )
    throw new Error("Cloudflare bootstrap requires an explicit, provisioned D1 database ID");
  if (!env.CLOUDFLARE_ACCOUNT_ID || config.account_id !== env.CLOUDFLARE_ACCOUNT_ID)
    throw new Error("Cloudflare bootstrap account must match the explicit database configuration");
  if (!email || !password || password.length < 12 || password.length > 128)
    throw new Error("Set ADMIN_EMAIL and a 12–128 character ADMIN_PASSWORD");

  const quote = (v: string) => "'" + v.replaceAll("'", "''") + "'";
  const hash = await hashPassword(password),
    now = Date.now(),
    id = crypto.randomUUID();
  // Wrangler's D1 import provides the transaction. Never wrap import SQL in BEGIN/COMMIT.
  const statements = [
    `INSERT INTO user(id,name,email,email_verified,created_at,updated_at) SELECT ${quote(id)},'Administrator',${quote(email)},0,${now},${now} WHERE NOT EXISTS(SELECT 1 FROM user);`,
    `INSERT INTO account(id,account_id,provider_id,user_id,password,created_at,updated_at)
 SELECT ${quote(crypto.randomUUID())},id,'credential',id,${quote(hash)},${now},${now} FROM user
 WHERE email=${quote(email)} AND NOT EXISTS(SELECT 1 FROM account WHERE provider_id='credential');`,
    ...(options.reset
      ? [
          `UPDATE account SET password=${quote(hash)},updated_at=${now} WHERE provider_id='credential' AND user_id IN(SELECT id FROM user WHERE email=${quote(email)});`,
          `DELETE FROM session WHERE user_id IN(SELECT id FROM user WHERE email=${quote(email)});`,
        ]
      : []),
  ];
  const run =
    options.run ??
    ((args, environment) => spawnSync("pnpm", args, { env: environment, stdio: "inherit" }).status);
  const directory = mkdtempSync(join(tmpdir(), "ispeachy-admin-"));
  try {
    const file = join(directory, "bootstrap.sql");
    writeFileSync(file, statements.join("\n"), { mode: 0o600 });
    if (
      run(
        [
          "--filter",
          "@ispeachy/web",
          "exec",
          "wrangler",
          "d1",
          "execute",
          database,
          "--config",
          configPath,
          "--remote",
          "--file",
          file,
        ],
        env,
      ) !== 0
    )
      throw new Error("D1 administrator bootstrap failed");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { reset: { type: "boolean" } } });
  await bootstrapCloudflareAdministrator({ env: process.env, reset: values.reset });
  console.log(
    "Administrator bootstrap complete. Existing credentials are unchanged unless --reset was supplied.",
  );
}
