import { AgentClient, AgentError } from "./client";
import { AgentRunner } from "./runner";
import { verifyIcmpSupport } from "@ispeachy/probes/icmp";
import {
  healthy,
  loadSession,
  lockState,
  privateDirectory,
  privateRead,
  recordContact,
  saveSession,
} from "./state";

const log = (event: string, status?: number) =>
  console.log(JSON.stringify({ event, ...(status ? { status } : {}) }));
async function main() {
  const command = process.argv[2] ?? "run";
  const inlineToken = process.env.AGENT_ENROLLMENT_TOKEN;
  delete process.env.AGENT_ENROLLMENT_TOKEN;
  if (process.argv.length > 3 || !["run", "enroll", "health"].includes(command))
    throw new Error(
      "Usage: pnpm agent [enroll|run|health]; configure through environment, not command-line secrets",
    );
  const directory = await privateDirectory(process.env.AGENT_STATE_DIR ?? "data/agent");
  if (command === "health") {
    process.exitCode = (await healthy(directory)) ? 0 : 1;
    return;
  }
  const allowHttp = process.env.AGENT_ALLOW_HTTP_LOOPBACK;
  if (allowHttp && !["true", "false"].includes(allowHttp)) throw new Error("Invalid HTTP opt-in");
  const icmp = process.env.AGENT_ENABLE_ICMP;
  if (icmp && !["true", "false"].includes(icmp)) throw new Error("Invalid ICMP opt-in");
  if (icmp === "true") await verifyIcmpSupport();
  const client = new AgentClient(
    process.env.AGENT_SERVER_URL ?? "",
    undefined,
    allowHttp === "true",
    icmp === "true",
  );
  const release = await lockState(directory);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    let session = await loadSession(directory);
    if (command === "enroll" && session)
      throw new Error("Credential already exists; refusing to overwrite");
    if (!session) {
      if (inlineToken && process.env.AGENT_ENROLLMENT_TOKEN_FILE)
        throw new Error("Choose one enrollment-token source");
      const token = process.env.AGENT_ENROLLMENT_TOKEN_FILE
        ? (await privateRead(process.env.AGENT_ENROLLMENT_TOKEN_FILE, 256)).trim()
        : inlineToken;
      if (!token) throw new Error("Missing agent credential or enrollment token");
      // Enrollment is deliberately not retried automatically after ambiguous outcomes.
      const enrolled = await client.enroll(token, controller.signal);
      session = {
        format: 1,
        server: client.server,
        id: enrolled.id,
        credential: enrolled.credential,
      };
      await saveSession(directory, session);
      log("agent.enrolled");
    }
    if (session.server !== client.server)
      throw new Error("Credential belongs to a different server");
    if (command === "enroll") return;
    let lastContactWrite = 0;
    const runner = new AgentRunner(client, session, {
      log,
      contact: async () => {
        if (Date.now() - lastContactWrite < 15000) return;
        await recordContact(directory);
        lastContactWrite = Date.now();
      },
    });
    log("agent.started");
    await runner.run(controller.signal);
    log("agent.stopped");
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await release();
    // OS getaddrinfo can outlive an aborted lookup. Do not let it keep a stopped agent alive indefinitely.
    if (command === "run")
      setTimeout(() => process.exit(Number(process.exitCode ?? 0)), 15000).unref();
  }
}

main().catch((error: unknown) => {
  // Do not log raw network errors, payloads, target names/URLs, tokens or response bodies.
  console.error(
    JSON.stringify({
      event: "agent.failed",
      reason: error instanceof AgentError ? error.kind : "configuration_or_state",
      ...(error instanceof AgentError && error.status ? { status: error.status } : {}),
      hint: "Check server origin, owner-only state/secret files, process lock and opt-in ICMP prerequisites. Invalid/revoked credentials need operator re-enrollment; see /docs/agents.",
    }),
  );
  process.exitCode = 1;
});
