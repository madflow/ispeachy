import SQLite from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { compile, type Database, type Store } from "./index";
import * as schema from "./schema";
export function nodeStore(path: string): Store & { sqlite: SQLite.Database } {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const sqlite = new SQLite(path);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  // Shared repositories use only the awaitable SQLite query subset, never D1-only methods.
  const db = drizzle(sqlite, { schema }) as unknown as Database;
  return {
    db,
    sqlite,
    async atomic(queries) {
      sqlite.transaction(() => {
        for (const query of queries) {
          const q = compile(query);
          sqlite.prepare(q.sql).run(...q.params);
        }
      })();
    },
  };
}
