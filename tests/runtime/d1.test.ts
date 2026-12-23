import { afterAll, beforeAll, expect, it } from "vitest";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { readMigrations } from "../support/database";
import type { D1Database } from "@cloudflare/workers-types";
import {
  d1Store,
  channels,
  checkBuckets,
  monitors,
  agentJobs,
  incidents,
  outbox,
  maintenance,
} from "../../packages/db/src/index";
import { addMonitor } from "../../tests/support/monitors";
import { key, secret, email } from "../../tests/support/constants";
import { createAuth } from "../../packages/auth/src/index";
import {
  commitObservation,
  createAgent,
  enrollAgent,
  heartbeatAgent,
  revokeAgent,
  assignMonitorAgent,
  monitorExecutionGuard,
  pollAgentJobs,
  queueManualAgentCheck,
  manualAgentCheck,
  submitAgentResult,
  schedule,
  maintenanceFor,
  dependenciesFor,
  replaceDependencies,
  bulkGroupMonitors,
  bulkPauseMonitors,
} from "../../packages/domain/src/index";
import { sql, eq } from "drizzle-orm";
const options = convertV4MiniflareOptions({
  modules: true,
  // Execute the actual recurrence evaluator in workerd, not a copied algorithm.
  script:
    stripTypeScriptTypes(
      readFileSync(new URL("../../packages/domain/src/maintenance.ts", import.meta.url), "utf8"),
    ) +
    `
    export default { async fetch(request) {
      const {rule,now}=await request.json();
      return Response.json({active:recurringMaintenanceActive(rule,now)});
    } }`,
  d1Databases: ["DB"],
  compatibilityDate: "2026-08-01",
});
const mf = new Miniflare(options);
let store: ReturnType<typeof d1Store>;
beforeAll(async () => {
  const binding = await mf.getD1Database("DB");
  for (const sqlText of readMigrations()) {
    // Trigger bodies contain semicolons, so prepare each complete migration statement.
    const statements = sqlText.split("--> statement-breakpoint").filter((s) => s.trim());
    for (const statement of statements) await binding.prepare(statement).run();
  }
  store = d1Store(binding as unknown as D1Database);
});
afterAll(() => mf.dispose());
it("atomically consumes agent enrollment and enforces revocation on actual D1", async () => {
  const created = (await createAgent(store, { name: "D1 agent" }, 1000))!;
  const metadata = { protocolVersion: 1, version: "0.1.0", capabilities: ["http"] };
  const attempts = await Promise.all([
    enrollAgent(store, { ...metadata, token: created.enrollmentToken }, 2000),
    enrollAgent(store, { ...metadata, token: created.enrollmentToken }, 2000),
  ]);
  expect(attempts.filter(Boolean)).toHaveLength(1);
  const enrolled = attempts.find(Boolean)!;
  expect(await heartbeatAgent(store, enrolled.credential, metadata, 2001)).toBe("rate_limited");
  expect(await heartbeatAgent(store, enrolled.credential, metadata, 32000)).toBe("ok");
  await revokeAgent(store, created.id, 33000);
  expect(await heartbeatAgent(store, enrolled.credential, metadata, 64000)).toBe("unauthorized");
});
it.each(["tcp", "dns", "tls", "http-json", "websocket", "icmp"])(
  "evaluates %s protocol/agent execution guards on actual D1",
  async (type) => {
    const allowed = async (agentId: string | null, protocols = ["http"]) =>
      (
        await store.db.all<{ allowed: number }>(
          sql`SELECT ${monitorExecutionGuard(type, agentId, protocols)} AS allowed`,
        )
      )[0].allowed;
    expect(await allowed(null)).toBe(0);
    expect(
      await allowed(null, ["http", "http-json", "tcp", "dns", "tls", "websocket", "icmp"]),
    ).toBe(type === "icmp" ? 0 : 1);
    const created = (await createAgent(store, { name: `D1 ${type} capability` }))!;
    const agent = (await enrollAgent(store, {
      token: created.enrollmentToken,
      protocolVersion: 1,
      version: "test",
      capabilities: [type],
    }))!;
    expect(await allowed(agent.id)).toBe(1);
    await revokeAgent(store, agent.id);
    expect(await allowed(agent.id)).toBe(0);
  },
);
it("executes Drizzle queries against actual D1", async () => {
  await store.db
    .insert(channels)
    .values({ id: "channel", name: "Test", type: "webhook", config: "cipher" })
    .run();
  expect((await store.db.select().from(channels).get())?.id).toBe("channel");
});
it("rolls back failed D1 batches", async () => {
  await expect(
    store.atomic([
      sql`INSERT INTO channels VALUES('rollback','Test','webhook','cipher')`,
      sql`INSERT INTO nonexistent VALUES(1)`,
    ]),
  ).rejects.toThrow();
  expect(
    await store.db.select().from(channels).where(eq(channels.id, "rollback")).get(),
  ).toBeUndefined();
});
it("supports Better Auth provisioning and password login on D1", async () => {
  const config = { secret, url: "http://localhost:3000", adminEmail: email };
  const password = "d1-test-admin-password-123";
  await createAuth(store.db, { ...config, bootstrap: true }).api.signUpEmail({
    body: { email, password, name: "Administrator" },
  });
  const response = await createAuth(store.db, config).handler(
    new Request(config.url + "/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: config.url },
      body: JSON.stringify({ email, password }),
    }),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("set-cookie")).toContain("session_token");
  const auth = createAuth(store.db, config);
  const admin = (await store.db.query.user.findFirst())!;
  const permissions = { monitors: ["read"] };
  const created = await auth.api.createApiKey({
    body: { userId: admin.id, name: "Reader", permissions, expiresIn: 86400 },
  });
  expect((await auth.api.verifyApiKey({ body: { key: created.key, permissions } })).valid).toBe(
    true,
  );
  const headers = new Headers({
    cookie: response.headers
      .getSetCookie()
      .map((s) => s.split(";")[0])
      .join("; "),
  });
  const setup = await auth.api.enableTwoFactor({ headers, body: { password } });
  expect(setup.method === "totp" && setup.backupCodes.length > 0).toBe(true);
});
it("uses the same check pipeline on D1", async () => {
  const m = await addMonitor(store);
  await store.db.update(monitors).set({ lease: "lease" }).where(eq(monitors.id, m.id)).run();
  const slot = Math.floor(Date.now() / 60000) * 60000;
  expect(
    await commitObservation(
      store,
      m,
      "lease",
      slot,
      { ok: true, latency: 12, message: "OK", observedAt: Date.now() },
      key,
    ),
  ).toBe(true);
  expect(
    await store.db.select().from(checkBuckets).where(eq(checkBuckets.monitorId, m.id)).all(),
  ).toHaveLength(1);
});
it("atomically commits leased agent results and rolls back all side effects on D1", async () => {
  const now = Math.floor(Date.now() / 60000) * 60000;
  const created = (await createAgent(store, { name: "D1 executor" }, now - 2000))!;
  const enrolled = (await enrollAgent(
    store,
    {
      token: created.enrollmentToken,
      protocolVersion: 1,
      version: "test",
      capabilities: ["http"],
    },
    now - 1000,
  ))!;
  const channelId = crypto.randomUUID();
  await store.db
    .insert(channels)
    .values({ id: channelId, name: "Agent channel", type: "webhook", config: "cipher" })
    .run();
  const monitor = await addMonitor(store, { channelIds: [channelId], failureThreshold: 1 });
  await assignMonitorAgent(store, monitor.id, { agentId: enrolled.id });
  await schedule(
    store,
    key,
    async () => {
      throw new Error("Unexpected fallback");
    },
    now,
  );
  const before = (await store.db.select().from(monitors).where(eq(monitors.id, monitor.id)).get())!;
  const queued = await queueManualAgentCheck(store, before, now);
  if (!queued || !("jobId" in queued)) throw new Error("Missing manual job");
  const polled = await pollAgentJobs(store, key, enrolled.credential, now + 1000);
  expect(polled.status).toBe("ok");
  if (polled.status !== "ok") throw new Error("Expected poll");
  const manual = polled.items.find((j) => j.jobId === queued.jobId)!;
  const job = polled.items.find((j) => j.job.id === monitor.id && j.jobId !== queued.jobId)!;
  expect(job).toBeDefined();
  const result = {
    protocolVersion: 1,
    jobId: job.jobId,
    lease: job.lease,
    result: {
      success: true,
      observation: { ok: false, latency: 10, message: "Failure", observedAt: now + 2000 },
    },
  };
  const testResult = { ...result, jobId: manual.jobId, lease: manual.lease };
  expect(await submitAgentResult(store, key, enrolled.credential, testResult, now + 2000)).toBe(
    "accepted",
  );
  expect(await manualAgentCheck(store, monitor.id, manual.jobId, now + 3000)).toMatchObject({
    ok: false,
    message: "Agent check failed",
  });
  expect(await store.db.select().from(monitors).where(eq(monitors.id, monitor.id)).get()).toEqual(
    before,
  );
  const failingStore = {
    ...store,
    atomic: (queries: Parameters<typeof store.atomic>[0]) =>
      store.atomic([...queries, sql`INSERT INTO nonexistent VALUES(1)`]),
  };
  await expect(
    submitAgentResult(failingStore, key, enrolled.credential, result, now + 2000),
  ).rejects.toThrow();
  expect(
    (await store.db.select().from(agentJobs).where(eq(agentJobs.id, job.jobId)).get())!
      .completionToken,
  ).toBeNull();
  expect(
    await store.db.select().from(incidents).where(eq(incidents.monitorId, monitor.id)).all(),
  ).toHaveLength(0);
  expect(
    await store.db.select().from(checkBuckets).where(eq(checkBuckets.monitorId, monitor.id)).all(),
  ).toHaveLength(0);
  const race = await Promise.all([
    submitAgentResult(store, key, enrolled.credential, result, now + 2000),
    submitAgentResult(store, key, enrolled.credential, result, now + 2000),
  ]);
  expect(race.sort()).toEqual(["accepted", "conflict"]);
  expect(
    await store.db.select().from(incidents).where(eq(incidents.monitorId, monitor.id)).all(),
  ).toHaveLength(1);
  expect(
    await store.db.select().from(outbox).where(eq(outbox.monitorId, monitor.id)).all(),
  ).toHaveLength(1);
});

