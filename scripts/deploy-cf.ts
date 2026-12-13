import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { deploymentEnvironment } from "./cloudflare-environment";
import { cloudflareOrigin } from "./cloudflare-origin";
import { cloudflareAuthentication } from "./cloudflare-auth";

export { deploymentEnvironment } from "./cloudflare-environment";
type Runner = (args: string[], env: NodeJS.ProcessEnv, quiet?: boolean) => Promise<string>;
type WorkerConfig = {
  name: string;
  account_id?: string;
  vars?: Record<string, string>;
  d1_databases: {
    binding: string;
    database_name: string;
    database_id: string;
    migrations_dir?: string;
  }[];
  [key: string]: unknown;
};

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

// Wrangler owns packaging and Worker configuration. Only provisioned IDs and
// deployment environment values are overlaid on the framework-generated config.
export async function deployCloudflare(options: {
  root: string;
  env: NodeJS.ProcessEnv;
  dryRun?: boolean;
  existing?: boolean;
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
  const web = ["--filter", "@ispeachy/web", "exec", "wrangler"];
  const probe = ["--filter", "@ispeachy/probe", "exec", "wrangler"];
  log("[deploy:cf] Building application, probe and documentation.");
  await run(["build"], env);
  const configPath = resolve(root, "apps/web/dist/server/wrangler.json");
  const config = JSON.parse(readFileSync(configPath, "utf8")) as WorkerConfig;
  const binding = config.d1_databases?.find((d) => d.binding === "DB");
  if (!config.name || !binding?.database_name)
    throw new Error("Built config must declare a Worker name and DB database binding");
  const authentication = await cloudflareAuthentication(env, run);
  env.CLOUDFLARE_ACCOUNT_ID = authentication.accountId;
  const origin = await cloudflareOrigin(
    { ...env, CLOUDFLARE_API_TOKEN: authentication.token },
    config.name,
    options.fetcher,
  );
  const list = async () => {
    const databases = JSON.parse(await run([...web, "d1", "list", "--json"], env, true)) as {
      name: string;
      uuid: string;
    }[];
    const matches = databases.filter((d) => d.name === binding.database_name);
    if (matches.length > 1) throw new Error("Ambiguous D1 database name; refusing deployment");
    return matches[0];
  };
  let database = await list();
  if (!database && options.existing)
    throw new Error("Existing D1 database not found; refusing to create a replacement");
  if (!database && !options.dryRun) {
    await run([...web, "d1", "create", binding.database_name, "--update-config=false"], env);
    database = await list();
    if (!database)
      throw new Error("Created D1 database was not found; rerun after checking the account");
  }
  if (database) {
    if (
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(database.uuid) ||
      database.uuid === "00000000-0000-0000-0000-000000000000"
    )
      throw new Error("D1 returned an invalid database ID");
    binding.database_id = database.uuid;
  } else
    log(
      "[deploy:cf] Dry run: D1 would be created; using the build placeholder for packaging only.",
    );
  config.account_id = env.CLOUDFLARE_ACCOUNT_ID;
  const mode = env.EGRESS_MODE ?? "native";
  config.vars = {
    ...config.vars,
    ADMIN_EMAIL: env.ADMIN_EMAIL!.toLowerCase(),
    BETTER_AUTH_URL: origin,
    EGRESS_MODE: mode,
  };
  for (const key of [
    "ADMIN_PASSWORD",
    "BETTER_AUTH_SECRET",
    "ENCRYPTION_KEY",
    "EGRESS_GATEWAY_TOKEN",
    "CLOUDFLARE_API_TOKEN",
    "EGRESS_GATEWAY_URL",
  ])
    delete config.vars[key];
  if (mode === "gateway") config.vars.EGRESS_GATEWAY_URL = env.EGRESS_GATEWAY_URL!;
  // Keep the generated config in place: module/asset paths are relative to it.
  // Never rewrite source wrangler.jsonc files or serialize secret values here.
  writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
  log(
    "[deploy:cf] Target: " +
      env.CLOUDFLARE_ACCOUNT_ID +
      " / " +
      config.name +
      " / D1 " +
      (database?.uuid ?? "not yet provisioned"),
  );
  if (!options.dryRun) {
    await run([...web, "d1", "migrations", "apply", "DB", "--remote", "--config", configPath], env);
    await run(["bootstrap:cloudflare"], {
      ...env,
      ISPEACHY_CF_CONFIG: configPath,
      ISPEACHY_CF_DATABASE: "DB",
    });
  }
  const directory = mkdtempSync(join(tmpdir(), "ispeachy-deploy-"));
  try {
    const appSecrets: Record<string, string> = {
      BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET!,
      ENCRYPTION_KEY: env.ENCRYPTION_KEY!,
    };
    const probeSecrets: Record<string, string> = {};
    const probeArgs = [
      ...probe,
      "deploy",
      "--config",
      resolve(root, "apps/probe/wrangler.jsonc"),
      "--var",
      "EGRESS_MODE:" + mode,
    ];
    if (mode === "gateway") {
      appSecrets.EGRESS_GATEWAY_TOKEN = env.EGRESS_GATEWAY_TOKEN!;
      probeSecrets.EGRESS_GATEWAY_TOKEN = env.EGRESS_GATEWAY_TOKEN!;
      probeArgs.push("--var", "EGRESS_GATEWAY_URL:" + env.EGRESS_GATEWAY_URL);
    }
    const appFile = join(directory, "application.json"),
      probeFile = join(directory, "probe.json");
    writeFileSync(appFile, JSON.stringify(appSecrets), { mode: 0o600 });
    writeFileSync(probeFile, JSON.stringify(probeSecrets), { mode: 0o600 });
    const appArgs = [...web, "deploy", "--config", configPath, "--secrets-file", appFile];
    probeArgs.push("--secrets-file", probeFile);
    if (options.dryRun) {
      probeArgs.push("--dry-run");
      appArgs.push("--dry-run");
    }
    await run(probeArgs, env);
    await run(appArgs, env);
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
      existing: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help)
    console.log(
      "pnpm deploy:cf [--dry-run] [--existing] [--env-file path]\nBuild, discover/create D1, migrate, bootstrap and deploy via Wrangler. --existing refuses to create a missing database. --dry-run only reads cloud metadata and validates packaging.",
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
        existing: values.existing,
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
