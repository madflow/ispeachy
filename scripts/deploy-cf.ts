import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { deploymentEnvironment } from "./cloudflare-environment";
import { cloudflareOrigin } from "./cloudflare-origin";
import { cloudflareAuthentication } from "./cloudflare-auth";
import { databaseName, placeholderDatabaseId, workerName } from "../apps/web/cloudflare-target";

export { deploymentEnvironment } from "./cloudflare-environment";
type Runner = (args: string[], env: NodeJS.ProcessEnv, quiet?: boolean) => Promise<string>;

function runPnpm(
  root: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  quiet = false,
): Promise<string> {
  return new Promise((done, reject) => {
    const child = spawn("pnpm", args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (!quiet) process.stdout.write(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (!quiet) process.stderr.write(chunk);
    });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? done(output) : reject(new Error("Deployment command failed (" + code + ")")),
    );
  });
}

function provisionedId(database: { name: string; uuid: string }) {
  if (database.name !== databaseName) throw new Error("D1 returned an unexpected database name");
  const id = database.uuid;
  if (
    typeof id !== "string" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ||
    id === placeholderDatabaseId
  )
    throw new Error("D1 returned an invalid database ID");
  return id;
}

export async function deployCloudflare(options: {
  root: string;
  env: NodeJS.ProcessEnv;
  dryRun?: boolean;
  create?: boolean;
  run?: Runner;
  fetcher?: typeof fetch;
  log?: (message: string) => void;
}): Promise<string> {
  const { root } = options;
  const env: NodeJS.ProcessEnv = {
    ...options.env,
    CI: "true",
    DO_NOT_TRACK: "1",
    WRANGLER_SEND_ERROR_REPORTS: "false",
    ISPEACHY_TARGET: "cloudflare",
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
  };
  const run =
    options.run ?? ((args, environment, quiet) => runPnpm(root, args, environment, quiet));
  const log = options.log ?? console.log;
  const d1 = ["--filter", "@ispeachy/web", "exec", "cf", "d1"];
  const authentication = await cloudflareAuthentication(env, run);
  env.CLOUDFLARE_ACCOUNT_ID = authentication.accountId;
  env.CLOUDFLARE_API_TOKEN = authentication.token;
  const origin = await cloudflareOrigin(env, workerName, options.fetcher);
  const databases = JSON.parse(
    await run([...d1, "list", "--name", databaseName], env, true).catch(() => {
      throw new Error(
        "Cannot list D1 databases. Check the account and D1 permissions, then run make cf-login or set CLOUDFLARE_API_TOKEN",
      );
    }),
  ) as { name: string; uuid: string }[];
  const matches = databases.filter((d) => d.name === databaseName);
  if (matches.length > 1) throw new Error("Ambiguous D1 database name; refusing deployment");
  let databaseId = matches.length ? provisionedId(matches[0]) : undefined;
  if (!databaseId && !options.create)
    throw new Error(
      `D1 database "${databaseName}" not found in account ${authentication.accountId}. Check the target. For a new installation only, use --create (make: CREATE_D1=1).`,
    );
  const mode = env.EGRESS_MODE ?? "native";
  const build = (id: string) => {
    const buildEnv: NodeJS.ProcessEnv = {
      ...env,
      ISPEACHY_CF_DEPLOY_BUILD: "1",
      ISPEACHY_CF_DATABASE_ID: id,
      BETTER_AUTH_URL: origin,
      EGRESS_MODE: mode,
    };
    for (const key of [
      "ADMIN_PASSWORD",
      "BETTER_AUTH_SECRET",
      "ENCRYPTION_KEY",
      "EGRESS_GATEWAY_TOKEN",
      "CLOUDFLARE_API_TOKEN",
    ])
      delete buildEnv[key];
    log("[deploy:cf] Building application, probe and documentation.");
    return run(["build"], buildEnv);
  };
  await build(databaseId ?? placeholderDatabaseId);
  if (!databaseId && !options.dryRun) {
    databaseId = provisionedId(
      JSON.parse(await run([...d1, "create", "--name", databaseName], env, true)),
    );
    await build(databaseId);
  }
  if (!databaseId)
    log(
      "[deploy:cf] Dry run: D1 would be created; using the build placeholder for packaging only.",
    );
  log(
    `[deploy:cf] Target: ${env.CLOUDFLARE_ACCOUNT_ID} / ${workerName} / D1 ${databaseId ?? "not yet provisioned"}`,
  );
  const directory = mkdtempSync(join(tmpdir(), "ispeachy-deploy-"));
  try {
    if (!options.dryRun && databaseId) {
      await run(
        [
          ...d1,
          "migrations",
          "apply",
          databaseId,
          "--dir",
          resolve(root, "packages/db/migrations"),
        ],
        env,
      );
      await run(
        [
          "bootstrap:cloudflare",
          "--account",
          authentication.accountId,
          "--database-id",
          databaseId,
        ],
        env,
      );
    }
    const appSecrets: Record<string, string> = {
      BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET!,
      ENCRYPTION_KEY: env.ENCRYPTION_KEY!,
    };
    const probeSecrets: Record<string, string> = {};
    if (mode === "gateway") {
      appSecrets.EGRESS_GATEWAY_TOKEN = env.EGRESS_GATEWAY_TOKEN!;
      probeSecrets.EGRESS_GATEWAY_TOKEN = env.EGRESS_GATEWAY_TOKEN!;
    }
    for (const [worker, secrets] of [
      ["probe", probeSecrets],
      ["web", appSecrets],
    ] as const) {
      const file = join(directory, worker + ".json");
      writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
      const args = [
        "--filter",
        "@ispeachy/" + worker,
        "exec",
        "cf",
        "deploy",
        "--prebuilt",
        "--mode",
        "production",
        "--provision=false",
        "--secrets-file",
        file,
      ];
      if (options.dryRun) args.push("--dry-run");
      await run(args, env);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  log(
    options.dryRun
      ? "[deploy:cf] Packaging validated; no cloud changes or migrations applied."
      : "[deploy:cf] Deployed: " + origin,
  );
  return origin;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({
    options: {
      "env-file": { type: "string", default: ".env.cloudflare" },
      "dry-run": { type: "boolean" },
      create: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help)
    console.log(
      "pnpm deploy:cf [--dry-run] [--create] [--env-file path]\nBuild, migrate, bootstrap and deploy via cf. Requires an existing D1 database unless --create is supplied. --dry-run only reads cloud metadata and validates packaging.",
    );
  else {
    let env: NodeJS.ProcessEnv | undefined;
    try {
      const root = fileURLToPath(new URL("../", import.meta.url));
      env = deploymentEnvironment(root, values["env-file"]);
      await deployCloudflare({
        root,
        env,
        dryRun: values["dry-run"],
        create: values.create,
      });
    } catch (error) {
      let message = error instanceof Error ? error.message : "Deployment failed";
      for (const key of [
        "CLOUDFLARE_API_TOKEN",
        "ADMIN_PASSWORD",
        "BETTER_AUTH_SECRET",
        "ENCRYPTION_KEY",
        "EGRESS_GATEWAY_TOKEN",
      ])
        if (env?.[key]) message = message.replaceAll(env[key]!, "[redacted]");
      console.error("[deploy:cf] " + message);
      console.error(
        "Fix the cause and rerun. Worker releases do not roll back database migrations.",
      );
      process.exitCode = 1;
    }
  }
}
