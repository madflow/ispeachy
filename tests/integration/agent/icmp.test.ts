import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { fixture } from "../../support/database";
import { authenticated } from "../../support/auth";
import { key, origin } from "../../support/constants";
import { createApi } from "../../../apps/web/src/backend/api";
import {
  agents,
  monitors,
  checkBuckets,
  incidents,
  outbox,
  maintenance,
} from "../../../packages/db/src/index";
import {
  createAgent,
  enrollAgent,
  heartbeatAgent,
  assignMonitorAgent,
  schedule,
  pollAgentJobs,
  submitAgentResult,
  revokeAgent,
} from "../../../packages/domain/src/index";
import type { IcmpResult } from "../../../packages/contracts/src/index";
let store: ReturnType<typeof fixture>;
beforeEach(() => {
  store = fixture();
});
afterEach(() => store.sqlite.close());
const input = { name: "Ping", type: "icmp", host: "ping-target-secret.example", timeout: 1 };
const metadata = { protocolVersion: 1 as const, version: "test", capabilities: ["icmp"] };
async function agent(capabilities = ["icmp"]) {
  const a = (await createAgent(store, { name: "Agent" }))!;
  return (await enrollAgent(store, { token: a.enrollmentToken, ...metadata, capabilities }))!;
}
async function setup(applicationProtocols = ["http", "http-json"]) {
  const { auth, cookie } = await authenticated(store);
  const execute = vi.fn(async () => ({
    ok: true,
    latency: 1,
    message: "Unexpected fallback",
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
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
  const create = async (agentId: string, extra: Record<string, unknown> = {}) => {
    const r = await request("/api/v1/monitors", "POST", { ...input, ...extra, agentId });
    expect(r.status).toBe(201);
    return ((await r.json()) as { id: string }).id;
  };
  return { request, execute, create };
}
it("requires an explicitly compatible agent even when local protocols claim ICMP support", async () => {
  const { request, execute, create } = await setup(["http", "icmp"]);
  const old = await agent(["http"]),
    icmp = await agent();
  for (const agentId of [null, old.id])
    expect((await request("/api/v1/monitors", "POST", { ...input, agentId })).status).toBe(409);
  const id = await create(icmp.id);
  expect(
    (await request("/api/v1/monitors/" + id, "PUT", { ...input, name: "Edited ping" })).status,
  ).toBe(200);
  expect(await (await request("/api/v1/monitors/" + id)).json()).toMatchObject({
    agentId: icmp.id,
    config: { host: input.host },
  });
  expect(JSON.stringify(await store.db.select().from(monitors))).not.toContain(input.host);
  expect((await request("/api/v1/monitors/" + id + "/test", "POST")).status).toBe(202);
  expect(await assignMonitorAgent(store, id, { agentId: null }, ["icmp"])).toBe("conflict");
  expect(await assignMonitorAgent(store, id, { agentId: old.id })).toBe("conflict");
  await schedule(store, key, execute, Date.now());
  expect(execute).not.toHaveBeenCalled();
});
it("recomputes structured outcomes, rejects missing/over-budget RTTs and shares DOWN/recovery/stale semantics", async () => {
  const { execute, create, request } = await setup();
  const a = await agent();
  const channel = (await (
    await request("/api/v1/channels", "POST", {
      name: "Webhook",
      type: "webhook",
      url: "https://hooks.example",
    })
  ).json()) as { id: string };
  const id = await create(a.id, { channelIds: [channel.id] });
  const now = Date.now();
  const step = async (slot: number, result: IcmpResult | null) => {
    await heartbeatAgent(store, a.credential, metadata, slot);
    await schedule(store, key, execute, slot);
    const batch = await pollAgentJobs(store, key, a.credential, slot + 1000);
    if (batch.status !== "ok") throw new Error("No poll");
    expect(batch.items).toHaveLength(1);
    const job = batch.items[0]!;
    const submit = (icmp?: IcmpResult) =>
      submitAgentResult(
        store,
        key,
        a.credential,
        {
          protocolVersion: 1,
          jobId: job.jobId,
          lease: job.lease,
          result: result
            ? {
                success: true,
                observation: {
                  ok: result.state !== "reply",
                  latency: 9999,
                  message: "private process output",
                  observedAt: slot + 2000,
                  ...(icmp ? { icmp } : {}),
                },
              }
            : {
                success: false,
                error: { code: "EXECUTION", message: "private permissions error" },
              },
        },
        slot + 2000,
      );
    if (result) {
      expect(await submit()).toBe("conflict");
      expect(await submit({ state: "reply", roundTripMs: 9000 })).toBe("conflict");
    }
    expect(await submit(result ?? undefined)).toBe("accepted");
    expect(await submit(result ?? undefined)).toBe("conflict");
    return (await store.db.select().from(monitors).where(eq(monitors.id, id)).get())!;
  };
  expect(await step(now, { state: "reply", roundTripMs: 0.25 })).toMatchObject({
    status: "up",
    latency: 0.25,
    message: "ICMP echo reply received",
  });
  await step(now + 60000, { state: "no-reply", roundTripMs: null });
  expect(await step(now + 120000, { state: "no-reply", roundTripMs: null })).toMatchObject({
    status: "down",
    latency: null,
    message: "ICMP echo reply not received",
  });
  expect(await store.db.select().from(incidents)).toHaveLength(1);
  expect(await step(now + 180000, { state: "reply", roundTripMs: 1 })).toMatchObject({
    status: "up",
  });
  expect((await store.db.select().from(incidents).get())!.resolvedAt).not.toBeNull();
  const samples = async () =>
    (await store.db.select().from(checkBuckets)).reduce(
      (n, b) => n + Object.keys(b.samples).length,
      0,
    );
  expect(await samples()).toBe(4);
  expect(await step(now + 240000, null)).toMatchObject({ status: "stale" });
  expect(await samples()).toBe(4);
  expect(await store.db.select().from(outbox)).toHaveLength(2);
  expect(execute).not.toHaveBeenCalled();
});
it("rejects capability loss and revocation without consuming a result or inventing observations", async () => {
  const { execute, create } = await setup();
  const a = await agent();
  const id = await create(a.id);
  const now = Date.now();
  await schedule(store, key, execute, now);
  const batch = await pollAgentJobs(store, key, a.credential, now + 1000);
  if (batch.status !== "ok") throw new Error("No poll");
  const job = batch.items[0]!;
  const result = {
    protocolVersion: 1,
    jobId: job.jobId,
    lease: job.lease,
    result: {
      success: true,
      observation: {
        ok: true,
        latency: 1,
        message: "OK",
        observedAt: now + 2000,
        icmp: { state: "reply", roundTripMs: 1 },
      },
    },
  };
  await store.db
    .update(agents)
    .set({ capabilities: ["http"] })
    .where(eq(agents.id, a.id))
    .run();
  expect(await submitAgentResult(store, key, a.credential, result, now + 2000)).toBe("conflict");
  await revokeAgent(store, a.id, now + 2500);
  expect(await submitAgentResult(store, key, a.credential, result, now + 3000)).toBe(
    "unauthorized",
  );
  await schedule(store, key, execute, now + 60000);
  expect((await store.db.select().from(monitors).where(eq(monitors.id, id)).get())!.status).toBe(
    "stale",
  );
  expect(await store.db.select().from(checkBuckets)).toHaveLength(0);
  expect(execute).not.toHaveBeenCalled();
});
it("preserves recurring-maintenance suppression for agent ICMP observations", async () => {
  const { execute, create } = await setup();
  const a = await agent();
  const id = await create(a.id);
  const now = Date.now();
  await store.db
    .insert(maintenance)
    .values({
      id: crypto.randomUUID(),
      title: "Daily",
      monitorIds: [id],
      recurrence: {
        timeZone: "UTC",
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        startTime: "00:00",
        durationMinutes: 1440,
        startDate: "2000-01-01",
        endDate: null,
      },
    })
    .run();
  for (let i = 0; i < 2; i++) {
    const slot = now + i * 60000;
    await heartbeatAgent(store, a.credential, metadata, slot);
    await schedule(store, key, execute, slot);
    const batch = await pollAgentJobs(store, key, a.credential, slot + 1000);
    if (batch.status !== "ok") throw new Error("No poll");
    const job = batch.items[0]!;
    expect(
      await submitAgentResult(
        store,
        key,
        a.credential,
        {
          protocolVersion: 1,
          jobId: job.jobId,
          lease: job.lease,
          result: {
            success: true,
            observation: {
              ok: false,
              latency: null,
              message: "private",
              observedAt: slot + 2000,
              icmp: { state: "no-reply", roundTripMs: null },
            },
          },
        },
        slot + 2000,
      ),
    ).toBe("accepted");
  }
  expect(await store.db.select().from(incidents)).toHaveLength(0);
  const samples = (await store.db.select().from(checkBuckets)).flatMap((bucket) =>
    Object.values(bucket.samples),
  );
  expect(samples).toHaveLength(2);
  expect(samples).toEqual([
    expect.objectContaining({ s: "maintenance" }),
    expect.objectContaining({ s: "maintenance" }),
  ]);
});
