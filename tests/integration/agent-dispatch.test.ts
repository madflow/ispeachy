import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { fixture } from "../support/database";
import { addMonitor } from "../support/monitors";
import { authenticated } from "../support/auth";
import { key, origin } from "../support/constants";
import {
  agentJobs,
  monitors,
  incidents,
  outbox,
  channels,
  checkBuckets,
  maintenance,
} from "../../packages/db/src/index";
import {
  createAgent,
  enrollAgent,
  heartbeatAgent,
  renewAgentEnrollment,
  revokeAgent,
  assignMonitorAgent,
  pollAgentJobs,
  manualAgentCheck,
  queueManualAgentCheck,
  submitAgentResult,
  schedule,
} from "../../packages/domain/src/index";
import { createApi } from "../../apps/web/src/backend/api";

let store: ReturnType<typeof fixture>;
const start = Math.floor(Date.now() / 60000) * 60000;
const metadata = { protocolVersion: 1, version: "test", capabilities: ["http"] };
const native = vi.fn(async () => ({ ok: true, latency: 1, message: "OK", observedAt: Date.now() }));
beforeEach(() => {
  store = fixture();
  native.mockClear();
});
afterEach(() => store.sqlite.close());
async function enrolledAgent() {
  const created = (await createAgent(store, { name: "Agent" }, start - 2000))!;
  return (await enrollAgent(store, { ...metadata, token: created.enrollmentToken }, start - 1000))!;
}
async function setup(overrides: Record<string, unknown> = {}) {
  const agent = await enrolledAgent();
  const monitor = await addMonitor(store, overrides);
  expect(await assignMonitorAgent(store, monitor.id, { agentId: agent.id })).toBe("ok");
  await schedule(store, key, native, start);
  return { agent, monitor };
}
async function poll(credential: string, now = start + 1000) {
  const result = await pollAgentJobs(store, key, credential, now);
  expect(result.status).toBe("ok");
  if (result.status !== "ok") throw new Error("Expected successful poll");
  return result.items;
}
function result(job: Awaited<ReturnType<typeof poll>>[number], ok = true, now = start + 2000) {
  return {
    protocolVersion: 1,
    jobId: job.jobId,
    lease: job.lease,
    result: {
      success: true,
      observation: { ok, latency: 12, message: "secret target password", observedAt: now },
    },
  };
}

it("dispatches only explicitly assigned jobs and keeps unassigned native execution", async () => {
  const { agent, monitor } = await setup({
    headers: { Authorization: "Bearer target-secret" },
    tags: ["private"],
  });
  const other = await enrolledAgent();
  const local = await addMonitor(store);
  await schedule(store, key, native, start);
  expect(native).toHaveBeenCalledTimes(1);
  expect(native.mock.calls[0]).toBeDefined();
  expect(await poll(other.credential)).toEqual([]);
  const jobs = await poll(agent.credential);
  expect(jobs).toHaveLength(1);
  expect(jobs[0].job.id).toBe(monitor.id);
  expect(jobs[0].job.config.headers.Authorization).toBe("Bearer target-secret");
  expect(jobs[0].job.config.tags).toEqual([]);
  expect(jobs[0].job.config.channelIds).toEqual([]);
  expect(JSON.stringify(await store.db.select().from(agentJobs).all())).not.toContain(
    "target-secret",
  );
  expect(await submitAgentResult(store, key, other.credential, result(jobs[0]), start + 2000)).toBe(
    "conflict",
  );
  expect(await submitAgentResult(store, key, agent.credential, result(jobs[0]), start + 2000)).toBe(
    "accepted",
  );
  expect(await submitAgentResult(store, key, agent.credential, result(jobs[0]), start + 2001)).toBe(
    "conflict",
  );
  const saved = (await store.db.select().from(monitors).where(eq(monitors.id, monitor.id)).get())!;
  expect(saved.status).toBe("up");
  expect(saved.message).toBe("OK");
  expect(saved.lastChecked).toBe(start);
  expect(
    (await store.db.select().from(monitors).where(eq(monitors.id, local.id)).get())!.status,
  ).toBe("up");
  expect(await poll(agent.credential, start + 6000)).toEqual([]);
});

