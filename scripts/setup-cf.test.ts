import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deploymentEnvironment } from "./cloudflare-environment";
import { setupCloudflare } from "./setup-cf";

let root: string;
let file: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ispeachy-setup-"));
  file = join(root, ".env.cloudflare");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("creates private deployment credentials that round-trip through the deployer", async () => {
  const password = " #test'password=123 ";
  const answers = [" Admin@example.com ", password, password];
  const ask = vi.fn(async (_label: string, _hidden?: boolean) => answers.shift()!);
  await setupCloudflare(root, ask);
  expect(ask.mock.calls.map(([, hidden]) => hidden)).toEqual([undefined, true, true]);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const env = deploymentEnvironment(root, ".env.cloudflare", {});
  expect(env.ADMIN_EMAIL).toBe("admin@example.com");
  expect(env.ADMIN_PASSWORD).toBe(password);
  expect(env.BETTER_AUTH_SECRET).not.toBe(env.ENCRYPTION_KEY);
  expect(Buffer.from(env.BETTER_AUTH_SECRET!, "base64")).toHaveLength(32);
  expect(Object.keys(env)).not.toContain("CLOUDFLARE_API_TOKEN");
});

it.each([
  ["invalid", "long-test-password", "long-test-password"],
  ["admin@example.com", "too-short", "too-short"],
  ["admin@example.com", "long-test-password", "different-password"],
  ["admin@example.com", "long-test\npassword", "long-test\npassword"],
])("does not create a file on invalid input (case %#)", async (...answers) => {
  await expect(setupCloudflare(root, async () => answers.shift()!)).rejects.toThrow();
  expect(existsSync(file)).toBe(false);
});

it("refuses existing files before prompting", async () => {
  writeFileSync(file, "existing");
  const ask = vi.fn();
  await expect(setupCloudflare(root, ask)).rejects.toThrow("already exists");
  expect(ask).not.toHaveBeenCalled();
  expect(readFileSync(file, "utf8")).toBe("existing");
});

it("does not overwrite a file created while prompting", async () => {
  const answers = ["admin@example.com", "long-test-password", "long-test-password"];
  await expect(
    setupCloudflare(root, async () => {
      if (answers.length === 1) writeFileSync(file, "concurrent");
      return answers.shift()!;
    }),
  ).rejects.toMatchObject({ code: "EEXIST" });
  expect(readFileSync(file, "utf8")).toBe("concurrent");
});
