import { readFileSync, readdirSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { nodeStore } from "../../packages/db/src/node";
import { createAuth } from "../../packages/auth/src/index";
import type { FullConfig } from "@playwright/test";
export default async function setup(config: FullConfig) {
  mkdirSync("data", { recursive: true });
  const path = resolve("data/e2e.sqlite");
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
  const { db, sqlite } = nodeStore(path);
  for (const name of readdirSync("packages/db/migrations")
    .filter((n) => n.endsWith(".sql"))
    .sort())
    sqlite.exec(
      readFileSync("packages/db/migrations/" + name, "utf8").replaceAll(
        "--> statement-breakpoint",
        "",
      ),
    );
  const auth = createAuth(db, {
    secret: "e2e-auth-secret-at-least-thirty-two-characters",
    url: String(config.projects[0]?.use.baseURL ?? "http://localhost:3000"),
    adminEmail: "admin@example.com",
    bootstrap: true,
  });
  await auth.api.signUpEmail({
    body: { email: "admin@example.com", password: "e2e-admin-password-123", name: "Administrator" },
  });
  sqlite.close();
}
