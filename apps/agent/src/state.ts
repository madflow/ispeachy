import { constants } from "node:fs";
import { lstat, mkdir, open, link, unlink, rename } from "node:fs/promises";
import { resolve, join } from "node:path";
import { z } from "zod";
import { agentCredential } from "@ispeachy/contracts";

const sessionSchema = z
  .object({
    format: z.literal(1),
    server: z.string().url(),
    id: z.string().uuid(),
    credential: agentCredential,
  })
  .strict();
export type Session = z.infer<typeof sessionSchema>;

export async function privateDirectory(path: string) {
  const directory = resolve(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(directory);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (stat.mode & 0o077) !== 0 ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new Error("Agent state directory must be owner-only (0700)");
  return directory;
}

export async function privateRead(path: string, maxBytes = 4096) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      (stat.mode & 0o077) !== 0 ||
      stat.size > maxBytes ||
      (process.getuid && stat.uid !== process.getuid())
    )
      throw new Error("Agent secret file must be owner-only (0600)");
    // Read a bounded buffer even if the file changes after stat().
    const buffer = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > maxBytes) throw new Error("Agent secret file exceeds size limit");
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await file.close();
  }
}

export async function loadSession(directory: string) {
  try {
    return sessionSchema.parse(JSON.parse(await privateRead(join(directory, "credential.json"))));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function saveSession(directory: string, session: Session) {
  const temporary = join(directory, `.credential-${crypto.randomUUID()}`);
  const file = await open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await file.writeFile(JSON.stringify(sessionSchema.parse(session)) + "\n");
    await file.sync();
    // Atomic, no overwrite: do not replace a credential on an ambiguous enrollment/restart.
    await link(temporary, join(directory, "credential.json"));
  } finally {
    await file.close();
    await unlink(temporary);
  }
}

export async function lockState(directory: string) {
  const path = join(directory, "agent.lock");
  const file = await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  await file.writeFile(String(process.pid) + "\n");
  return async () => {
    await file.close();
    await unlink(path);
  };
}

export async function recordContact(directory: string) {
  const temporary = join(directory, `.health-${crypto.randomUUID()}`);
  const file = await open(temporary, "wx", 0o600);
  try {
    await file.writeFile(JSON.stringify({ lastContactAt: Date.now() }));
    await rename(temporary, join(directory, "health.json"));
  } finally {
    await file.close();
    await unlink(temporary).catch(() => {});
  }
}

export async function healthy(directory: string) {
  try {
    const parsed = z
      .object({ lastContactAt: z.number().int() })
      .parse(JSON.parse(await privateRead(join(directory, "health.json"))));
    const age = Date.now() - parsed.lastContactAt;
    return age >= 0 && age < 90000;
  } catch {
    return false;
  }
}
