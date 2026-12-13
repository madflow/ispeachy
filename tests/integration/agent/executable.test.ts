import { expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "../../support/database";
import { authenticated } from "../../support/auth";
import { httpServer } from "../../support/http-server";
import { key } from "../../support/constants";
import { createApi } from "../../../apps/web/src/backend/api";
import { dispatch } from "../../../apps/web/src/backend/jobs";
import type { Runtime } from "../../../apps/web/src/backend/runtime";
import { schedule, createAgent } from "../../../packages/domain/src/index";
import { executeHttp } from "../../../packages/probes/src/index";
import { monitors, outbox, incidents } from "../../../packages/db/src/index";
import { AgentClient } from "../../../apps/agent/src/client";
import { AgentRunner } from "../../../apps/agent/src/runner";
import { privateDirectory, saveSession, loadSession, healthy } from "../../../apps/agent/src/state";

function cli(command: string, env: Record<string, string>) {
  const child = spawn(process.execPath, ["--import", "tsx", "apps/agent/src/cli.ts", command], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (data) => {
    output += String(data);
  });
  child.stderr.on("data", (data) => {
    output += String(data);
  });
  const finished = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  return { child, finished, output: () => output };
}

it("runs enrollment → stored credential → assignment → HTTP checks → DOWN/recovery webhooks over real HTTP", async () => {
  const store = fixture();
  const directory = await mkdtemp(join(tmpdir(), "ispeachy-agent-e2e-"));
  const { auth, cookie } = await authenticated(store);
  const notifications: { monitor: string; status: string }[] = [];
  let api: ReturnType<typeof createApi>;
  const server = await httpServer(async (request) => {
    if (new URL(request.url).pathname === "/receiver") {
      notifications.push((await request.json()) as { monitor: string; status: string });
      return Response.json({ ok: true });
    }
    return api.fetch(request);
  });
  let logicalTime = Date.now();
  const monotonicStart = performance.now();
  const clock = vi
    .spyOn(Date, "now")
    .mockImplementation(() => logicalTime + Math.floor(performance.now() - monotonicStart));
  const native = vi.fn(async () => {
    throw new Error("No application fallback permitted");
  });
  const runtime: Runtime = {
    store,
    auth,
    key,
    origin: server.origin,
    maxMonitors: 20,
    execute: native,
    fetcher: async (_url, init) => fetch(server.origin + "/receiver", init),
  };
  api = createApi(runtime);
  const admin = async (path: string, method: string, body: unknown) => {
    const response = await fetch(server.origin + path, {
      method,
      headers: { cookie, origin: server.origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.ok).toBe(true);
    return response.json();
  };
  try {
    const created = (await admin("/api/v1/agents", "POST", { name: "Controlled agent" })) as {
      id: string;
      enrollmentToken: string;
    };
    const client = new AgentClient(server.origin, undefined, true);
    const enrolled = await client.enroll(created.enrollmentToken, new AbortController().signal);
    await privateDirectory(directory);
    await saveSession(directory, {
      format: 1,
      server: server.origin,
      id: enrolled.id,
      credential: enrolled.credential,
    });
    const session = (await loadSession(directory))!;
    const channel = (await admin("/api/v1/channels", "POST", {
      name: "Controlled receiver",
      type: "webhook",
      url: "https://webhook.example",
    })) as { id: string };
    const monitor = (await admin("/api/v1/monitors", "POST", {
      name: "Controlled target",
      url: "https://target.example",
      channelIds: [channel.id],
    })) as { id: string };
    await admin(`/api/v1/monitors/${monitor.id}/agent`, "PUT", { agentId: enrolled.id });
    let targetStatus = 503;
    const runner = new AgentRunner(client, session, {
      // Control target responses, but use the real HTTP assertion/redirect/timeout engine.
      // Node's address-pinning and cancellation policy has separate adapter tests.
      execute: async (job, signal) =>
        executeHttp(job.config, {
          dns: false,
          signal,
          fetcher: async () => new Response("controlled target", { status: targetStatus }),
        }),
    });
    for (let cycle = 0; cycle < 3; cycle++) {
      if (cycle > 0) {
        logicalTime += 60000;
        await runner.heartbeat(new AbortController().signal);
      }
      if (cycle === 2) targetStatus = 200;
      await schedule(store, key, native);
      await runner.pollOnce(new AbortController().signal);
      await dispatch(runtime);
    }
    expect(native).not.toHaveBeenCalled();
    expect(notifications.map((n) => n.status)).toEqual(["down", "recovery"]);
    expect(notifications.every((n) => n.monitor === "Controlled target")).toBe(true);
    expect((await store.db.select().from(monitors).get())!.status).toBe("up");
    expect((await store.db.select().from(incidents).get())!.resolvedAt).not.toBeNull();
    expect((await store.db.select().from(outbox).all()).map((o) => o.status)).toEqual([
      "sent",
      "sent",
    ]);
    await admin(`/api/v1/agents/${enrolled.id}`, "DELETE", undefined);
    await expect(runner.heartbeat(new AbortController().signal)).rejects.toMatchObject({
      status: 401,
      fatal: true,
    });
  } finally {
    clock.mockRestore();
    await server.close();
    store.sqlite.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it("runs the actual CLI, resumes its credential without re-enrollment, enforces one process and handles SIGTERM", async () => {
  const store = fixture(),
    directory = await mkdtemp(join(tmpdir(), "ispeachy-agent-cli-"));
  const { auth } = await authenticated(store);
  let api: ReturnType<typeof createApi>;
  const server = await httpServer(async (request) => api.fetch(request));
  api = createApi({
    store,
    auth,
    key,
    origin: server.origin,
    maxMonitors: 20,
    execute: async () => {
      throw new Error("No assigned checks");
    },
  });
  const created = (await createAgent(store, { name: "CLI" }))!;
  const env = {
    AGENT_SERVER_URL: server.origin,
    AGENT_ALLOW_HTTP_LOOPBACK: "true",
    AGENT_STATE_DIR: directory,
    AGENT_ENROLLMENT_TOKEN: created.enrollmentToken,
    AGENT_ENROLLMENT_TOKEN_FILE: "",
  };
  const children: ReturnType<typeof cli>[] = [];
  try {
    const enrollment = cli("enroll", env);
    children.push(enrollment);
    expect(await enrollment.finished).toBe(0);
    const saved = (await loadSession(directory))!;
    const runtime = cli("run", { ...env, AGENT_ENROLLMENT_TOKEN: "" });
    children.push(runtime);
    await vi.waitFor(async () => expect(await healthy(directory)).toBe(true), {
      timeout: 5000,
      interval: 50,
    });
    const duplicate = cli("run", { ...env, AGENT_ENROLLMENT_TOKEN: "" });
    children.push(duplicate);
    expect(await duplicate.finished).toBe(1);
    runtime.child.kill("SIGTERM");
    expect(await runtime.finished).toBe(0);
    expect((await loadSession(directory))!.credential).toBe(saved.credential);
    const output = children.map((c) => c.output()).join("");
    expect(output).toContain("agent.enrolled");
    expect(output).toContain("agent.stopped");
    expect(output).not.toContain(created.enrollmentToken);
    expect(output).not.toContain(saved.credential);
  } finally {
    for (const item of children)
      if (item.child.exitCode === null && item.child.signalCode === null)
        item.child.kill("SIGKILL");
    await Promise.allSettled(children.map((c) => c.finished));
    await server.close();
    store.sqlite.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);
