import { readFileSync, readdirSync } from "node:fs";
import { nodeStore } from "../../packages/db/src/node";

const migrations = new URL("../../packages/db/migrations/", import.meta.url);

export function readMigrations() {
  return readdirSync(migrations)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => readFileSync(new URL(name, migrations), "utf8"));
}

export function fixture() {
  const store = nodeStore(":memory:");
  try {
    for (const migration of readMigrations())
      store.sqlite.exec(migration.replaceAll("--> statement-breakpoint", ""));
    return store;
  } catch (error) {
    store.sqlite.close();
    throw error;
  }
}