it("rejects unclaimed, forged, future and pre-delivery results", async () => {
  const { agent } = await setup();
  const pending = (await store.db.select().from(agentJobs).get())!;
  const forged = {
    protocolVersion: 1,
    jobId: pending.id,
    lease: pending.lease,
    result: {
      success: true,
      observation: { ok: true, latency: 1, message: "OK", observedAt: start + 2000 },
    },
  };
  expect(await submitAgentResult(store, key, agent.credential, forged, start + 2000)).toBe(
    "conflict",
  );
  const [job] = await poll(agent.credential);
  expect(
    await submitAgentResult(
      store,
      key,
      agent.credential,
      { ...result(job), lease: crypto.randomUUID() },
      start + 2000,
    ),
  ).toBe("conflict");
  expect(
    await submitAgentResult(
      store,
      key,
      agent.credential,
      result(job, true, start + 3000),
      start + 2000,
    ),
  ).toBe("conflict");
  expect(
    await submitAgentResult(store, key, agent.credential, result(job, true, start), start + 2000),
  ).toBe("conflict");
  expect(await submitAgentResult(store, key, agent.credential, result(job), start + 45000)).toBe(
    "conflict",
  );
  expect(await store.db.select().from(checkBuckets).all()).toHaveLength(0);
});

it.each(["edit", "pause", "reassign", "revoke", "renew", "delete"])(
  "invalidates a delivered job after %s",
  async (action) => {
    const { agent, monitor } = await setup();
    const [job] = await poll(agent.credential);
    if (action === "edit")
      await store.db
        .update(monitors)
        .set({ version: monitor.version + 2 })
        .where(eq(monitors.id, monitor.id))
        .run();
    if (action === "pause")
      await store.db
        .update(monitors)
        .set({ paused: true })
        .where(eq(monitors.id, monitor.id))
        .run();
    if (action === "reassign")
      await assignMonitorAgent(store, monitor.id, { agentId: (await enrolledAgent()).id });
    if (action === "revoke") await revokeAgent(store, agent.id, start + 1500);
    if (action === "renew") await renewAgentEnrollment(store, agent.id, start + 1500);
    if (action === "delete")
      await store.db.delete(monitors).where(eq(monitors.id, monitor.id)).run();
    expect(await submitAgentResult(store, key, agent.credential, result(job), start + 2000)).toBe(
      action === "revoke" || action === "renew" ? "unauthorized" : "conflict",
    );
    expect(await store.db.select().from(checkBuckets).all()).toHaveLength(0);
    expect(await store.db.select().from(incidents).all()).toHaveLength(0);
  },
);

it.each(["revoke", "version"])("rechecks %s inside the atomic result commit", async (action) => {
  const { agent, monitor } = await setup();
  const [job] = await poll(agent.credential);
  const racedStore = {
    ...store,
    atomic: async (queries: Parameters<typeof store.atomic>[0]) => {
      if (action === "revoke") await revokeAgent(store, agent.id, start + 1500);
      else
        await store.db
          .update(monitors)
          .set({ version: monitor.version + 2 })
          .where(eq(monitors.id, monitor.id))
          .run();
      await store.atomic(queries);
    },
  };
  expect(
    await submitAgentResult(racedStore, key, agent.credential, result(job), start + 2000),
  ).toBe("conflict");
  expect(await store.db.select().from(checkBuckets).all()).toHaveLength(0);
  expect(
    (await store.db.select().from(agentJobs).where(eq(agentJobs.id, job.jobId)).get())!
      .completionToken,
  ).toBeNull();
});

it("does not expose configurations after an unpolled job is invalidated", async () => {
  const { agent, monitor } = await setup({ headers: { Authorization: "never-deliver" } });
  await store.db.update(monitors).set({ paused: true }).where(eq(monitors.id, monitor.id)).run();
  expect(await poll(agent.credential)).toEqual([]);
});

