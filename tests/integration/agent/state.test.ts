import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtemp, rm, readFile, writeFile, chmod, symlink, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  privateDirectory,
  privateRead,
  saveSession,
  loadSession,
  lockState,
  recordContact,
  healthy,
} from "../../../apps/agent/src/state";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "ispeachy-agent-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});
const session = {
  format: 1 as const,
  server: "https://app.example",
  id: crypto.randomUUID(),
  credential: "ac1_" + "a".repeat(64),
};

it("atomically stores an owner-only credential and refuses to overwrite it", async () => {
  expect(await privateDirectory(directory)).toBe(directory);
  expect(await loadSession(directory)).toBeUndefined();
  await saveSession(directory, session);
  expect(await loadSession(directory)).toEqual(session);
  const path = join(directory, "credential.json");
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect((await stat(path)).nlink).toBe(1);
  await expect(
    saveSession(directory, { ...session, credential: "ac1_" + "b".repeat(64) }),
  ).rejects.toThrow();
  expect(await loadSession(directory)).toEqual(session);
  expect(await readFile(path, "utf8")).not.toContain("ae1_");
});

it("rejects insecure directories/files, symlinks, oversize secrets and corrupted state", async () => {
  await chmod(directory, 0o755);
  await expect(privateDirectory(directory)).rejects.toThrow("owner-only");
  await chmod(directory, 0o700);
  await saveSession(directory, session);
  const path = join(directory, "credential.json");
  await chmod(path, 0o644);
  await expect(loadSession(directory)).rejects.toThrow("owner-only");
  await chmod(path, 0o600);
  await symlink(path, join(directory, "link"));
  await expect(privateRead(join(directory, "link"))).rejects.toThrow();
  await expect(privateRead(path, 10)).rejects.toThrow();
  await writeFile(path, "not JSON");
  await expect(loadSession(directory)).rejects.toThrow();
});

it("prevents concurrent processes and reports stale contact health", async () => {
  const release = await lockState(directory);
  await expect(lockState(directory)).rejects.toThrow();
  await release();
  await (
    await lockState(directory)
  )();
  expect(await healthy(directory)).toBe(false);
  await recordContact(directory);
  expect(await healthy(directory)).toBe(true);
  await writeFile(
    join(directory, "health.json"),
    JSON.stringify({ lastContactAt: Date.now() - 90001 }),
  );
  expect(await healthy(directory)).toBe(false);
});
