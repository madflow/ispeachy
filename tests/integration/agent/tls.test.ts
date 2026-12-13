import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { fixture } from "../../support/database";
import { authenticated } from "../../support/auth";
import { key, origin } from "../../support/constants";
import { createApi } from "../../../apps/web/src/backend/api";
import { agents, checkBuckets, incidents, outbox } from "../../../packages/db/src/index";
import {
  createAgent,
  enrollAgent,
  heartbeatAgent,
  schedule,
  pollAgentJobs,
  submitAgentResult,
} from "../../../packages/domain/src/index";
import type { TlsResult } from "../../../packages/contracts/src/index";
let store: ReturnType<typeof fixture>;
beforeEach(() => {
  store = fixture();
});
afterEach(() => store.sqlite.close());
const input = {
  name: "TLS",
  type: "tls",
  host: "service.example",
  port: 443,
  tlsWarnDays: 30,
  tlsFailDays: 7,
};
const metadata = { protocolVersion: 1 as const, version: "test", capabilities: ["tls"] };
async function setup(applicationProtocols = ["http"]) {
  const { auth, cookie } = await authenticated(store);
  const execute = vi.fn(async () => ({
    ok: true,
    latency: 7,
    message: "TLS certificate valid",
    observedAt: Date.now(),
  }));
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
  return { execute, request, create };
}
async function agent(capabilities = ["tls"]) {
  const created = (await createAgent(store, { name: "Agent" }))!;
  return (await enrollAgent(store, { token: created.enrollmentToken, ...metadata, capabilities }))!;
}
it("enforces TLS executor selection, threshold validation and assignment retention without fallback", async () => {
  const { request, execute, create } = await setup(),
    old = await agent(["http", "tcp", "dns"]),
    tls = await agent();
  expect((await request("/api/v1/monitors", "POST", input)).status).toBe(409);
  expect((await request("/api/v1/monitors", "POST", { ...input, agentId: old.id })).status).toBe(
    409,
  );
  expect(
    (await request("/api/v1/monitors", "POST", { ...input, agentId: tls.id, tlsWarnDays: 3 }))
      .status,
  ).toBe(400);
  const id = await create(tls.id);
  expect(
    (await request(`/api/v1/monitors/${id}`, "PUT", { ...input, tlsWarnDays: 45 })).status,
  ).toBe(200);
  const detail = (await (await request(`/api/v1/monitors/${id}`)).json()) as {
    agentId: string;
    config: Record<string, unknown>;
  };
  expect(detail.agentId).toBe(tls.id);
  expect(detail.config).toMatchObject({ tlsWarnDays: 45, tlsFailDays: 7 });
  expect(detail.config).not.toHaveProperty("agentId");
  expect((await request(`/api/v1/monitors/${id}/test`, "POST")).status).toBe(409);
  expect((await request(`/api/v1/monitors/${id}/agent`, "PUT", { agentId: null })).status).toBe(
    409,
  );
  expect((await request(`/api/v1/monitors/${id}`, "PUT", { ...input, agentId: null })).status).toBe(
    409,
  );
  const now = Date.now();
  await schedule(store, key, execute, now);
  const jobs = await pollAgentJobs(store, key, tls.credential, now + 1000);
  if (jobs.status !== "ok") throw new Error("poll failed");
  expect(jobs.items).toHaveLength(1);
  expect(jobs.items[0].job.config.type).toBe("tls");
  expect(await pollAgentJobs(store, key, old.credential, now + 1000)).toMatchObject({
    status: "ok",
    items: [],
  });
  await store.db
    .update(agents)
    .set({ capabilities: ["http", "tcp", "dns"] })
    .where(eq(agents.id, tls.id))
    .run();
  expect(
    await submitAgentResult(
      store,
      key,
      tls.credential,
      {
        protocolVersion: 1,
        jobId: jobs.items[0].jobId,
        lease: jobs.items[0].lease,
        result: {
          success: true,
          observation: {
            ok: true,
            message: "forged",
            latency: 1,
            observedAt: now + 2000,
            tls: { state: "hostname" },
          },
        },
      },
      now + 2000,
    ),
  ).toBe("conflict");
  expect(execute).not.toHaveBeenCalled();
  expect(await store.db.select().from(checkBuckets).all()).toHaveLength(0);
});
it("recomputes agent warning/failure results from structured metadata and stored thresholds, never raw text", async () => {
  const { request, execute, create } = await setup(),
    tls = await agent(),
    id = await create(tls.id),
    now = Date.now();
  const step = async (slot: number, result: TlsResult) => {
    await heartbeatAgent(store, tls.credential, metadata, slot);
    await schedule(store, key, execute, slot);
    const jobs = await pollAgentJobs(store, key, tls.credential, slot + 1000);
    if (jobs.status !== "ok") throw new Error("poll failed");
    expect(jobs.items).toHaveLength(1);
    const job = jobs.items[0];
    const submit = (withTls: boolean) =>
      submitAgentResult(
        store,
        key,
        tls.credential,
        {
          protocolVersion: 1,
          jobId: job.jobId,
          lease: job.lease,
          result: {
            success: true,
            observation: {
              ok: result.state !== "verified",
              message: "secret raw agent certificate diagnostic",
              latency: 1,
              observedAt: slot + 2000,
              ...(withTls ? { tls: result } : {}),
            },
          },
        },
        slot + 2000,
      );
    expect(await submit(false)).toBe("conflict");
    expect(await submit(true)).toBe("accepted");
    expect(await submit(true)).toBe("conflict");
    return (await (await request(`/api/v1/monitors/${id}`)).json()) as {
      message: string;
      status: string;
    };
  };
  const verified = (days: number): TlsResult => ({
    state: "verified",
    validFrom: now - 86400000,
    validUntil: now + days * 86400000,
  });
  expect(await step(now, verified(20))).toMatchObject({
    status: "up",
    message: "TLS expiry warning: certificate expires in 20 days",
  });
  expect(await store.db.select().from(incidents).all()).toHaveLength(0);
  expect(await store.db.select().from(outbox).all()).toHaveLength(0);
  expect(await step(now + 60000, verified(3))).toMatchObject({
    status: "up",
    message: expect.stringContaining("TLS expiry threshold reached"),
  });
  expect(await step(now + 120000, { state: "hostname" })).toMatchObject({
    status: "down",
    message: "TLS certificate hostname mismatch",
  });
  expect(await store.db.select().from(incidents).all()).toHaveLength(1);
  expect(await step(now + 180000, verified(90))).toMatchObject({
    status: "up",
    message: expect.stringContaining("TLS certificate valid"),
  });
  const rows = await store.db.select().from(incidents).all();
  expect(rows[0].resolvedAt).not.toBeNull();
  expect(execute).not.toHaveBeenCalled();
  expect(JSON.stringify(rows)).not.toContain("secret");
});
it("permits explicitly selected Node TLS/manual execution", async () => {
  const { request, execute, create } = await setup(["http", "tcp", "dns", "tls"]),
    id = await create(null);
  expect((await request(`/api/v1/monitors/${id}/test`, "POST")).status).toBe(200);
  await schedule(store, key, execute);
  expect(execute).toHaveBeenCalledTimes(2);
  expect(await store.db.select().from(checkBuckets).all()).toHaveLength(1);
});