it("does not expose cancelled jobs and does not let renewed credentials inherit old leases", async () => {
  const { agent, monitor } = await setup();
  const renewal = (await renewAgentEnrollment(store, agent.id, start + 100))!;
  const fresh = (await enrollAgent(
    store,
    { ...metadata, token: renewal.enrollmentToken },
    start + 200,
  ))!;
  expect(await poll(fresh.credential)).toEqual([]);
  expect(await assignMonitorAgent(store, monitor.id, { agentId: null })).toBe("ok");
  await schedule(store, key, native, start + 2000);
  expect(native).toHaveBeenCalledTimes(1);
});

it("bounds concurrent polling and in-flight work to five jobs per agent", async () => {
  const agent = await enrolledAgent();
  for (let i = 0; i < 7; i++) {
    const monitor = await addMonitor(store);
    await assignMonitorAgent(store, monitor.id, { agentId: agent.id });
  }
  await schedule(store, key, native, start);
  const attempts = await Promise.all([
    pollAgentJobs(store, key, agent.credential, start + 1000),
    pollAgentJobs(store, key, agent.credential, start + 1000),
  ]);
  expect(attempts.map((a) => a.status).sort()).toEqual(["ok", "rate_limited"]);
  const accepted = attempts.find((a) => a.status === "ok")!;
  if (accepted.status !== "ok") throw new Error("Expected accepted poll");
  expect(accepted.items).toHaveLength(5);
  expect(await poll(agent.credential, start + 6000)).toEqual([]);
  await submitAgentResult(store, key, agent.credential, result(accepted.items[0]), start + 2000);
  expect(await poll(agent.credential, start + 11000)).toHaveLength(1);
});

it("keeps offline, infrastructure-failed and missing results stale without target DOWN", async () => {
  const { agent, monitor } = await setup({ interval: 3600 });
  const [job] = await poll(agent.credential);
  const executionError = {
    protocolVersion: 1,
    jobId: job.jobId,
    lease: job.lease,
    result: { success: false, error: { code: "EXECUTION", message: "secret internal error" } },
  };
  expect(await submitAgentResult(store, key, agent.credential, executionError, start + 2000)).toBe(
    "accepted",
  );
  expect(
    (await store.db.select().from(monitors).where(eq(monitors.id, monitor.id)).get())!.message,
  ).toBe("Agent execution unavailable");
  expect(await store.db.select().from(checkBuckets).all()).toHaveLength(0);
  const missed = await addMonitor(store, { interval: 3600 });
  await assignMonitorAgent(store, missed.id, { agentId: agent.id });
  await schedule(store, key, native, start + 3000);
  await schedule(store, key, native, start + 60000);
  expect(
    (await store.db.select().from(monitors).where(eq(monitors.id, missed.id)).get())!.status,
  ).toBe("stale");
  expect(await store.db.select().from(agentJobs).all()).toHaveLength(0);
  const offline = await addMonitor(store);
  await assignMonitorAgent(store, offline.id, { agentId: agent.id });
  await schedule(store, key, native, start + 120000);
  expect(
    (await store.db.select().from(monitors).where(eq(monitors.id, offline.id)).get())!.status,
  ).toBe("stale");
  expect(await store.db.select().from(incidents).all()).toHaveLength(0);
  expect(await store.db.select().from(outbox).all()).toHaveLength(0);
  expect(native).not.toHaveBeenCalled();
});