it("persists and evaluates recurring/paused maintenance on actual D1", async () => {
  const monitor = await addMonitor(store);
  const id = crypto.randomUUID();
  await store.db
    .insert(maintenance)
    .values({
      id,
      title: "D1 recurring",
      monitorIds: [monitor.id],
      recurrence: {
        timeZone: "Europe/Berlin",
        weekdays: [0],
        startTime: "02:00",
        durationMinutes: 30,
        startDate: "2026-01-01",
        endDate: null,
      },
    })
    .run();
  expect(await maintenanceFor(store, monitor.id, Date.parse("2026-10-25T00:15:00Z"))).toBe(true);
  expect(await maintenanceFor(store, monitor.id, Date.parse("2026-10-25T01:15:00Z"))).toBe(true);
  expect(await maintenanceFor(store, monitor.id, Date.parse("2026-10-25T01:30:00Z"))).toBe(false);
  await store.db.update(maintenance).set({ enabled: false }).where(eq(maintenance.id, id)).run();
  expect(await maintenanceFor(store, monitor.id, Date.parse("2026-10-25T01:15:00Z"))).toBe(false);
  await store.db.delete(maintenance).where(eq(maintenance.id, id)).run();
});

it("evaluates DST gaps/repeats and overnight date bounds inside workerd", async () => {
  const rule = {
    timeZone: "Europe/Berlin",
    weekdays: [0],
    startTime: "02:00",
    durationMinutes: 30,
    startDate: "2026-01-01",
    endDate: null,
  };
  for (const [at, active] of [
    ["2026-10-25T00:15:00Z", true],
    ["2026-10-25T01:15:00Z", true],
    ["2026-10-25T01:30:00Z", false],
    ["2026-03-29T00:45:00Z", false],
    ["2026-03-29T01:15:00Z", false],
  ] as const) {
    const response = await mf.dispatchFetch("https://maintenance.test", {
      method: "POST",
      body: JSON.stringify({ rule, now: Date.parse(at) }),
    });
    expect(await response.json()).toEqual({ active });
  }
  const response = await mf.dispatchFetch("https://maintenance.test", {
    method: "POST",
    body: JSON.stringify({
      rule: {
        ...rule,
        timeZone: "Asia/Kathmandu",
        weekdays: [5],
        startTime: "23:30",
        durationMinutes: 120,
        startDate: "2026-11-06",
        endDate: "2026-11-06",
      },
      now: Date.parse("2026-11-06T19:00:00Z"),
    }),
  });
  expect(await response.json()).toEqual({ active: true });
});

