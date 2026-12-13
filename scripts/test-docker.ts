import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const directory = mkdtempSync(join(tmpdir(), "ispeachy-docker-test-"));
const suffix = randomBytes(5).toString("hex");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
  return port;
}
function docker(args: string[], env: NodeJS.ProcessEnv, quiet = false): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (data: Buffer) => {
        output += data.toString();
        if (!quiet) process.stdout.write(data);
      });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0
        ? resolve(output)
        : reject(new Error("docker command failed (" + code + "): " + output)),
    );
  });
}
type Result = { status: number; headers: IncomingHttpHeaders; body: string };
async function testStack(mode: "dev" | "prod") {
  const port = await freePort();
  let httpPort = await freePort();
  while (httpPort === port) httpPort = await freePort();
  const origin = (mode === "dev" ? "http" : "https") + "://localhost:" + port;
  const values = {
    ADMIN_EMAIL: "docker-smoke@example.com",
    ADMIN_PASSWORD: randomBytes(24).toString("hex"),
    BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
    ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    BETTER_AUTH_URL: origin,
    DEV_PORT: String(port),
    DOMAIN: "localhost",
    CADDY_BIND_ADDRESS: "127.0.0.1",
    HTTP_PORT: String(httpPort),
    HTTPS_PORT: String(port),
  };
  const envFile = join(directory, mode + ".env");
  writeFileSync(
    envFile,
    Object.entries(values)
      .map(([key, value]) => key + "=" + value)
      .join("\n"),
    { mode: 0o600 },
  );
  const env = { ...process.env, ...values };
  const args = [
    "compose",
    "--project-name",
    "ispeachy-test-" + suffix + "-" + mode,
    "--env-file",
    envFile,
    "-f",
    "compose." + mode + ".yaml",
  ];
  const compose = (command: string[], quiet = false) => docker([...args, ...command], env, quiet);
  let ca: Buffer | undefined;
  let cookie = "";
  const request = (path: string, method = "GET", payload?: unknown): Promise<Result> =>
    new Promise((resolve, reject) => {
      const body = payload === undefined ? undefined : JSON.stringify(payload);
      const url = new URL(origin + path);
      const outgoing = (mode === "prod" ? httpsRequest : httpRequest)(
        url,
        {
          ca,
          family: 4,
          method,
          headers: { origin, cookie, ...(body ? { "content-type": "application/json" } : {}) },
          timeout: 10000,
        },
        (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => {
            text += chunk;
            if (text.length > 1048576) response.destroy(new Error("Smoke response too large"));
          });
          response.once("error", reject);
          response.once("end", () =>
            resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }),
          );
        },
      );
      outgoing.once("timeout", () => outgoing.destroy(new Error("Smoke request timed out")));
      outgoing.once("error", reject);
      outgoing.end(body);
    });
  async function health() {
    for (let i = 0; i < 60; i++) {
      try {
        if ((await request("/api/health")).status === 200) return;
      } catch {
        /* Startup/restart in progress. */
      }
      await pause(1000);
    }
    throw new Error(mode + " did not become healthy");
  }
  console.log("[docker:test] Starting isolated " + mode + " stack.");
  try {
    await compose(["up", "--build", "-d", "--wait", "--wait-timeout", "180"]);
    if (mode === "prod") {
      const certificate = join(directory, "caddy-root.crt");
      await compose(["cp", "caddy:/data/caddy/pki/authorities/local/root.crt", certificate], true);
      ca = readFileSync(certificate);
    }
    await health();
    await compose(
      [
        "exec",
        "-T",
        "ispeachy",
        "node",
        "-e",
        "const fs=require('node:fs'); if(process.getuid()===0 || fs.existsSync('/app/.env') || fs.existsSync('/app/.env.cloudflare')) process.exit(1)",
      ],
      true,
    );
    assert.equal((await request("/")).status, 200, "Dashboard should load");
    assert.equal((await request("/docs/")).status, 200, "Documentation should load");
    if (mode === "dev")
      assert.equal((await request("/@vite/client")).status, 200, "Dev stack should serve Vite HMR");
    assert.equal(
      (await request("/api/v1/monitors")).status,
      401,
      "Private API should require login",
    );
    const login = await request("/api/auth/sign-in/email", "POST", {
      email: values.ADMIN_EMAIL,
      password: values.ADMIN_PASSWORD,
    });
    assert.equal(login.status, 200, "Administrator should be bootstrapped");
    cookie = (login.headers["set-cookie"] ?? []).map((entry) => entry.split(";")[0]).join("; ");
    assert(cookie, "Login should return a session cookie");
    if (mode === "prod")
      assert(
        login.headers["set-cookie"]?.some((entry) => /;\s*secure/i.test(entry)),
        "HTTPS login should use secure cookies",
      );
    const created = await request("/api/v1/monitors", "POST", {
      name: "Docker smoke heartbeat",
      type: "push",
    });
    assert.equal(created.status, 201, "Monitor creation should work");
    const monitor = JSON.parse(created.body) as { id: string; pushToken: string };
    assert.equal(
      (await request("/api/push/" + monitor.pushToken + "?status=up&ping=12")).status,
      200,
    );
    let observed = false;
    for (let i = 0; i < 45; i++) {
      const detail = JSON.parse((await request("/api/v1/monitors/" + monitor.id)).body) as {
        status: string;
      };
      if (detail.status === "up") {
        observed = true;
        break;
      }
      await pause(2000);
    }
    assert(observed, "Background scheduler should observe the heartbeat within 90 seconds");
    await compose([
      "up",
      "-d",
      "--force-recreate",
      "--no-deps",
      "--wait",
      "--wait-timeout",
      "180",
      "ispeachy",
    ]);
    await health();
    const saved = await request("/api/v1/monitors/" + monitor.id);
    assert.equal(saved.status, 200, "Session and monitor should survive container recreation");
    assert.equal(JSON.parse(saved.body).id, monitor.id);
    console.log(
      "[docker:test] " +
        mode +
        ": dashboard, docs, login, heartbeat scheduling and persistence passed" +
        (ca ? " (HTTPS verified using Caddy's local CA)." : "."),
    );
  } catch (error) {
    await compose(["logs", "--no-color", "--tail", "60"], true).then(console.error, () => {});
    throw error;
  } finally {
    // Project names are random and never refer to operator dev/prod data.
    await compose(["down", "--volumes", "--remove-orphans"], true);
  }
}
try {
  await docker(["info"], process.env, true);
  await testStack("dev");
  await testStack("prod");
  console.log("[docker:test] Both stacks passed; temporary containers and volumes removed.");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