it("atomically consumes results with incidents/outbox and rolls back partial failures", async () => {
  const channelId = crypto.randomUUID();
  await store.db
    .insert(channels)
    .values({ id: channelId, name: "Test", type: "webhook", config: "encrypted" })
    .run();
  const { agent } = await setup({ channelIds: [channelId] });
  let [job] = await poll(agent.credential);
  expect(job.job.config.channelIds).toEqual([]);
  expect(
    await submitAgentResult(store, key, agent.credential, result(job, false), start + 2000),
  ).toBe("accepted");
  await heartbeatAgent(store, agent.credential, metadata, start + 59000);
  await schedule(store, key, native, start + 60000);
  [job] = await poll(agent.credential, start + 61000);
  store.sqlite.exec(
    "CREATE TRIGGER fail_outbox BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT,'test rollback'); END",
  );
  await expect(
    submitAgentResult(
      store,
      key,
      agent.credential,
      result(job, false, start + 62000),
      start + 62000,
    ),
  ).rejects.toThrow();
  expect(await store.db.select().from(incidents).all()).toHaveLength(0);
  expect(
    (await store.db.select().from(agentJobs).where(eq(agentJobs.id, job.jobId)).get())!
      .completionToken,
  ).toBeNull();
  store.sqlite.exec("DROP TRIGGER fail_outbox");
  const races = await Promise.all([
    submitAgentResult(
      store,
      key,
      agent.credential,
      result(job, false, start + 62000),
      start + 62000,
    ),
    submitAgentResult(
      store,
      key,
      agent.credential,
      result(job, false, start + 62000),
      start + 62000,
    ),
  ]);
  expect(races.sort()).toEqual(["accepted", "conflict"]);
  expect(await store.db.select().from(incidents).all()).toHaveLength(1);
  expect(await store.db.select().from(outbox).all()).toHaveLength(1);
  expect((await store.db.select().from(incidents).get())!.message).toBe("Agent check failed");
  await heartbeatAgent(store, agent.credential, metadata, start + 119000);
  await schedule(store, key, native, start + 120000);
  [job] = await poll(agent.credential, start + 121000);
  expect(
    await submitAgentResult(
      store,
      key,
      agent.credential,
      result(job, true, start + 122000),
      start + 122000,
    ),
  ).toBe("accepted");
  expect((await store.db.select().from(incidents).get())!.resolvedAt).toBe(start + 120000);
  expect((await store.db.select().from(outbox).all()).map((o) => o.kind).sort()).toEqual([
    "down",
    "recovery",
  ]);
});

it("suppresses agent-triggered incidents during maintenance", async () => {
  const { agent, monitor } = await setup();
  await store.db.update(monitors).set({ failures: 1 }).where(eq(monitors.id, monitor.id)).run();
  await store.db
    .insert(maintenance)
    .values({
      id: crypto.randomUUID(),
      title: "Work",
      startsAt: start - 1,
      endsAt: start + 60000,
      monitorIds: [monitor.id],
    })
    .run();
  const [job] = await poll(agent.credential);
  expect(
    await submitAgentResult(store, key, agent.credential, result(job, false), start + 2000),
  ).toBe("accepted");
  expect(await store.db.select().from(incidents).all()).toHaveLength(0);
  expect(JSON.stringify((await store.db.select().from(checkBuckets).get())!.samples)).toContain(
    "maintenance",
  );
});

it("requires a compatible enrolled agent and rejects push assignment", async () => {
  const pending = (await createAgent(store, { name: "Pending" }, start))!;
  const monitor = await addMonitor(store);
  expect(await assignMonitorAgent(store, monitor.id, { agentId: pending.id })).toBe("conflict");
  expect(await assignMonitorAgent(store, monitor.id, { agentId: crypto.randomUUID() })).toBe(
    "conflict",
  );
  const agent = await enrolledAgent();
  const push = await addMonitor(store, { type: "push" });
  expect(await assignMonitorAgent(store, push.id, { agentId: agent.id })).toBe("unsupported");
});

it("isolates failed, invalidated and expired manual checks from scheduling", async () => {
  const agent = await enrolledAgent();
  const { id } = await addMonitor(store);
  await assignMonitorAgent(store, id, { agentId: agent.id });
  const monitor = (await store.db.select().from(monitors).get())!;
  expect(await queueManualAgentCheck(store, monitor, start + 90000)).toBeNull();
  for (let i = 0; i < 3; i++) await queueManualAgentCheck(store, monitor, start);
  const [failed, expired, changed] = await poll(agent.credential);
  const failure = {
    ...result(failed),
    result: { success: false, error: { code: "EXECUTION", message: "private" } },
  };
  expect(await submitAgentResult(store, key, agent.credential, failure, start + 2000)).toBe(
    "accepted",
  );
  expect(await manualAgentCheck(store, id, failed.jobId, start + 2001)).toBeNull();
  expect(await manualAgentCheck(store, id, expired.jobId, start + 45000)).toBeNull();
  expect(
    await submitAgentResult(store, key, agent.credential, result(expired), start + 45000),
  ).toBe("conflict");
  expect(await store.db.select().from(monitors).get()).toEqual(monitor);
  await assignMonitorAgent(store, id, { agentId: null });
  expect(await submitAgentResult(store, key, agent.credential, result(changed), start + 3000)).toBe(
    "conflict",
  );
  expect(await manualAgentCheck(store, id, changed.jobId, start + 3000)).toBeNull();
});

