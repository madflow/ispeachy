import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { fixture } from "../../support/database";
import { authenticated } from "../../support/auth";
import { key, origin } from "../../support/constants";
import { createApi } from "../../../apps/web/src/backend/api";
import { agents, checkBuckets, incidents, monitors, outbox } from "../../../packages/db/src/index";
import {
  createAgent,
  enrollAgent,
  heartbeatAgent,
  schedule,
  pollAgentJobs,
  submitAgentResult,
  revokeAgent,
} from "../../../packages/domain/src/index";
import type { WebSocketResult } from "../../../packages/contracts/src/index";
let store: ReturnType<typeof fixture>;
beforeEach(() => {
  store = fixture();
});
afterEach(() => store.sqlite.close());
const input = {
  name: "Socket",
  type: "websocket",
  url: "wss://service.example/socket",
  wsMode: "message",
  wsSend: "private request",
  wsExpected: "private expected",
};
const metadata = { protocolVersion: 1 as const, version: "test", capabilities: ["websocket"] };
async function setup(applicationProtocols = ["http", "http-json"], nativeWorker = false) {
  const { auth, cookie } = await authenticated(store);
  const execute = vi.fn(async () => ({
    ok: true,
    latency: 7,
    message: "WebSocket message matched",
    websocket: { state: "matched" as const },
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
  const create = async (agentId: string | null, extra: Record<string, unknown> = {}) => {
    const response = await request("/api/v1/monitors", "POST", { ...input, ...extra, agentId });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  };
  return { execute, request, create };
}
async function agent(capabilities = ["websocket"]) {
  const created = (await createAgent(store, { name: "Socket agent" }))!;
  return (await enrollAgent(store, { token: created.enrollmentToken, ...metadata, capabilities }))!;
}
it("allows only standard-port Worker handshakes and never downgrades messages", async () => {
  const { request, create } = await setup(["http", "websocket"], true);
  const path = "/api/v1/monitors";
  const handshake = { name: input.name, type: input.type, url: input.url };
  expect((await request(path, "POST", handshake)).status).toBe(201);
  expect(
    (await request(path, "POST", { ...handshake, url: "wss://service.example:8443/socket" }))
      .status,
  ).toBe(409);
  expect((await request(path, "POST", input)).status).toBe(409);
  const assigned = await agent();
  const id = await create(assigned.id);
  expect((await request(path + "/" + id + "/agent", "PUT", { agentId: null })).status).toBe(409);
});
it("requires explicit compatible execution, preserves encrypted settings/assignment and rejects capability loss at result commit", async () => {
  const { execute, request, create } = await setup(),
    old = await agent(["http", "http-json", "tcp", "dns", "tls"]),
    ws = await agent();
  for (const agentId of [null, old.id])
    expect((await request("/api/v1/monitors", "POST", { ...input, agentId })).status).toBe(409);
  const id = await create(ws.id);
  expect(
    (
      await request(`/api/v1/monitors/${id}`, "PUT", {
        ...input,
        wsExpected: "changed private text",
      })
    ).status,
  ).toBe(200);
  const detail = await (await request(`/api/v1/monitors/${id}`)).json();
  expect(detail).toMatchObject({
    agentId: ws.id,
    config: { wsExpected: "changed private text", wsSend: "private request" },
  });
  expect(JSON.stringify(await store.db.select().from(monitors).all())).not.toMatch(
    /private request|changed private text/,
  );
  expect((await request(`/api/v1/monitors/${id}/test`, "POST")).status).toBe(409);
  for (const agentId of [null, old.id])
    expect((await request(`/api/v1/monitors/${id}/agent`, "PUT", { agentId })).status).toBe(409);
  const now = Date.now();
  await schedule(store, key, execute, now);
  expect(await pollAgentJobs(store, key, old.credential, now + 1000)).toMatchObject({
    status: "ok",
    items: [],
  });
  const jobs = await pollAgentJobs(store, key, ws.credential, now + 1000);
  if (jobs.status !== "ok") throw new Error("poll failed");
  expect(jobs.items).toHaveLength(1);
  expect(jobs.items[0].job.config).toMatchObject({
    type: "websocket",
    wsExpected: "changed private text",
  });
  await store.db
    .update(agents)
    .set({ capabilities: ["http", "tls"] })
    .where(eq(agents.id, ws.id))
    .run();
  const job = jobs.items[0];
  expect(
    await submitAgentResult(
      store,
      key,
      ws.credential,
      {
        protocolVersion: 1,
        jobId: job.jobId,
        lease: job.lease,
        result: {
          success: true,
          observation: {
            ok: true,
            message: "forged secret",
            latency: 1,
            observedAt: now + 2000,
            websocket: { state: "matched" },
          },
        },
      },
      now + 2000,
    ),
  ).toBe("conflict");
  expect(execute).not.toHaveBeenCalled();
  expect(await store.db.select().from(checkBuckets).all()).toHaveLength(0);
});
it("requires mode-compatible structured outcomes, recomputes safe messages and shares DOWN/recovery/stale semantics", async () => {
  const { execute, create, request } = await setup();
  const channelResponse = await request("/api/v1/channels", "POST", {
    name: "Socket webhook",
    type: "webhook",
    url: "https://hooks.example/socket",
  });
  expect(channelResponse.status).toBe(201);
  const channel = (await channelResponse.json()) as { id: string };
  const ws = await agent(),
    id = await create(ws.id, { channelIds: [channel.id] }),
    now = Date.now();
  const step = async (slot: number, result: WebSocketResult | null) => {
    await heartbeatAgent(store, ws.credential, metadata, slot);
    await schedule(store, key, execute, slot);
    const jobs = await pollAgentJobs(store, key, ws.credential, slot + 1000);
    if (jobs.status !== "ok") throw new Error("poll failed");
    expect(jobs.items).toHaveLength(1);
    const job = jobs.items[0];
    const submit = (structured?: WebSocketResult) =>
      submitAgentResult(
        store,
        key,
        ws.credential,
        {
          protocolVersion: 1,
          jobId: job.jobId,
          lease: job.lease,
          result: result
            ? {
                success: true,
                observation: {
                  ok: result.state !== "matched",
                  message: "secret raw agent payload",
                  latency: 1,
                  observedAt: slot + 2000,
                  ...(structured ? { websocket: structured } : {}),
                },
              }
            : { success: false, error: { code: "EXECUTION", message: "secret budget failure" } },
        },
        slot + 2000,
      );
    if (result) {
      expect(await submit()).toBe("conflict");
      expect(await submit({ state: "connected" })).toBe("conflict");
    }
    expect(await submit(result ?? undefined)).toBe("accepted");
    expect(await submit(result ?? undefined)).toBe("conflict");
    return (await store.db.select().from(monitors).where(eq(monitors.id, id)).get())!;
  };
  expect(await step(now, { state: "matched" })).toMatchObject({
    status: "up",
    message: "WebSocket message matched",
  });
  expect(await step(now + 60000, { state: "mismatch" })).toMatchObject({
    status: "up",
    message: "WebSocket message assertion failed",
  });
  expect(await step(now + 120000, { state: "binary" })).toMatchObject({
    status: "down",
    message: "WebSocket expected a text message",
  });
  expect(await store.db.select().from(incidents).all()).toHaveLength(1);
  expect(await step(now + 180000, { state: "matched" })).toMatchObject({ status: "up" });
  expect((await store.db.select().from(incidents).get())!.resolvedAt).not.toBeNull();
  const sampleCount = async () =>
    (await store.db.select().from(checkBuckets).all()).reduce(
      (count, row) => count + Object.keys(row.samples).length,
      0,
    );
  const count = await sampleCount();
  expect(count).toBe(4);
  expect(await step(now + 240000, null)).toMatchObject({
    status: "stale",
    message: "Agent execution unavailable",
  });
  expect(await sampleCount()).toBe(count);
  await schedule(store, key, execute, now + 420000);
  expect((await store.db.select().from(monitors).where(eq(monitors.id, id)).get())!.status).toBe(
    "stale",
  );
  expect(await sampleCount()).toBe(count);
  expect(JSON.stringify(await store.db.select().from(incidents).all())).not.toContain("secret");
  expect((await store.db.select().from(outbox).all()).map((row) => row.kind)).toEqual([
    "down",
    "recovery",
  ]);
  expect(execute).not.toHaveBeenCalled();
});
it("invalidates old leases on private configuration edits and revocation without replacing the executor", async () => {
  const { execute, request, create } = await setup(),
    ws = await agent(),
    id = await create(ws.id),
    now = Date.now();
  await schedule(store, key, execute, now);
  const jobs = await pollAgentJobs(store, key, ws.credential, now + 1000);
  if (jobs.status !== "ok") throw new Error("poll failed");
  const job = jobs.items[0],
    payload = {
      protocolVersion: 1,
      jobId: job.jobId,
      lease: job.lease,
      result: {
        success: true,
        observation: {
          ok: true,
          message: "forged",
          latency: 1,
          observedAt: now + 2000,
          websocket: { state: "matched" },
        },
      },
    };
  expect(
    (
      await request(`/api/v1/monitors/${id}`, "PUT", {
        ...input,
        wsSend: "changed private request",
      })
    ).status,
  ).toBe(200);
  expect(await submitAgentResult(store, key, ws.credential, payload, now + 2000)).toBe("conflict");
  await revokeAgent(store, ws.id, now + 3000);
  expect(await submitAgentResult(store, key, ws.credential, payload, now + 4000)).toBe(
    "unauthorized",
  );
  expect(await (await request(`/api/v1/monitors/${id}`)).json()).toMatchObject({ agentId: ws.id });
  expect(await store.db.select().from(checkBuckets).all()).toHaveLength(0);
  expect(execute).not.toHaveBeenCalled();
});
it("allows explicitly selected Node/manual execution without committing manual observations", async () => {
  const { execute, request, create } = await setup(["http", "websocket"]),
    id = await create(null);
  expect((await request(`/api/v1/monitors/${id}/test`, "POST")).status).toBe(200);
  expect(await store.db.select().from(checkBuckets).all()).toHaveLength(0);
  await schedule(store, key, execute);
  expect(execute).toHaveBeenCalledTimes(2);
  expect(await store.db.select().from(checkBuckets).all()).toHaveLength(1);
});
