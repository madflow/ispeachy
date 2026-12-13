import type { D1Database } from "@cloudflare/workers-types";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import type { SQL } from "drizzle-orm";
import * as schema from "./schema";
export * from "./schema";
export type Database = DrizzleD1Database<typeof schema>;
export type Store = { db: Database; atomic: (queries: SQL[]) => Promise<void> };
const dialect = new SQLiteSyncDialect();
export function compile(query: SQL) {
  return dialect.sqlToQuery(query);
}
export function d1Store(binding: D1Database): Store {
  return {
    db: drizzle(binding, { schema }),
    async atomic(queries) {
      if (!queries.length) return;
      await binding.batch(
        queries.map((q) => {
          const c = compile(q);
          return binding.prepare(c.sql).bind(...c.params);
        }),
      );
    },
  };
}
