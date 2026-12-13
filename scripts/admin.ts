import { nodeStore } from "../packages/db/src/node";
import { createAuth } from "../packages/auth/src/index";
import { user } from "../packages/db/src/schema";
import { hashPassword } from "better-auth/crypto";
const email = process.env.ADMIN_EMAIL?.toLowerCase(),
  password = process.env.ADMIN_PASSWORD;
if (!email || !password || password.length < 12 || password.length > 128)
  throw new Error("Set ADMIN_EMAIL and a 12–128 character ADMIN_PASSWORD");
const { db, sqlite } = nodeStore(process.env.DATABASE_PATH ?? "./data/ispeachy.sqlite");
const existing = await db.select().from(user).limit(1).all();
if (existing.length) {
  if (existing[0].email.toLowerCase() !== email)
    throw new Error("Configured administrator differs from the existing account");
  if (process.argv.includes("--reset")) {
    const hash = await hashPassword(password);
    sqlite.transaction(() => {
      sqlite
        .prepare(
          "UPDATE account SET password = ?, updated_at = ? WHERE user_id = ? AND provider_id = 'credential'",
        )
        .run(hash, Date.now(), existing[0].id);
      sqlite.prepare("DELETE FROM session WHERE user_id = ?").run(existing[0].id);
    })();
    console.log("Administrator password reset; sessions revoked.");
  } else console.log("Administrator exists; credentials unchanged. Use --reset to rotate.");
} else {
  const auth = createAuth(db, {
    secret: process.env.BETTER_AUTH_SECRET ?? "",
    url: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
    adminEmail: email,
    bootstrap: true,
  });
  await auth.api.signUpEmail({ body: { email, password, name: "Administrator" } });
  console.log("Administrator created.");
}
sqlite.close();
