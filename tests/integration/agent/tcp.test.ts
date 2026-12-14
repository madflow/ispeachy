import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fixture } from "../../support/database";
import { authenticated } from "../../support/auth";
import { key, origin } from "../../support/constants";
import { createApi } from "../../../apps/web/src/backend/api";
import {
  createAgent,
  enrollAgent,
  heartbeatAgent,
  schedule,
  pollAgentJobs,
  submitAgentResult,
} from "../../../packages/domain/src/index";
import { agents, monitors, checkBuckets } from "../../../packages/db/src/index";
import { eq } from "drizzle-orm";

let store: ReturnType<typeof fixture>;
beforeEach(() => {
  store = fixture();
});
afterEach(() => store.sqlite.close());
const input = { name: "TCP", type: "tcp", host: "service.example", port: 443 };
async function setup(applicationProtocols = ["http"], nativeWorker = false) {
  const { auth, cookie } = await authenticated(store);
  const execute = vi.fn(async () => ({
    ok: true,
    latency: 7,
    message: "TCP connection established",
    observedAt: Date.now(),
  }));
  const app = createApi({
    store,
    auth,
    key,
    origin,
    maxMonitors: 20,
    applicationProtocols,
    nativeWorker,
    execute,
  });
  const request = (path: string, method = "GET", data?: unknown) =>
    app.request(origin + path, {
      method,
      headers: { cookie, origin, "content-type": "application/json" },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
  return { execute, request };
}
async function agent(capabilities: string[]) {
  const created = (await createAgent(store, { name: "Agent" }))!;
  return (await enrollAgent(store, {
    token: created.enrollmentToken,
    protocolVersion: 1,
    version: "test",
    capabilities,
  }))!;
}

it("permits native TCP but rejects port 25 on creation, edits and agent detachment", async () => {
  const { request } = await setup(["http", "tcp"], true);
  const path = "/api/v1/monitors";
  const restricted = { ...input, port: 25 };
  expect((await request(path, "POST", restricted)).status).toBe(409);
  const response = await request(path, "POST", input);
  expect(response.status).toBe(201);
  const { id } = (await response.json()) as { id: string };
  expect((await request(path + "/" + id, "PUT", restricted)).status).toBe(409);
  const tcp = await agent(["tcp"]);
  expect((await request(path + "/" + id, "PUT", { ...restricted, agentId: tcp.id })).ok).toBe(true);
  expect((await request(path + "/" + id + "/agent", "PUT", { agentId: null })).status).toBe(409);
});
it("requires compatible agents on HTTP-only Workers and preserves assignment on edits without metadata", async () => {
  const { request, execute } = await setup();
  expect((await request("/api/v1/monitors", "POST", input)).status).toBe(409);
  const old = await agent(["http"]),
    tcp = await agent(["http", "tcp"]);
  expect((await request("/api/v1/monitors", "POST", { ...input, agentId: old.id })).status).toBe(
    409,
  );
  const response = await request("/api/v1/monitors", "POST", { ...input, agentId: tcp.id });
  expect(response.status).toBe(201);
  const created = (await response.json()) as { id: string; agentId: string };
  expect(created.agentId).toBe(tcp.id);
  expect((await request(`/api/v1/monitors/${created.id}/test`, "POST")).status).toBe(202);
  expect(
    (await request(`/api/v1/monitors/${created.id}`, "PUT", { ...input, port: 8443 })).status,
  ).toBe(200);
  const detail = (await (await request(`/api/v1/monitors/${created.id}`)).json()) as {
    agentId: string;
    config: { port: number; agentId?: string };
  };
  expect(detail.agentId).toBe(tcp.id);
  expect(detail.config.port).toBe(8443);
  expect(detail.config).not.toHaveProperty("agentId");
  expect(
    (await request(`/api/v1/monitors/${created.id}`, "PUT", { ...input, agentId: null })).status,
  ).toBe(409);
  expect(
    (await request(`/api/v1/monitors/${created.id}/agent`, "PUT", { agentId: null })).status,
  ).toBe(409);
  expect(
    (await request(`/api/v1/monitors/${created.id}/agent`, "PUT", { agentId: old.id })).status,
  ).toBe(409);
  expect(execute).not.toHaveBeenCalled();
});

it("allows explicit application TCP execution on Node/Docker", async () => {
  const { request, execute } = await setup(["http", "tcp"]);
  const response = await request("/api/v1/monitors", "POST", { ...input, agentId: null });
  expect(response.status).toBe(201);
  const created = (await response.json()) as { id: string };
  expect((await request(`/api/v1/monitors/${created.id}/test`, "POST")).status).toBe(200);
  expect(execute).toHaveBeenCalledTimes(1);
  const settings = (await (await request("/api/v1/settings")).json()) as {
    applicationProtocols: string[];
  };
  expect(settings.applicationProtocols).toEqual(["http", "tcp"]);
  await schedule(store, key, execute);
  expect((await store.db.select().from(monitors).get())!.status).toBe("up");
  expect(await store.db.select().from(checkBuckets).all()).toHaveLength(1);
});

it("isolates TCP dispatch from old agents and rejects results after capability removal", async () => {
  const { request, execute } = await setup();
  const tcp = await agent(["tcp"]),
    old = await agent(["http"]);
  const response = await request("/api/v1/monitors", "POST", { ...input, agentId: tcp.id });
  expect(response.status).toBe(201);
  const now = Date.now();
  await schedule(store, key, execute, now);
  const incapable = await pollAgentJobs(store, key, old.credential, now + 1000);
  expect(incapable).toMatchObject({ status: "ok", items: [] });
  const capable = await pollAgentJobs(store, key, tcp.credential, now + 1000);
  expect(capable.status).toBe("ok");
  if (capable.status !== "ok") throw new Error("Poll failed");
  expect(capable.items).toHaveLength(1);
  expect(capable.items[0].job.config.type).toBe("tcp");
  expect(execute).not.toHaveBeenCalled();
  await store.db
    .update(agents)
    .set({ capabilities: ["http"] })
    .where(eq(agents.id, tcp.id))
    .run();
  const job = capable.items[0];
  expect(
    await submitAgentResult(
      store,
      key,
      tcp.credential,
      {
        protocolVersion: 1,
        jobId: job.jobId,
        lease: job.lease,
        result: {
          success: true,
          observation: { ok: true, latency: 1, message: "OK", observedAt: now + 2000 },
        },
      },
      now + 2000,
    ),
  ).toBe("conflict");
  expect(await store.db.select().from(checkBuckets).all()).toHaveLength(0);
  await heartbeatAgent(
    store,
    tcp.credential,
    { protocolVersion: 1, version: "test", capabilities: ["tcp"] },
    now + 60000,
  );
});
