import { afterEach, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deployCloudflare, deploymentEnvironment } from "../../../scripts/deploy-cf";
import { cloudflareOrigin } from "../../../scripts/cloudflare-origin";

const credentials = {
  ADMIN_EMAIL: "Admin@example.com",
  ADMIN_PASSWORD: "production-test-password-123",
  BETTER_AUTH_SECRET: "production-auth-secret-at-least-32-characters",
  ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
  CLOUDFLARE_API_TOKEN: "private-api-token",
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  EGRESS_MODE: "native",
};
const databaseId = "11111111-1111-4111-8111-111111111111";
const roots: string[] = [];
afterEach(() => {
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ispeachy-wrangler-"));
  roots.push(root);
  function file(path: string, content: string) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  const path = "apps/web/dist/server/wrangler.json";
  const config = {
    name: "ispeachy-app",
    main: "index.js",
    compatibility_date: "2026-10-25",
    compatibility_flags: ["nodejs_compat"],
    assets: { directory: "../client", binding: "ASSETS" },
    d1_databases: [
      {
        binding: "DB",
        database_name: "ispeachy",
        database_id: "00000000-0000-0000-0000-000000000000",
        migrations_dir: "../../../../packages/db/migrations",
      },
    ],
    services: [{ binding: "PROBE", service: "ispeachy-probe" }],
    triggers: { crons: ["* * * * *", "0-59 * * * *", "0 * * * *"] },
    observability: { enabled: true },
    vars: { MAX_MONITORS: "37", ADMIN_PASSWORD: "must-not-publish", EGRESS_GATEWAY_URL: "stale" },
    limits: { cpu_ms: 100 },
  };
  file(path, JSON.stringify(config));
  let databases = [{ name: "ispeachy", uuid: databaseId }];
  const secretFiles: string[] = [];
  const run = vi.fn(async (args: string[], env: NodeJS.ProcessEnv) => {
    expect(env).toMatchObject({
      CI: "true",
      DO_NOT_TRACK: "1",
      WRANGLER_SEND_ERROR_REPORTS: "false",
    });
    if (args.includes("list")) return JSON.stringify(databases);
    if (args.includes("create")) databases = [{ name: "ispeachy", uuid: databaseId }];
    if (args.includes("--secrets-file")) {
      const secretFile = args[args.indexOf("--secrets-file") + 1];
      secretFiles.push(secretFile);
      expect(statSync(secretFile).mode & 0o777).toBe(0o600);
      const secrets = JSON.parse(readFileSync(secretFile, "utf8"));
      expect(secrets.ADMIN_PASSWORD).toBeUndefined();
      expect(secrets.CLOUDFLARE_API_TOKEN).toBeUndefined();
      if (args.includes("@ispeachy/web"))
        expect(secrets.BETTER_AUTH_SECRET).toBe(credentials.BETTER_AUTH_SECRET);
    }
    return "";
  });
  const fetcher = vi.fn(async () =>
    Response.json({ success: true, result: { subdomain: "example" } }),
  ) as unknown as typeof fetch;
  return {
    root,
    file,
    config,
    run,
    fetcher,
    secretFiles,
    readConfig: () => JSON.parse(readFileSync(join(root, path), "utf8")),
    databases: (value: typeof databases) => {
      databases = value;
    },
    deploy: (extra: Partial<Parameters<typeof deployCloudflare>[0]> = {}) =>
      deployCloudflare({ root, env: credentials, run, fetcher, log: () => {}, ...extra }),
  };
}
it("uses deployment-only credentials, with shell overrides and optional Cloudflare credentials", () => {
  const f = fixture();
  f.file(
    ".env",
    Object.entries(credentials)
      .map(([k, v]) => k + "=" + v)
      .join("\n"),
  );
  expect(() => deploymentEnvironment(f.root, ".env.cloudflare", {})).toThrow(
    "development .env is not used",
  );
  f.file(
    ".env.cloudflare",
    Object.entries(credentials)
      .map(([k, v]) => k + "=" + v)
      .join("\n"),
  );
  expect(
    deploymentEnvironment(f.root, ".env.cloudflare", { ADMIN_EMAIL: "override@example.com" }),
  ).toMatchObject({ ADMIN_EMAIL: "override@example.com", EGRESS_MODE: "native" });
});
it("validates secrets, account, origin and gateway selection", () => {
  const f = fixture();
  for (const change of [
    { ENCRYPTION_KEY: "bad" },
    { ADMIN_PASSWORD: "short" },
    { BETTER_AUTH_SECRET: "short" },
    { CLOUDFLARE_ACCOUNT_ID: "bad" },
    { BETTER_AUTH_URL: "http://localhost:3000" },
    { EGRESS_MODE: "typo" },
    { EGRESS_MODE: "gateway" },
    { EGRESS_GATEWAY_URL: "https://example.com" },
  ])
    expect(() =>
      deploymentEnvironment(f.root, ".env.cloudflare", { ...credentials, ...change }),
    ).toThrow();
  expect(
    deploymentEnvironment(f.root, ".env.cloudflare", {
      ...credentials,
      EGRESS_MODE: undefined,
      EGRESS_GATEWAY_URL: "https://gateway.example.com",
      EGRESS_GATEWAY_TOKEN: "x".repeat(32),
    }).EGRESS_MODE,
  ).toBe("gateway");
});
it("discovers the final origin before any remote writes, or uses an explicit origin", async () => {
  const f = fixture();
  expect(await cloudflareOrigin(credentials, "ispeachy-app", f.fetcher)).toBe(
    "https://ispeachy-app.example.workers.dev",
  );
  expect(
    await cloudflareOrigin(
      { ...credentials, BETTER_AUTH_URL: "https://monitor.example.com/" },
      "app",
      f.fetcher,
    ),
  ).toBe("https://monitor.example.com");
  expect(f.fetcher).toHaveBeenCalledTimes(1);
});
it("stops on discovery errors instead of publishing a provisional auth URL", async () => {
  const f = fixture();
  await expect(
    f.deploy({ fetcher: async () => Response.json({}, { status: 403 }) }),
  ).rejects.toThrow("discovery failed");
  expect(f.run).toHaveBeenCalledTimes(1);
  await expect(
    cloudflareOrigin(credentials, "app", async () => Response.json({ success: true, result: {} })),
  ).rejects.toThrow("Enable a workers.dev");
});
it("reuses D1, preserves Wrangler configuration and orders migration/bootstrap/probe/app", async () => {
  const f = fixture();
  expect(await f.deploy()).toBe("https://ispeachy-app.example.workers.dev");
  const calls = f.run.mock.calls.map(([args]) => args);
  expect(
    calls.map((args) =>
      args.includes("migrations")
        ? "migrate"
        : args.includes("bootstrap:cloudflare")
          ? "bootstrap"
          : args.includes("deploy")
            ? args[1]
            : args[0],
    ),
  ).toEqual(["build", "--filter", "migrate", "bootstrap", "@ispeachy/probe", "@ispeachy/web"]);
  expect(calls.flat()).not.toContain("create");
  const config = f.readConfig();
  expect(config).toMatchObject({
    limits: f.config.limits,
    triggers: f.config.triggers,
    assets: f.config.assets,
    observability: f.config.observability,
    account_id: credentials.CLOUDFLARE_ACCOUNT_ID,
  });
  expect(config.d1_databases[0].database_id).toBe(databaseId);
  expect(config.d1_databases[0].migrations_dir).toBe(f.config.d1_databases[0].migrations_dir);
  expect(config.vars).toEqual({
    MAX_MONITORS: "37",
    ADMIN_EMAIL: "admin@example.com",
    BETTER_AUTH_URL: "https://ispeachy-app.example.workers.dev",
    EGRESS_MODE: "native",
  });
  expect(
    f.run.mock.calls.find(([args]) => args.includes("bootstrap:cloudflare"))![1],
  ).toMatchObject({
    ISPEACHY_CF_CONFIG: join(f.root, "apps/web/dist/server/wrangler.json"),
    ISPEACHY_CF_DATABASE: "DB",
  });
  expect(f.secretFiles).toHaveLength(2);
  expect(f.secretFiles.every((path) => !existsSync(path))).toBe(true);
});
it("creates D1 only when absent and discovers its explicit ID", async () => {
  const f = fixture();
  f.databases([]);
  await f.deploy();
  expect(f.run.mock.calls.filter(([args]) => args.includes("create"))).toHaveLength(1);
  expect(f.run.mock.calls.find(([args]) => args.includes("create"))![0]).toContain(
    "--update-config=false",
  );
  expect(f.readConfig().d1_databases[0].database_id).toBe(databaseId);
});
it("existing mode refuses to create a replacement database", async () => {
  const f = fixture();
  f.databases([]);
  await expect(f.deploy({ existing: true })).rejects.toThrow("refusing to create");
  expect(
    f.run.mock.calls.some(([args]) => args.includes("create") || args.includes("deploy")),
  ).toBe(false);
});
it.each([false, true])(
  "dry run never provisions, migrates, bootstraps or publishes (existing DB: %s)",
  async (existing) => {
    const f = fixture();
    if (!existing) f.databases([]);
    await f.deploy({ dryRun: true });
    const calls = f.run.mock.calls.map(([args]) => args);
    expect(
      calls.some(
        (args) =>
          args.includes("create") ||
          args.includes("migrations") ||
          args.includes("bootstrap:cloudflare"),
      ),
    ).toBe(false);
    expect(calls.filter((args) => args.includes("deploy"))).toHaveLength(2);
    expect(
      calls.filter((args) => args.includes("deploy")).every((args) => args.includes("--dry-run")),
    ).toBe(true);
  },
);
it.each(["migrations", "bootstrap:cloudflare", "@ispeachy/probe"])(
  "stops later releases when %s fails",
  async (step) => {
    const f = fixture();
    const normal = f.run.getMockImplementation()!;
    f.run.mockImplementation(async (args, env) => {
      const output = await normal(args, env);
      if (args.includes(step)) throw new Error("test failure");
      return output;
    });
    await expect(f.deploy()).rejects.toThrow("test failure");
    expect(
      f.run.mock.calls.some(([args]) => args.includes("deploy") && args.includes("@ispeachy/web")),
    ).toBe(false);
    expect(f.secretFiles.every((path) => !existsSync(path))).toBe(true);
  },
);
it("keeps gateway secrets out of config/arguments and supplies them to both Workers", async () => {
  const f = fixture();
  const normal = f.run.getMockImplementation()!;
  const token = "private-gateway-token-at-least-32-characters";
  f.run.mockImplementation(async (args, env) => {
    if (args.includes("--secrets-file"))
      expect(
        JSON.parse(readFileSync(args[args.indexOf("--secrets-file") + 1], "utf8"))
          .EGRESS_GATEWAY_TOKEN,
      ).toBe(token);
    return normal(args, env);
  });
  await f.deploy({
    env: {
      ...credentials,
      EGRESS_MODE: "gateway",
      EGRESS_GATEWAY_URL: "https://gateway.example.com/fetch",
      EGRESS_GATEWAY_TOKEN: token,
    },
  });
  expect(JSON.stringify(f.readConfig())).not.toContain(token);
  expect(JSON.stringify(f.run.mock.calls.map(([args]) => args))).not.toContain(token);
  expect(f.readConfig().vars.EGRESS_GATEWAY_URL).toBe("https://gateway.example.com/fetch");
});
it("cleans secret files when application deployment fails", async () => {
  const f = fixture();
  const normal = f.run.getMockImplementation()!;
  f.run.mockImplementation(async (args, env) => {
    const result = await normal(args, env);
    if (args.includes("deploy") && args.includes("@ispeachy/web")) throw new Error("upload failed");
    return result;
  });
  await expect(f.deploy()).rejects.toThrow("upload failed");
  expect(f.secretFiles).toHaveLength(2);
  expect(f.secretFiles.every((path) => !existsSync(path))).toBe(true);
});
it("stops before discovery or remote operations on a failed build", async () => {
  const f = fixture();
  f.run.mockRejectedValueOnce(new Error("build failed"));
  await expect(f.deploy()).rejects.toThrow("build failed");
  expect(f.run).toHaveBeenCalledTimes(1);
  expect(f.fetcher).not.toHaveBeenCalled();
});
it("rejects invalid database IDs before migrations or publication", async () => {
  const f = fixture();
  f.databases([{ name: "ispeachy", uuid: "00000000-0000-0000-0000-000000000000" }]);
  await expect(f.deploy()).rejects.toThrow("invalid database ID");
  expect(
    f.run.mock.calls.some(([args]) => args.includes("migrations") || args.includes("deploy")),
  ).toBe(false);
});
it("rejects ambiguous database matches", async () => {
  const f = fixture();
  f.databases([
    { name: "ispeachy", uuid: databaseId },
    { name: "ispeachy", uuid: databaseId },
  ]);
  await expect(f.deploy()).rejects.toThrow("Ambiguous");
});