it("atomically enforces dependency cycles and rollback on actual D1", async () => {
  const a = await addMonitor(store),
    b = await addMonitor(store),
    c = await addMonitor(store);
  expect(await replaceDependencies(store, a.id, { parentIds: [b.id] })).toBe(true);
  expect(await replaceDependencies(store, b.id, { parentIds: [c.id] })).toBe(true);
  expect(await replaceDependencies(store, c.id, { parentIds: [a.id] })).toBe(false);
  expect(await replaceDependencies(store, a.id, { parentIds: [a.id] })).toBe(false);
  expect((await dependenciesFor(store, a.id)).parentIds).toEqual([b.id]);
  await replaceDependencies(store, a.id, { parentIds: [] });
  await replaceDependencies(store, b.id, { parentIds: [] });
  const attempts = await Promise.all([
    replaceDependencies(store, a.id, { parentIds: [c.id] }),
    replaceDependencies(store, c.id, { parentIds: [a.id] }),
  ]);
  expect(attempts.filter(Boolean)).toHaveLength(1);
  expect(await replaceDependencies(store, a.id, { parentIds: [crypto.randomUUID()] })).toBe(false);
});

it("atomically pauses 100 monitors within actual D1 binding limits", async () => {
  const rows = [];
  for (let i = 0; i < 100; i++) rows.push(await addMonitor(store));
  expect(
    await bulkGroupMonitors(store, { monitorIds: rows.map((m) => m.id), groupName: "Fleet" }),
  ).toBe(true);
  expect(
    await store.db.select().from(monitors).where(eq(monitors.groupName, "Fleet")),
  ).toHaveLength(100);
  expect(await bulkPauseMonitors(store, { monitorIds: rows.map((m) => m.id), paused: true })).toBe(
    true,
  );
  expect(
    (await store.db.select().from(monitors).where(eq(monitors.id, rows[0]!.id)).get())!.paused,
  ).toBe(true);
  expect(
    await bulkPauseMonitors(store, {
      monitorIds: [rows[0]!.id, crypto.randomUUID()],
      paused: false,
    }),
  ).toBe(false);
  expect(
    (await store.db.select().from(monitors).where(eq(monitors.id, rows[0]!.id)).get())!.paused,
  ).toBe(true);
});
