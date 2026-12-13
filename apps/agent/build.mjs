import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

rmSync("dist", { recursive: true, force: true });
const deploy = spawnSync(
  "pnpm",
  ["--filter", "@ispeachy/agent", "deploy", "--legacy", "--prod", "dist"],
  { stdio: "inherit" },
);
if (deploy.status !== 0) process.exit(deploy.status ?? 1);
const state = mkdtempSync(join(tmpdir(), "ispeachy-agent-build-"));
try {
  // Import the production package in isolation, with no enrollment or network traffic.
  const check = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "health"], {
    cwd: "dist",
    encoding: "utf8",
    timeout: 15000,
    env: {
      ...process.env,
      AGENT_STATE_DIR: state,
      AGENT_ENROLLMENT_TOKEN: "",
      AGENT_ENROLLMENT_TOKEN_FILE: "",
    },
  });
  if (check.status !== 1 || check.stdout || check.stderr)
    throw new Error("Agent package smoke check failed");
} finally {
  rmSync(state, { recursive: true, force: true });
}
