import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

export function deploymentEnvironment(
  root: string,
  file = ".env.cloudflare",
  inherited: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const path = resolve(root, file);
  const values = existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : {};
  const env = {
    ...values,
    ...Object.fromEntries(Object.entries(inherited).filter(([, value]) => value !== undefined)),
  };
  const missing = ["ADMIN_EMAIL", "ADMIN_PASSWORD", "BETTER_AUTH_SECRET", "ENCRYPTION_KEY"].filter(
    (key) => !env[key],
  );
  if (missing.length)
    throw new Error(
      "Set " +
        missing.join(", ") +
        " in " +
        file +
        " or the environment. Start with .env.cloudflare.example; development .env is not used.",
    );
  if (env.CLOUDFLARE_ACCOUNT_ID && !/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID))
    throw new Error("CLOUDFLARE_ACCOUNT_ID must be a 32-character account ID");
  if (env.ADMIN_PASSWORD!.length < 12 || env.ADMIN_PASSWORD!.length > 128)
    throw new Error("ADMIN_PASSWORD must contain 12–128 characters");
  if (env.BETTER_AUTH_SECRET!.length < 32)
    throw new Error("BETTER_AUTH_SECRET must contain at least 32 characters");
  if (
    !/^[A-Za-z0-9+/]{43}=$/.test(env.ENCRYPTION_KEY!) ||
    Buffer.from(env.ENCRYPTION_KEY!, "base64").length !== 32
  )
    throw new Error("ENCRYPTION_KEY must be base64-encoded 32 bytes");
  if (env.BETTER_AUTH_URL) productionOrigin(env.BETTER_AUTH_URL);
  if (Boolean(env.EGRESS_GATEWAY_URL) !== Boolean(env.EGRESS_GATEWAY_TOKEN))
    throw new Error("Set both EGRESS_GATEWAY_URL and EGRESS_GATEWAY_TOKEN, or omit both");
  if (env.EGRESS_GATEWAY_URL) {
    const gateway = new URL(env.EGRESS_GATEWAY_URL);
    if (gateway.protocol !== "https:" || gateway.username || gateway.password)
      throw new Error("EGRESS_GATEWAY_URL must be an HTTPS URL without embedded credentials");
    if (env.EGRESS_GATEWAY_TOKEN!.length < 32)
      throw new Error("EGRESS_GATEWAY_TOKEN must contain at least 32 characters");
  }
  const mode = env.EGRESS_MODE ?? (env.EGRESS_GATEWAY_URL ? "gateway" : "native");
  if (!["native", "gateway"].includes(mode))
    throw new Error("EGRESS_MODE must be native or gateway");
  if (mode === "gateway" && !env.EGRESS_GATEWAY_URL)
    throw new Error("Gateway mode requires EGRESS_GATEWAY_URL and EGRESS_GATEWAY_TOKEN");
  if (mode === "native" && env.EGRESS_GATEWAY_URL)
    throw new Error("Remove gateway settings for native mode, or select EGRESS_MODE=gateway");
  return { ...env, EGRESS_MODE: mode, ISPEACHY_TARGET: "cloudflare" };
}

function productionOrigin(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hostname === "localhost" ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error(
      "BETTER_AUTH_URL must be the production HTTPS origin, without credentials, a path, query or fragment",
    );
  return url.origin;
}
