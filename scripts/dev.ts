import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { developmentEnvironment } from "./dev-env";

const root = fileURLToPath(new URL("../", import.meta.url));
const children = new Set<ChildProcess>();
let stopping = false;
function signal(child: ChildProcess, value: NodeJS.Signals) {
  if (!child.pid) return;
  try {
    if (process.platform === "win32") child.kill(value);
    else process.kill(-child.pid, value);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH"))
      console.error("[dev] Could not stop child process");
  }
}
function stop(code: number) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) signal(child, "SIGTERM");
  const force = setTimeout(() => {
    for (const child of children) signal(child, "SIGKILL");
  }, 5000);
  force.unref();
}
for (const event of ["SIGINT", "SIGTERM"] as const) process.on(event, () => stop(0));

function command(args: string[], env: NodeJS.ProcessEnv, service?: string): Promise<void> {
  if (stopping) return Promise.reject(new Error("Development startup interrupted"));
  return new Promise((resolve, reject) => {
    const child = spawn("pnpm", args, {
      cwd: root,
      env,
      stdio: "inherit",
      detached: process.platform !== "win32",
    });
    children.add(child);
    child.once("error", (error) => {
      children.delete(child);
      reject(error);
      stop(1);
    });
    child.once("close", (code, termination) => {
      children.delete(child);
      if (stopping) {
        resolve();
        return;
      }
      if (service) {
        console.error(
          "[dev] " +
            service +
            " stopped unexpectedly (" +
            (termination ?? code) +
            "); stopping the full stack.",
        );
        signal(child, "SIGTERM");
        stop(code || 1);
      }
      if (code === 0) resolve();
      else reject(new Error(service ? service + " failed" : "pnpm " + args[0] + " failed"));
    });
    // Long-running services are supervised by their close/error handlers.
    if (service) resolve();
  });
}
async function main() {
  const env = developmentEnvironment(root);
  console.log(
    "[dev] Migrating SQLite and provisioning the sole administrator (existing passwords are unchanged).",
  );
  await command(["db:migrate"], env);
  await command(["bootstrap"], env);
  if (stopping) return;
  await command(
    ["--filter", "@ispeachy/docs", "dev", "--host", "127.0.0.1", "--port", "5174", "--strictPort"],
    env,
    "Documentation",
  );
  await command(["exec", "tsx", "watch", "scripts/dev-jobs.ts"], env, "Background jobs");
  await command(
    ["--filter", "@ispeachy/web", "dev", "--strictPort", ...process.argv.slice(2)],
    env,
    "Application",
  );
  console.log("[dev] Dashboard/API: http://localhost:3000 · Docs: http://localhost:3000/docs/");
  console.log(
    "[dev] Monitoring, notifications and retention are running. Ctrl-C stops all services.",
  );
}
main().catch((error) => {
  if (!stopping)
    console.error("[dev] " + (error instanceof Error ? error.message : "Startup failed"));
  stop(1);
});
