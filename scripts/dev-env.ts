import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

export function developmentEnvironment(
  root: string,
  inherited: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const files: Record<string, string> = {};
  for (const name of [".env", ".env.local", ".env.development", ".env.development.local"]) {
    const path = resolve(root, name);
    if (existsSync(path)) Object.assign(files, parseEnv(readFileSync(path, "utf8")));
  }
  const env: NodeJS.ProcessEnv = {
    ...files,
    ...Object.fromEntries(Object.entries(inherited).filter(([, value]) => value !== undefined)),
  };
  const required = ["ADMIN_EMAIL", "ADMIN_PASSWORD", "BETTER_AUTH_SECRET", "ENCRYPTION_KEY"];
  const missing = required.filter((name) => !env[name]);
  if (missing.length)
    throw new Error(
      "Missing " +
        missing.join(", ") +
        ". Copy .env.example to .env and set your administrator credentials and independent random keys before running pnpm dev.",
    );
  if (env.ADMIN_PASSWORD!.length < 12 || env.ADMIN_PASSWORD!.length > 128)
    throw new Error("ADMIN_PASSWORD must contain 12–128 characters");
  if (env.BETTER_AUTH_SECRET!.length < 32)
    throw new Error("BETTER_AUTH_SECRET must contain at least 32 characters");
  if (Buffer.from(env.ENCRYPTION_KEY!, "base64").length !== 32)
    throw new Error("ENCRYPTION_KEY must be base64-encoded 32 bytes");
  const origin = new URL(env.BETTER_AUTH_URL ?? "http://localhost:3000");
  if (!["http:", "https:"].includes(origin.protocol))
    throw new Error("BETTER_AUTH_URL must use HTTP(S)");
  return {
    ...env,
    DATABASE_PATH: resolve(root, env.DATABASE_PATH ?? "./data/ispeachy.sqlite"),
    BETTER_AUTH_URL: origin.origin,
    ISPEACHY_TARGET: "node",
    ISPEACHY_DEV_DOCS_URL: "http://127.0.0.1:5174",
  };
}
