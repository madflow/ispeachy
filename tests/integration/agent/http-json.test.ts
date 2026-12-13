import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { fixture } from "../../support/database";
import { authenticated } from "../../support/auth";
import { key, origin } from "../../support/constants";
import { createApi } from "../../../apps/web/src/backend/api";
import { agents, checkBuckets, incidents, monitors } from "../../../packages/db/src/index";
import {
  createAgent,
  enrollAgent,
  heartbeatAgent,
  schedule,
  pollAgentJobs,
  submitAgentResult,
} from "../../../packages/domain/src/index";
import { executeHttp } from "../../../packages/probes/src/index";
import type { ProbeJob } from "../../../packages/contracts/src/index";
let store: ReturnType<typeof fixture>;
beforeEach(() => {
  store = fixture();
});
afterEach(() => store.sqlite.close());
const input = {
  name: "HTTP JSON",
  type: "http-json",
  url: "https://service.example",
  jsonAssertions: [{ pointer: "/status", operator: "equals", value: "ok" }],
};
const metadata = {
  protocolVersion: 1 as const,
  version: "test",
  capabilities: ["http", "http-json"],
};
async function setup(applicationProtocols = ["http", "http-json"]) {
  const { auth, cookie } = await authenticated(store);
  let body = '{"status":"ok"}';
  const execute = vi.fn(async (job: ProbeJob) =>
    executeHttp(job.config, { dns: false, fetcher: async () => new Response(body) }),
  );
  const app = createApi({
    store,
    auth,
    key,
    origin,
    maxMonitors: 20,
    applicationProtocols,
    execute,
  });
  const request = (path: string, method = "GET", data?: unknown) =>
    app.request(origin + path, {
      method,
      headers: { cookie, origin, "content-type": "application/json" },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
  const create = async (agentId: string | null) => {
    const response = await request("/api/v1/monitors", "POST", { ...input, agentId });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  };
  return {
    request,
    create,
    execute,
    setBody: (text: string) => {
      body = text;
    },
  };
}
async function agent(capabilities = metadata.capabilities) {
  const created = (await createAgent(store, { name: "Agent" }))!;
  return (await enrollAgent(store, { token: created.enrollmentToken, ...metadata, capabilities }))!;
}
it("rejects HTTP-only agents, preserves assertion/assignment edits and guards against capability removal", async () => {
  const { request, create, execute } = await setup(["http"]),
    old = await agent(["http", "tcp", "dns", "tls"]),
    json = await agent();
  expect((await request("/api/v1/monitors", "POST", { ...input, agentId: null })).status).toBe(409);
  expect((await request("/api/v1/monitors", "POST", { ...input, agentId: old.id })).status).toBe(
    409,
  );
  expect(
    (await request("/api/v1/monitors", "POST", { ...input, agentId: json.id, jsonAssertions: [] }))
      .status,
  ).toBe(400);
  const id = await create(json.id);
  const jsonAssertions = [{ pointer: "/ready", operator: "equals", value: true }];
  expect(
    (await request(`/api/v1/monitors/${id}`, "PUT", { ...input, jsonAssertions })).status,
  ).toBe(200);
  const detail = (await (await request(`/api/v1/monitors/${id}`)).json()) as {
    agentId: string;
    config: Record<string, unknown>;
  };
  expect(detail.agentId).toBe(json.id);
  expect(detail.config.jsonAssertions).toEqual(jsonAssertions);
  expect(detail.config).not.toHaveProperty("agentId");
  expect((await request(`/api/v1/monitors/${id}/test`, "POST")).status).toBe(409);
  expect((await request(`/api/v1/monitors/${id}/agent`, "PUT", { agentId: old.id })).status).toBe(
    409,
  );
  const now = Date.now();
  await schedule(store, key, execute, now);
  expect(await pollAgentJobs(store, key, old.credential, now + 1000)).toMatchObject({
    status: "ok",
    items: [],
  });
  const jobs = await pollAgentJobs(store, key, json.credential, now + 1000);
  if (jobs.status !== "ok") throw new Error("poll failed");
  expect(jobs.items).toHaveLength(1);
  expect(jobs.items[0].job.config).toMatchObject({ type: "http-json", jsonAssertions });
  await store.db
    .update(agents)
    .set({ capabilities: ["http"] })
    .where(eq(agents.id, json.id))
    .run();
  const job = jobs.items[0];
  expect(
    await submitAgentResult(
      store,
      key,
      json.credential,
      {
        protocolVersion: 1,
        jobId: job.jobId,
        lease: job.lease,
        result: {
          success: true,
          observation: { ok: true, message: "OK", latency: 1, observedAt: now + 2000 },
        },
      },
      now + 2000,
    ),
  ).toBe("conflict");
  expect(await store.db.select().from(checkBuckets).all()).toHaveLength(0);
  expect(execute).not.toHaveBeenCalled();
});
it("persists assigned assertion failure/recovery and treats JSON limits as stale without native fallback", async () => {
  const { create, execute } = await setup(),
    json = await agent(),
    id = await create(json.id),
    now = Date.now();
  const step = async (slot: number, text: string) => {
    await heartbeatAgent(store, json.credential, metadata, slot);
    await schedule(store, key, execute, slot);
    const jobs = await pollAgentJobs(store, key, json.credential, slot + 1000);
    if (jobs.status !== "ok") throw new Error("poll failed");
    expect(jobs.items).toHaveLength(1);
    const job = jobs.items[0];
    let result;
    try {
      result = {
        success: true,
        observation: {
          ...(await executeHttp(job.job.config, {
            dns: false,
            fetcher: async () => new Response(text),
          })),
          observedAt: slot + 2000,
        },
      };
    } catch {
      result = {
        success: false,
        error: { code: "EXECUTION", message: "secret raw executor error" },
      };
    }
    expect(
      await submitAgentResult(
        store,
        key,
        json.credential,
        { protocolVersion: 1, jobId: job.jobId, lease: job.lease, result },
        slot + 2000,
      ),
    ).toBe("accepted");
    return (await store.db.select().from(monitors).where(eq(monitors.id, id)).get())!;
  };
  expect((await step(now, '{"status":"ok"}')).status).toBe("up");
  expect((await step(now + 60000, '{"status":"secret target value"}')).status).toBe("up");
  expect((await step(now + 120000, "secret invalid JSON")).status).toBe("down");
  expect(await store.db.select().from(incidents).all()).toHaveLength(1);
  expect((await step(now + 180000, '{"status":"ok"}')).status).toBe("up");
  const limited = await step(now + 240000, JSON.stringify(Array(4096).fill(0)));
  expect(limited.status).toBe("stale");
  expect(limited.message).toBe("Agent execution unavailable");
  expect(JSON.stringify(await store.db.select().from(incidents).all())).not.toContain("secret");
  expect(execute).not.toHaveBeenCalled();
});
it("executes native manual JSON checks without altering scheduled state, then commits scheduled observations", async () => {
  const { request, create, execute, setBody } = await setup(),
    id = await create(null);
  setBody('{"status":"down"}');
  const response = await request(`/api/v1/monitors/${id}/test`, "POST");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: false });
  expect(await store.db.select().from(checkBuckets).all()).toHaveLength(0);
  setBody('{"status":"ok"}');
  await schedule(store, key, execute);
  expect((await store.db.select().from(monitors).where(eq(monitors.id, id)).get())!.status).toBe(
    "up",
  );
});
