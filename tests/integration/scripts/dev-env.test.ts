import { afterEach, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { developmentEnvironment } from "../../../scripts/dev-env";
const directories: string[] = [];
const root = () => {
  const dir = mkdtempSync(join(tmpdir(), "ispeachy-dev-env-"));
  directories.push(dir);
  return dir;
};
const env = {
  ADMIN_EMAIL: "admin@example.com",
  ADMIN_PASSWORD: "test-admin-password-123",
  BETTER_AUTH_SECRET: "test-auth-secret-at-least-thirty-two-characters",
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
};
afterEach(() =>
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);
it("fails with actionable instructions before starting without configuration", () => {
  expect(() => developmentEnvironment(root(), {})).toThrow("Copy .env.example");
});
it("loads development env files in Vite order without overriding the shell", () => {
  const dir = root();
  writeFileSync(
    join(dir, ".env"),
    Object.entries(env)
      .map(([k, v]) => k + "=" + v)
      .join("\n") + "\nDATABASE_PATH=./custom.sqlite",
  );
  writeFileSync(join(dir, ".env.local"), "ADMIN_EMAIL=local@example.com");
  writeFileSync(join(dir, ".env.development"), "ADMIN_EMAIL=development@example.com");
  writeFileSync(join(dir, ".env.development.local"), "ADMIN_EMAIL=last@example.com");
  const loaded = developmentEnvironment(dir, {});
  expect(loaded.ADMIN_EMAIL).toBe("last@example.com");
  expect(loaded.DATABASE_PATH).toBe(join(dir, "custom.sqlite"));
  expect(loaded.ISPEACHY_TARGET).toBe("node");
  expect(developmentEnvironment(dir, { ADMIN_EMAIL: "shell@example.com" }).ADMIN_EMAIL).toBe(
    "shell@example.com",
  );
});
it("uses one absolute SQLite database for the app, bootstrap, and jobs", () => {
  const dir = root(),
    loaded = developmentEnvironment(dir, env);
  expect(loaded.DATABASE_PATH).toBe(join(dir, "data/ispeachy.sqlite"));
  expect(loaded.ISPEACHY_DEV_DOCS_URL).toBe("http://127.0.0.1:5174");
});
it("rejects weak or malformed credentials without printing their values", () => {
  expect(() => developmentEnvironment(root(), { ...env, ADMIN_PASSWORD: "short" })).toThrow(
    "12–128",
  );
  expect(() => developmentEnvironment(root(), { ...env, ENCRYPTION_KEY: "invalid" })).toThrow(
    "base64-encoded 32 bytes",
  );
});
