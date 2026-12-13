import { readdirSync, readFileSync } from "node:fs";
import { nodeStore } from "../packages/db/src/node";
const { sqlite } = nodeStore(process.env.DATABASE_PATH ?? "./data/ispeachy.sqlite");
sqlite.exec("CREATE TABLE IF NOT EXISTS _ispeachy_migrations (name TEXT PRIMARY KEY)");
for (const name of readdirSync("packages/db/migrations")
  .filter((n) => n.endsWith(".sql"))
  .sort()) {
  if (sqlite.prepare("SELECT name FROM _ispeachy_migrations WHERE name = ?").get(name)) continue;
  sqlite.transaction(() => {
    sqlite.exec(
      readFileSync("packages/db/migrations/" + name, "utf8").replaceAll(
        "--> statement-breakpoint",
        "",
      ),
    );
    sqlite.prepare("INSERT INTO _ispeachy_migrations(name) VALUES (?)").run(name);
  })();
  console.log("Applied", name);
}
sqlite.close();