it("protects API assignment/poll/result endpoints and blocks native manual fallback", async () => {
  const agent = await enrolledAgent(),
    monitor = await addMonitor(store);
  const { auth, cookie } = await authenticated(store);
  const api = createApi({ store, auth, key, origin, maxMonitors: 20, execute: native });
  const assignment = origin + `/api/v1/monitors/${monitor.id}/agent`;
  const adminHeaders = { cookie, origin, "content-type": "application/json" };
  expect(
    (
      await api.request(assignment, {
        method: "PUT",
        headers: { authorization: `Bearer ${agent.credential}` },
        body: JSON.stringify({ agentId: agent.id }),
      })
    ).status,
  ).toBe(401);
  expect(
    (
      await api.request(assignment, {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({ agentId: agent.id }),
      })
    ).status,
  ).toBe(200);
  const path = origin + `/api/v1/monitors/${monitor.id}/test`;
  const queued = await api.request(path, { method: "POST", headers: adminHeaders });
  expect(queued.status).toBe(202);
  const { jobId } = (await queued.json()) as { jobId: string };
  const receipt = path + "/" + jobId;
  expect((await api.request(receipt)).status).toBe(401);
  expect((await api.request(receipt, { headers: adminHeaders })).status).toBe(202);
  expect(native).not.toHaveBeenCalled();
  expect(
    (await api.request(origin + "/api/agent/jobs/poll", { method: "POST", headers: { cookie } }))
      .status,
  ).toBe(401);
  await heartbeatAgent(store, agent.credential, metadata, Date.now());
  await schedule(store, key, native);
  const agentHeaders = {
    authorization: `Bearer ${agent.credential}`,
    "content-type": "application/json",
  };
  const response = await api.request(origin + "/api/agent/jobs/poll", {
    method: "POST",
    headers: agentHeaders,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const jobs = (await response.json()) as { items: Awaited<ReturnType<typeof poll>> };
  expect(jobs.items).toHaveLength(2);
  const manual = jobs.items.find((j) => j.jobId === jobId)!;
  const before = await store.db.select().from(monitors).get();
  const submission = result(manual, false, Date.now());
  expect(await submitAgentResult(store, key, agent.credential, submission)).toBe("accepted");
  expect(await submitAgentResult(store, key, agent.credential, submission)).toBe("conflict");
  const completed = await api.request(receipt, { headers: adminHeaders });
  expect(completed.status).toBe(200);
  expect(await completed.json()).toEqual({
    ok: false,
    message: "Agent check failed",
    latency: 12,
    observedAt: submission.result.observation.observedAt,
  });
  expect(await store.db.select().from(monitors).get()).toEqual(before);
  expect(await store.db.select().from(checkBuckets).all()).toEqual([]);
  expect(await store.db.select().from(incidents).all()).toEqual([]);
  expect(await store.db.select().from(outbox).all()).toEqual([]);
  const res = await api.request(origin + "/api/agent/results", {
    method: "POST",
    headers: agentHeaders,
    body: JSON.stringify(
      result(
        jobs.items.find((j) => j.jobId !== jobId)!,
        true,
        Date.now(),
      ),
    ),
  });
  expect(res.status).toBe(200);
  expect(
    (await api.request(origin + "/api/agent/jobs/poll", { method: "POST", headers: agentHeaders }))
      .status,
  ).toBe(429);
});
