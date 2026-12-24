import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";

type Ask = (label: string, hidden?: boolean) => Promise<string>;

function quoted(value: string) {
  for (const quote of ["'", '"', "`"]) {
    if (value.includes(quote)) continue;
    const encoded = quote + value + quote;
    if (parseEnv("VALUE=" + encoded).VALUE === value) return encoded;
  }
  throw new Error("Cannot safely quote this value in .env.cloudflare. Use different characters.");
}

export async function setupCloudflare(root: string, ask: Ask) {
  const path = resolve(root, ".env.cloudflare");
  if (existsSync(path))
    throw new Error(
      ".env.cloudflare already exists. Keep the existing keys and edit the file directly.",
    );
  const email = (await ask("Administrator email: ")).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new Error("Enter a valid administrator email.");
  const password = await ask("Administrator password (12–128 characters): ", true);
  if (password.length < 12 || password.length > 128 || /[\r\n\0]/.test(password))
    throw new Error("Enter a single-line password of 12–128 characters.");
  if (password !== (await ask("Confirm password: ", true)))
    throw new Error("Passwords do not match.");
  const contents = [
    "ADMIN_EMAIL=" + quoted(email),
    "ADMIN_PASSWORD=" + quoted(password),
    "BETTER_AUTH_SECRET=" + randomBytes(32).toString("base64"),
    "ENCRYPTION_KEY=" + randomBytes(32).toString("base64"),
    "",
  ].join("\n");
  writeFileSync(path, contents, { flag: "wx", mode: 0o600 });
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error("Setup requires a terminal. For CI, supply deployment environment variables.");
  console.log(
    "New installations only. For an existing D1 database, restore the original keys instead.",
  );
  let hidden = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (hidden) done();
      else process.stdout.write(chunk, done);
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const cancel = new AbortController();
  rl.on("SIGINT", () => rl.close());
  rl.on("close", () => cancel.abort());
  try {
    await setupCloudflare(process.cwd(), async (label, secret = false) => {
      hidden = secret;
      process.stdout.write(label);
      const answer = await rl.question("", { signal: cancel.signal });
      if (hidden) process.stdout.write("\n");
      return answer;
    });
  } finally {
    rl.close();
  }
  console.log(
    "Created .env.cloudflare. Back it up securely before deploying. Next: make cf-login and make cf-dry-run CREATE_D1=1.",
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.name === "AbortError" ? "Setup cancelled." : error.message);
    process.exitCode = 1;
  });
}
