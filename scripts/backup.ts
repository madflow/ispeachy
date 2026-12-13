import SQLite from "better-sqlite3";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { resolve, dirname, join } from "node:path";
import { createHash } from "node:crypto";
const [mode, destination] = process.argv.slice(2);
if (!["export", "restore"].includes(mode) || !destination)
  throw new Error(
    "Usage: pnpm backup export|restore <backup-directory>. Restore requires a stopped server and a nonexistent DATABASE_PATH.",
  );
const path = resolve(process.env.DATABASE_PATH ?? "./data/ispeachy.sqlite");
const directory = resolve(destination),
  file = join(directory, "database.sqlite"),
  manifest = join(directory, "manifest.json");
const fingerprint = process.env.ENCRYPTION_KEY
  ? createHash("sha256").update(process.env.ENCRYPTION_KEY).digest("hex")
  : null;
if (mode === "export") {
  if (existsSync(directory)) throw new Error("Backup directory already exists");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new SQLite(path, { readonly: true, fileMustExist: true });
  try {
    await db.backup(file);
    chmodSync(file, 0o600);
    const migrations = db.prepare("SELECT name FROM _ispeachy_migrations ORDER BY name").all();
    writeFileSync(
      manifest,
      JSON.stringify(
        { format: 1, createdAt: new Date().toISOString(), migrations, keyFingerprint: fingerprint },
        null,
        2,
      ),
      { mode: 0o600 },
    );
  } finally {
    db.close();
  }
  console.log("Backup complete. Back up the encryption key separately.");
} else {
  if (existsSync(path) || existsSync(path + "-wal") || existsSync(path + "-shm"))
    throw new Error("Refusing to overwrite an existing database or WAL");
  const metadata = JSON.parse(readFileSync(manifest, "utf8")) as {
    format: number;
    keyFingerprint: string | null;
  };
  if (metadata.format !== 1) throw new Error("Unsupported backup version");
  if (metadata.keyFingerprint && metadata.keyFingerprint !== fingerprint)
    throw new Error("ENCRYPTION_KEY does not match this backup");
  const backup = new SQLite(file, { readonly: true, fileMustExist: true });
  try {
    if (backup.pragma("quick_check", { simple: true }) !== "ok")
      throw new Error("Backup integrity check failed");
  } finally {
    backup.close();
  }
  mkdirSync(dirname(path), { recursive: true });
  copyFileSync(file, path);
  chmodSync(path, 0o600);
  console.log("Restored. Run migrations before starting the scheduler.");
}
