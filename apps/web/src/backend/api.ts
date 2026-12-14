import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { and, desc, eq, sql, or, lte, lt } from "drizzle-orm";
import {
  apikey,
  monitors,
  channels,
  statusPages,
  maintenance,
  incidents,
  outbox,
  rateLimit,
} from "@ispeachy/db";
import {
  apiKeyInput,
  supportsExecutorConfig,
  monitorInput,
  monitorMutationInput,
  validationIssues,
  validationMessage,
  channelInput,
  pageInput,
  maintenanceInput,
  agentCreateInput,
  agentEnrollmentInput,
  agentHeartbeatInput,
  agentAssignmentInput,
  agentResultInput,
  type MonitorInput,
  type ChannelInput,
  type MonitorView,
} from "@ispeachy/contracts";
import {
  seal,
  unseal,
  sha256,
  history,
  maintenanceFor,
  publicSummary,
  createAgent,
  listAgents,
  renewAgentEnrollment,
  revokeAgent,
  enrollAgent,
  heartbeatAgent,
  assignMonitorAgent,
  monitorExecutionGuard,
  pollAgentJobs,
  manualAgentCheck,
  queueManualAgentCheck,
  submitAgentResult,
} from "@ispeachy/domain";
import { z } from "zod";
import type { Runtime } from "./runtime";
import { badgeStatus, statusBadge } from "./badge";
import { statusMetrics } from "./metrics";
import { maintenanceForMany } from "@ispeachy/domain";
import { ExecutionError } from "@ispeachy/probes";

import { monitorDependenciesInput, bulkGroupInput, bulkPauseInput } from "@ispeachy/contracts";
import { bulkGroupMonitors, bulkPauseMonitors } from "@ispeachy/domain";
import { dependenciesFor, replaceDependencies } from "@ispeachy/domain";
const maintenanceEnabledInput = z.object({ enabled: z.boolean() }).strict();

function view(m: typeof monitors.$inferSelect, maint = false): MonitorView {
  const stale =
    !m.paused &&
    m.lastChecked !== null &&
    Date.now() - m.lastChecked > Math.max(180, m.interval * 2) * 1000;
  return {
    id: m.id,
    name: m.name,
    type: m.type as MonitorView["type"],
    status: maint ? "maintenance" : stale ? "stale" : (m.status as MonitorView["status"]),
    paused: m.paused,
    latency: m.latency,
    lastChecked: m.lastChecked,
    message: m.message,
    groupName: m.groupName,
    tags: m.tags,
    interval: m.interval,
    agentId: m.agentId,
  };
}
function readResource(path: string) {
  if (path === "/api/v1/monitors") return "monitors";
  if (path === "/api/v1/incidents") return "incidents";
  if (/^\/api\/v1\/monitors\/[^/]+\/history$/.test(path)) return "history";
}
export function createApi(rt: Runtime) {
  const app = new Hono<{ Variables: { adminId: string; automation?: boolean } }>();
  app.use(
    "*",
    bodyLimit({
      maxSize: 65536,
      onError: (c) => c.json({ error: { code: "TOO_LARGE", message: "Request too large" } }, 413),
    }),
  );
  app.onError((err, c) => {
    if (err instanceof SyntaxError)
      return c.json({ error: { code: "VALIDATION", message: "Invalid JSON" } }, 400);
    if (err instanceof z.ZodError)
      return c.json(
        {
          error: {
            code: "VALIDATION",
            message: validationMessage,
            details: validationIssues(err),
          },
        },
        400,
      );
    if (err instanceof ExecutionError)
      return c.json({ error: { code: "EXECUTION", message: err.message } }, 503);
    console.error("API error", err instanceof Error ? err.name : "unknown");
    return c.json({ error: { code: "INTERNAL", message: "Operation failed" } }, 500);
  });
  app.use("*", async (c, next) => {
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "same-origin");
    if (Number(c.req.header("content-length") || 0) > 65536)
      return c.json({ error: { code: "TOO_LARGE", message: "Request too large" } }, 413);
    await next();
  });
  app.get("/api/health", (c) => c.json({ ok: true }));
  app.on(["GET", "POST"], "/api/auth/*", async (c) => {
    const path = new URL(c.req.url).pathname;
    c.header("Cache-Control", "no-store");
    if (
      ![
        "/api/auth/sign-in/email",
        "/api/auth/sign-out",
        "/api/auth/get-session",
        "/api/auth/two-factor/enable",
        "/api/auth/two-factor/disable",
        "/api/auth/two-factor/verify-totp",
        "/api/auth/two-factor/verify-backup-code",
      ].includes(path)
    )
      return c.json({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
    return rt.auth.handler(c.req.raw);
  });
  app.use("/api/v1/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    const authorization = c.req.header("authorization");
    if (authorization !== undefined) {
      // Never retry with the browser cookie when a key is refused.
      const token = /^Bearer (\S+)$/i.exec(authorization)?.[1];
      if (!token?.startsWith("isp_"))
        return c.json({ error: { code: "UNAUTHORIZED", message: "Invalid API key" } }, 401);
      const resource = c.req.method === "GET" && readResource(c.req.path);
      if (!resource) return c.json({ error: { code: "FORBIDDEN", message: "Access denied" } }, 403);
      const result = await rt.auth.api.verifyApiKey({
        body: { key: token, permissions: { [resource]: ["read"] } },
      });
      if (result.error?.code === "RATE_LIMITED")
        return c.json({ error: { code: "RATE_LIMITED", message: "Too many requests" } }, 429);
      if (
        !result.valid ||
        !result.key ||
        result.key.referenceId !==
          (await rt.store.db.query.user.findFirst({ columns: { id: true } }))?.id
      )
        return c.json({ error: { code: "UNAUTHORIZED", message: "Invalid API key" } }, 401);
      c.set("automation", true);
      return next();
    }
    const session = await rt.auth.api.getSession({ headers: c.req.raw.headers });
    if (!session)
      return c.json({ error: { code: "UNAUTHORIZED", message: "Sign in required" } }, 401);
    const admin = await rt.store.db.query.user.findFirst();
    if (!admin || session.user.id !== admin.id)
      return c.json({ error: { code: "FORBIDDEN", message: "Access denied" } }, 403);
    if (
      !["GET", "HEAD"].includes(c.req.method) &&
      c.req.header("origin") !== new URL(rt.origin).origin
    )
      return c.json({ error: { code: "ORIGIN", message: "Untrusted origin" } }, 403);
    c.set("adminId", admin.id);
    await next();
  });
  const body = async <T>(c: { req: { raw: Request } }, schema: z.ZodType<T>) => {
    const text = await c.req.raw.text();
    if (text.length > 65536)
      throw new z.ZodError([{ code: "custom", path: [], message: "Request too large" }]);
    return schema.parse(JSON.parse(text));
  };
  app.post("/api/v1/api-keys", async (c) => {
    const { name, scopes, days } = await body(c, apiKeyInput);
    const created = await rt.auth.api.createApiKey({
      body: {
        userId: c.get("adminId"),
        name,
        expiresIn: days * 86400,
        permissions: Object.fromEntries(scopes.map((scope) => [scope.split(":")[0], ["read"]])),
      },
    });
    return c.json({ id: created.id, key: created.key, expiresAt: created.expiresAt }, 201);
  });
  app.get("/api/v1/api-keys", async (c) => {
    const rows = await rt.store.db
      .select({
        id: apikey.id,
        name: apikey.name,
        permissions: apikey.permissions,
        expiresAt: apikey.expiresAt,
        lastRequest: apikey.lastRequest,
      })
      .from(apikey)
      .where(eq(apikey.referenceId, c.get("adminId")))
      .orderBy(desc(apikey.createdAt))
      .all();
    return c.json({
      items: rows.map(({ permissions, ...row }) => ({
        ...row,
        scopes: Object.keys(JSON.parse(permissions ?? "{}")).map((name) => name + ":read"),
      })),
    });
  });
  app.delete("/api/v1/api-keys/:id", async (c) => {
    const deleted = await rt.store.db
      .delete(apikey)
      .where(and(eq(apikey.id, c.req.param("id")), eq(apikey.referenceId, c.get("adminId"))))
      .returning({ id: apikey.id })
      .get();
    if (!deleted) return c.json({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
    return c.json({ ok: true });
  });
  const executionGuard = (type: string, agentId: string | null) =>
    monitorExecutionGuard(type, agentId, rt.applicationProtocols ?? ["http", "http-json"]);
  const executionAllowed = async (type: string, agentId: string | null) => {
    const rows = await rt.store.db.all<{ allowed: number }>(
      sql`SELECT ${executionGuard(type, agentId)} AS allowed`,
    );
    return rows[0]?.allowed === 1;
  };
  const idempotentId = (value: string | undefined) =>
    value ? z.string().uuid().parse(value) : crypto.randomUUID();
  app.use("/api/agent/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.post("/api/agent/enroll", async (c) => {
    const enrolled = await enrollAgent(rt.store, await body(c, agentEnrollmentInput));
    return enrolled
      ? c.json(enrolled, 201)
      : c.json({ error: { code: "UNAUTHORIZED", message: "Invalid or expired enrollment" } }, 401);
  });
  const agentBearer = (authorization: string | undefined) =>
    authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
  app.post("/api/agent/jobs/poll", async (c) => {
    const result = await pollAgentJobs(
      rt.store,
      rt.key,
      agentBearer(c.req.header("authorization")),
    );
    if (result.status === "unauthorized")
      return c.json({ error: { code: "UNAUTHORIZED", message: "Invalid agent credential" } }, 401);
    if (result.status === "rate_limited") {
      c.header("Retry-After", "5");
      return c.json({ error: { code: "RATE_LIMIT", message: "Poll interval is 5 seconds" } }, 429);
    }
    return c.json({
      items: result.items,
      pollIntervalSeconds: result.pollIntervalSeconds,
      serverTime: result.serverTime,
    });
  });
  app.post("/api/agent/results", async (c) => {
    const result = await submitAgentResult(
      rt.store,
      rt.key,
      agentBearer(c.req.header("authorization")),
      await body(c, agentResultInput),
    );
    if (result === "unauthorized")
      return c.json({ error: { code: "UNAUTHORIZED", message: "Invalid agent credential" } }, 401);
    return result === "accepted"
      ? c.json({ ok: true })
      : c.json(
          { error: { code: "CONFLICT", message: "Job is not active or result is stale" } },
          409,
        );
  });
  app.post("/api/agent/heartbeat", async (c) => {
    const credential = agentBearer(c.req.header("authorization"));
    const result = await heartbeatAgent(rt.store, credential, await body(c, agentHeartbeatInput));
    if (result === "unauthorized")
      return c.json({ error: { code: "UNAUTHORIZED", message: "Invalid agent credential" } }, 401);
    if (result === "rate_limited") {
      c.header("Retry-After", "30");
      return c.json(
        { error: { code: "RATE_LIMIT", message: "Heartbeat interval is 30 seconds" } },
        429,
      );
    }
    return c.json({ ok: true, heartbeatIntervalSeconds: 30 });
  });
  app.get("/api/v1/agents", async (c) => c.json({ items: await listAgents(rt.store) }));
  app.post("/api/v1/agents", async (c) => {
    const created = await createAgent(rt.store, await body(c, agentCreateInput));
    return created
      ? c.json(created, 201)
      : c.json({ error: { code: "CAPACITY", message: "Agent capacity reached (20)" } }, 409);
  });
  app.post("/api/v1/agents/:id/enrollment", async (c) => {
    const renewed = await renewAgentEnrollment(
      rt.store,
      z.string().uuid().parse(c.req.param("id")),
    );
    return renewed
      ? c.json(renewed)
      : c.json({ error: { code: "NOT_FOUND", message: "Agent not found" } }, 404);
  });
  app.delete("/api/v1/agents/:id", async (c) => {
    const revoked = await revokeAgent(rt.store, z.string().uuid().parse(c.req.param("id")));
    return revoked
      ? c.json({ ok: true })
      : c.json({ error: { code: "NOT_FOUND", message: "Agent not found" } }, 404);
  });
  app.get("/api/v1/monitors", async (c) => {
    const rows = await rt.store.db
      .select()
      .from(monitors)
      .orderBy(desc(monitors.createdAt))
      .limit(101)
      .all();
    const page = rows.slice(0, 100);
    const maintained = await maintenanceForMany(
      rt.store,
      page.map((m) => m.id),
      Date.now(),
    );
    return c.json({
      ...(rows.length > 100 && !c.get("automation") ? { truncated: true } : {}),
      items: page.map((m) => {
        const item = view(m, maintained.has(m.id));
        if (!c.get("automation")) return item;
        const { id, name, type, status, paused, latency, lastChecked, interval } = item;
        return { id, name, type, status, paused, latency, lastChecked, interval };
      }),
    });
  });
  app.post("/api/v1/monitors/bulk-group", async (c) => {
    const input = await body(c, bulkGroupInput);
    if (!(await bulkGroupMonitors(rt.store, input)))
      return c.json(
        {
          error: {
            code: "CONFLICT",
            message: "Monitor selection changed; refresh before retrying",
          },
        },
        409,
      );
    return c.json({ ok: true, updated: input.monitorIds.length });
  });
  app.post("/api/v1/monitors/bulk-pause", async (c) => {
    const { monitorIds, paused } = await body(c, bulkPauseInput);
    if (!(await bulkPauseMonitors(rt.store, { monitorIds, paused })))
      return c.json(
        {
          error: {
            code: "CONFLICT",
            message: "Monitor selection changed; refresh before retrying",
          },
        },
        409,
      );
    return c.json({ ok: true, updated: monitorIds.length });
  });
  app.post("/api/v1/monitors", async (c) => {
    const mutation = await body(c, monitorMutationInput),
      input = monitorInput.parse(mutation),
      agentId = mutation.agentId ?? null,
      id = idempotentId(c.req.header("idempotency-key"));
    const existing = await rt.store.db.select().from(monitors).where(eq(monitors.id, id)).get();
    if (existing) return c.json(view(existing));
    if (
      !supportsExecutorConfig(input, agentId, rt.nativeWorker) ||
      !(await executionAllowed(input.type, agentId))
    )
      return c.json(
        {
          error: {
            code: "EXECUTOR",
            message: "Selected executor does not support this protocol",
          },
        },
        409,
      );
    const pushToken = input.type === "push" ? crypto.randomUUID() + crypto.randomUUID() : null;
    const config = await seal(input, rt.key),
      hash = pushToken ? await sha256(pushToken) : null;
    // Capacity check and creation are one statement, not a racy count-then-insert.
    await rt.store.atomic([
      sql`INSERT INTO monitors(id,name,type,agent_id,config,tags,interval,push_hash,created_at)
   SELECT ${id},${input.name},${input.type},${agentId},${config},${JSON.stringify(input.tags)},${input.interval},${hash},${Date.now()}
   WHERE (SELECT COUNT(*) FROM monitors)<${rt.maxMonitors} AND ${executionGuard(input.type, agentId)}`,
    ]);
    const row = await rt.store.db.select().from(monitors).where(eq(monitors.id, id)).get();
    if (!row)
      return c.json(
        { error: { code: "CAPACITY", message: "Installation monitor capacity reached" } },
        409,
      );
    return c.json({ ...view(row), pushToken }, 201);
  });
  app.get("/api/v1/monitors/:id", async (c) => {
    const m = await rt.store.db
      .select()
      .from(monitors)
      .where(eq(monitors.id, c.req.param("id")))
      .get();
    return m
      ? c.json({
          ...view(m, await maintenanceFor(rt.store, m.id, Date.now())),
          config: await unseal<MonitorInput>(m.config, rt.key),
        })
      : c.json({ error: { code: "NOT_FOUND", message: "Monitor not found" } }, 404);
  });
  app.put("/api/v1/monitors/:id", async (c) => {
    const mutation = await body(c, monitorMutationInput),
      input = monitorInput.parse(mutation);
    const existing = await rt.store.db
      .select()
      .from(monitors)
      .where(eq(monitors.id, c.req.param("id")))
      .get();
    if (!existing)
      return c.json({ error: { code: "NOT_FOUND", message: "Monitor not found" } }, 404);
    if (existing.type !== input.type)
      return c.json(
        { error: { code: "TYPE", message: "Create a new monitor to change its type" } },
        409,
      );
    const agentId = mutation.agentId === undefined ? existing.agentId : mutation.agentId;
    if (
      !supportsExecutorConfig(input, agentId, rt.nativeWorker) ||
      !(await executionAllowed(input.type, agentId))
    )
      return c.json(
        {
          error: { code: "EXECUTOR", message: "Selected executor does not support this protocol" },
        },
        409,
      );
    const updated = await rt.store.db
      .update(monitors)
      .set({
        agentId,
        ...(agentId !== existing.agentId
          ? {
              status: "stale",
              message: agentId === null ? "Awaiting application check" : "Awaiting assigned agent",
            }
          : {}),
        name: input.name,
        config: await seal(input, rt.key),
        tags: input.tags,
        interval: input.interval,
        version: sql`${monitors.version}+1`,
        lease: null,
        leaseUntil: 0,
        nextCheck: 0,
      })
      .where(
        and(
          eq(monitors.id, existing.id),
          eq(monitors.version, existing.version),
          executionGuard(input.type, agentId),
        ),
      )
      .returning({ id: monitors.id })
      .get();
    if (!updated)
      return c.json(
        { error: { code: "CONFLICT", message: "Monitor or executor changed; reload and retry" } },
        409,
      );
    return c.json({ ok: true });
  });
  app.delete("/api/v1/monitors/:id", async (c) => {
    await rt.store.db
      .delete(monitors)
      .where(eq(monitors.id, c.req.param("id")))
      .run();
    return c.json({ ok: true });
  });
  app.get("/api/v1/monitors/:id/dependencies", async (c) => {
    const id = c.req.param("id");
    const m = await rt.store.db
      .select({ id: monitors.id })
      .from(monitors)
      .where(eq(monitors.id, id))
      .get();
    if (!m) return c.json({ error: { code: "NOT_FOUND", message: "Monitor not found" } }, 404);
    return c.json(await dependenciesFor(rt.store, id));
  });
  app.put("/api/v1/monitors/:id/dependencies", async (c) => {
    const id = c.req.param("id"),
      input = await body(c, monitorDependenciesInput);
    const m = await rt.store.db
      .select({ id: monitors.id })
      .from(monitors)
      .where(eq(monitors.id, id))
      .get();
    if (!m) return c.json({ error: { code: "NOT_FOUND", message: "Monitor not found" } }, 404);
    if (!(await replaceDependencies(rt.store, id, input)))
      return c.json(
        {
          error: {
            code: "DEPENDENCIES",
            message:
              "Choose existing parents without self-dependencies or cycles; reload before retrying",
          },
        },
        409,
      );
    return c.json({ ok: true });
  });
  app.put("/api/v1/monitors/:id/agent", async (c) => {
    const result = await assignMonitorAgent(
      rt.store,
      z.string().uuid().parse(c.req.param("id")),
      await body(c, agentAssignmentInput),
      rt.applicationProtocols ?? ["http", "http-json"],
      rt,
    );
    if (result === "not_found")
      return c.json({ error: { code: "NOT_FOUND", message: "Monitor not found" } }, 404);
    if (result !== "ok")
      return c.json(
        {
          error: {
            code: "CONFLICT",
            message: "Select a compatible enrolled agent or a supported application executor",
          },
        },
        409,
      );
    return c.json({ ok: true });
  });
  app.post("/api/v1/monitors/:id/pause", async (c) => {
    const { paused } = await body(c, z.object({ paused: z.boolean() }));
    await rt.store.db
      .update(monitors)
      .set({
        paused,
        version: sql`${monitors.version}+1`,
        lease: null,
        leaseUntil: 0,
        nextCheck: 0,
      })
      .where(eq(monitors.id, c.req.param("id")))
      .run();
    return c.json({ ok: true });
  });
  app.post("/api/v1/monitors/:id/rotate-token", async (c) => {
    const token = crypto.randomUUID() + crypto.randomUUID();
    const row = await rt.store.db
      .update(monitors)
      .set({ pushHash: await sha256(token), lastPush: null })
      .where(and(eq(monitors.id, c.req.param("id")), eq(monitors.type, "push")))
      .returning()
      .get();
    return row
      ? c.json({ pushToken: token })
      : c.json({ error: { code: "NOT_FOUND", message: "Push monitor not found" } }, 404);
  });
  const unavailable = { error: { code: "CONFLICT", message: "Agent test unavailable or expired" } };
  app.get("/api/v1/monitors/:id/test/:jobId", async (c) => {
    const result = await manualAgentCheck(rt.store, c.req.param("id"), c.req.param("jobId"));
    if (!result) return c.json(unavailable, 409);
    return c.json(result, "jobId" in result ? 202 : 200);
  });
  app.post("/api/v1/monitors/:id/test", async (c) => {
    const monitor = await rt.store.db
      .select()
      .from(monitors)
      .where(eq(monitors.id, c.req.param("id")))
      .get();
    if (
      !monitor ||
      !["http", "http-json", "tcp", "dns", "tls", "websocket", "icmp"].includes(monitor.type)
    )
      return c.json({ error: { code: "NOT_FOUND", message: "Check monitor not found" } }, 404);
    const config = await unseal<MonitorInput>(monitor.config, rt.key);
    if (
      monitor.agentId === null &&
      (!(await executionAllowed(monitor.type, null)) ||
        !supportsExecutorConfig(config, null, rt.nativeWorker))
    )
      return c.json(
        {
          error: {
            code: "EXECUTOR",
            message: "Application executor does not support this protocol",
          },
        },
        409,
      );
    const now = Date.now(),
      windowStart = now - 3600000;
    const permit = await rt.store.db
      .insert(rateLimit)
      .values({ id: "manual-checks", key: "manual-checks", count: 1, lastRequest: now })
      .onConflictDoUpdate({
        target: rateLimit.key,
        set: {
          count: sql`CASE WHEN ${rateLimit.lastRequest} <= ${windowStart} THEN 1 ELSE ${rateLimit.count}+1 END`,
          lastRequest: sql`CASE WHEN ${rateLimit.lastRequest} <= ${windowStart} THEN ${now} ELSE ${rateLimit.lastRequest} END`,
        },
        setWhere: or(lte(rateLimit.lastRequest, windowStart), lt(rateLimit.count, 10)),
      })
      .returning()
      .get();
    if (!permit)
      return c.json(
        {
          error: { code: "RATE_LIMIT", message: "Installation test-check limit reached (10/hour)" },
        },
        429,
      );
    if (monitor.agentId !== null) {
      const result = await queueManualAgentCheck(rt.store, monitor, now);
      if (!result) return c.json(unavailable, 409);
      return c.json(result, "jobId" in result ? 202 : 200);
    }
    return c.json(await rt.execute({ id: monitor.id, slot: now, expiresAt: now + 15000, config }));
  });
  app.get("/api/v1/monitors/:id/history", async (c) =>
    c.json(
      await history(rt.store, c.req.param("id"), {
        hours: z.coerce
          .number()
          .int()
          .min(1)
          .max(168)
          .parse(c.req.query("hours") ?? 24),
        aggregates: c.req.query("aggregate") === "hourly",
      }),
    ),
  );
  app.get("/api/v1/incidents", async (c) => {
    const rows = await rt.store.db
      .select()
      .from(incidents)
      .orderBy(desc(incidents.startedAt))
      .limit(100)
      .all();
    return c.json({
      items: c.get("automation")
        ? rows.map(({ id, monitorId, startedAt, resolvedAt }) => ({
            id,
            monitorId,
            startedAt,
            resolvedAt,
          }))
        : rows,
    });
  });
  app.get("/api/v1/channels", async (c) =>
    c.json({
      items: await rt.store.db
        .select({ id: channels.id, name: channels.name, type: channels.type })
        .from(channels)
        .limit(100)
        .all(),
    }),
  );
  app.post("/api/v1/channels", async (c) => {
    const config = await body(c, channelInput),
      id = idempotentId(c.req.header("idempotency-key"));
    await rt.store.db
      .insert(channels)
      .values({ id, name: config.name, type: config.type, config: await seal(config, rt.key) })
      .onConflictDoNothing()
      .run();
    return c.json({ id }, 201);
  });
  app.get("/api/v1/channels/:id", async (c) => {
    const channel = await rt.store.db
      .select()
      .from(channels)
      .where(eq(channels.id, c.req.param("id")))
      .get();
    if (!channel)
      return c.json({ error: { code: "NOT_FOUND", message: "Channel not found" } }, 404);
    return c.json({ id: channel.id, config: await unseal<ChannelInput>(channel.config, rt.key) });
  });
  app.put("/api/v1/channels/:id", async (c) => {
    const config = await body(c, channelInput);
    const updated = await rt.store.db
      .update(channels)
      .set({
        name: config.name,
        type: config.type,
        config: await seal(config, rt.key),
      })
      .where(eq(channels.id, c.req.param("id")))
      .returning({ id: channels.id })
      .get();
    if (!updated)
      return c.json({ error: { code: "NOT_FOUND", message: "Channel not found" } }, 404);
    return c.json(updated);
  });
  app.delete("/api/v1/channels/:id", async (c) => {
    await rt.store.db
      .delete(channels)
      .where(eq(channels.id, c.req.param("id")))
      .run();
    return c.json({ ok: true });
  });
  app.post("/api/v1/channels/:id/test", async (c) => {
    const id = c.req.param("id"),
      channel = await rt.store.db.select().from(channels).where(eq(channels.id, id)).get();
    if (!channel)
      return c.json({ error: { code: "NOT_FOUND", message: "Channel not found" } }, 404);
    const now = Date.now();
    const recent = await rt.store.db
      .select()
      .from(outbox)
      .where(
        and(
          eq(outbox.channelId, id),
          eq(outbox.kind, "test"),
          sql`${outbox.createdAt}>${now - 60000}`,
        ),
      )
      .limit(1)
      .get();
    if (recent)
      return c.json(
        { error: { code: "RATE_LIMIT", message: "Wait one minute between tests" } },
        429,
      );
    await rt.store.db
      .insert(outbox)
      .values({
        id: crypto.randomUUID(),
        channelId: id,
        kind: "test",
        payload: JSON.stringify({ message: "Ispeachy test notification" }),
        createdAt: now,
        nextAttempt: now,
      })
      .run();
    return c.json({ ok: true }, 202);
  });
  app.get("/api/v1/deliveries", async (c) =>
    c.json({
      items: await rt.store.db
        .select({
          id: outbox.id,
          channelId: outbox.channelId,
          status: outbox.status,
          kind: outbox.kind,
          attempts: outbox.attempts,
          lastError: outbox.lastError,
          createdAt: outbox.createdAt,
        })
        .from(outbox)
        .orderBy(desc(outbox.createdAt))
        .limit(100)
        .all(),
    }),
  );
  app.get("/api/v1/pages", async (c) =>
    c.json({ items: await rt.store.db.select().from(statusPages).limit(100).all() }),
  );
  app.post("/api/v1/pages", async (c) => {
    const input = await body(c, pageInput),
      id = idempotentId(c.req.header("idempotency-key"));
    await rt.store.db
      .insert(statusPages)
      .values({ id, ...input })
      .onConflictDoNothing()
      .run();
    return c.json({ id }, 201);
  });
  app.put("/api/v1/pages/:id", async (c) => {
    const input = await body(c, pageInput);
    await rt.store.db
      .update(statusPages)
      .set(input)
      .where(eq(statusPages.id, c.req.param("id")))
      .run();
    return c.json({ ok: true });
  });
  app.post("/api/v1/pages/:id/incident", async (c) => {
    const { message } = await body(c, z.object({ message: z.string().max(2000).nullable() }));
    await rt.store.db
      .update(statusPages)
      .set({ incident: message, incidentAt: message ? Date.now() : null })
      .where(eq(statusPages.id, c.req.param("id")))
      .run();
    return c.json({ ok: true });
  });
  app.delete("/api/v1/pages/:id", async (c) => {
    await rt.store.db
      .delete(statusPages)
      .where(eq(statusPages.id, c.req.param("id")))
      .run();
    return c.json({ ok: true });
  });
  app.get("/api/v1/maintenance", async (c) =>
    c.json({
      items: await rt.store.db
        .select()
        .from(maintenance)
        .orderBy(desc(maintenance.startsAt))
        .limit(100)
        .all(),
    }),
  );
  app.post("/api/v1/maintenance", async (c) => {
    const input = await body(c, maintenanceInput),
      id = idempotentId(c.req.header("idempotency-key"));
    // The inventory limit is atomic across tabs and bounds recurring evaluation.
    await rt.store.atomic([
      sql`INSERT INTO maintenance(id,title,starts_at,ends_at,monitor_ids,recurrence,enabled)
      SELECT ${id},${input.title},${input.startsAt ?? null},${input.endsAt ?? null},
      ${JSON.stringify(input.monitorIds)},${input.recurrence ? JSON.stringify(input.recurrence) : null},${input.enabled ? 1 : 0}
      WHERE (SELECT count(*) FROM maintenance)<100 ON CONFLICT(id) DO NOTHING`,
    ]);
    const saved = await rt.store.db
      .select({ id: maintenance.id })
      .from(maintenance)
      .where(eq(maintenance.id, id))
      .get();
    return saved
      ? c.json({ id }, 201)
      : c.json(
          {
            error: {
              code: "CAPACITY",
              message: "Maintenance capacity reached (100); delete unused windows",
            },
          },
          409,
        );
  });
  app.put("/api/v1/maintenance/:id", async (c) => {
    const input = await body(c, maintenanceInput);
    const row = await rt.store.db
      .update(maintenance)
      .set({
        ...input,
        startsAt: input.startsAt ?? null,
        endsAt: input.endsAt ?? null,
        recurrence: input.recurrence ?? null,
      })
      .where(eq(maintenance.id, z.string().uuid().parse(c.req.param("id"))))
      .returning({ id: maintenance.id })
      .get();
    return row
      ? c.json(row)
      : c.json({ error: { code: "NOT_FOUND", message: "Maintenance window not found" } }, 404);
  });
  app.patch("/api/v1/maintenance/:id", async (c) => {
    const input = await body(c, maintenanceEnabledInput);
    const row = await rt.store.db
      .update(maintenance)
      .set(input)
      .where(eq(maintenance.id, z.string().uuid().parse(c.req.param("id"))))
      .returning({ id: maintenance.id })
      .get();
    return row
      ? c.json(row)
      : c.json({ error: { code: "NOT_FOUND", message: "Maintenance window not found" } }, 404);
  });
  app.delete("/api/v1/maintenance/:id", async (c) => {
    await rt.store.db
      .delete(maintenance)
      .where(eq(maintenance.id, c.req.param("id")))
      .run();
    return c.json({ ok: true });
  });
  app.get("/api/v1/settings", (c) =>
    c.json({
      capacity: rt.maxMonitors,
      nativeWorker: rt.nativeWorker,
      applicationProtocols: rt.applicationProtocols ?? ["http", "http-json"],
      rawDays: 7,
      hourlyDays: 90,
      incidentDays: 365,
      mailing: false,
      multiTenancy: false,
    }),
  );
  const publicStates = async (slug: string) => {
    const page = await rt.store.db
      .select()
      .from(statusPages)
      .where(and(eq(statusPages.slug, slug), eq(statusPages.published, true)))
      .get();
    if (!page) return null;
    const ids = [...new Set(page.monitorIds)],
      now = Date.now();
    const rows = await rt.store.db
      .select({
        id: monitors.id,
        status: monitors.status,
        paused: monitors.paused,
        lastChecked: monitors.lastChecked,
        interval: monitors.interval,
        latency: monitors.latency,
      })
      .from(monitors)
      .where(sql`${monitors.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`)
      .limit(100)
      .all();
    const maintained = await maintenanceForMany(
      rt.store,
      rows.map((m) => m.id),
      now,
    );
    const states = rows.map((m) => ({
      id: m.id,
      latency: m.latency,
      paused: m.paused,
      lastChecked: m.lastChecked,
      status: maintained.has(m.id)
        ? ("maintenance" as const)
        : m.lastChecked !== null &&
            (m.lastChecked > now || now - m.lastChecked > Math.max(180, m.interval * 2) * 1000)
          ? ("stale" as const)
          : (m.status as MonitorView["status"]),
    }));
    return { page, states, missing: ids.length - rows.length, now };
  };

  app.get("/api/public/status/:slug/badge.svg", async (c) => {
    c.header("Cache-Control", "no-store");
    const data = await publicStates(c.req.param("slug"));
    if (!data) return c.json({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
    c.header("Content-Type", "image/svg+xml; charset=utf-8");
    c.header("Cache-Control", "public, max-age=30");
    c.header("Content-Security-Policy", "default-src 'none'; sandbox");
    return c.body(statusBadge(data.page.title, badgeStatus(data.states, data.missing > 0)));
  });
  app.get("/api/public/status/:slug/metrics", async (c) => {
    c.header("Cache-Control", "no-store");
    const data = await publicStates(c.req.param("slug"));
    if (!data) return c.json({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
    c.header("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    c.header("Cache-Control", "public, max-age=30");
    c.header("Content-Security-Policy", "default-src 'none'");
    return c.body(statusMetrics(data.states, data.missing, data.now));
  });
  app.get("/api/public/status/:slug", async (c) => {
    const page = await rt.store.db
      .select()
      .from(statusPages)
      .where(and(eq(statusPages.slug, c.req.param("slug")), eq(statusPages.published, true)))
      .get();
    if (!page) return c.json({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
    const rows = await rt.store.db.select().from(monitors).limit(100).all();
    const items = await Promise.all(
      rows
        .filter((m) => page.monitorIds.includes(m.id))
        .map(async (m) => {
          const h = await publicSummary(rt.store, m.id),
            s = view(m, await maintenanceFor(rt.store, m.id, Date.now()));
          return {
            id: m.id,
            name: m.name,
            status: s.status,
            paused: m.paused,
            latency: m.latency,
            uptime: h.uptime,
            history: h.samples.slice(-90).map((s) => ({ at: s.at, status: s.s })),
          };
        }),
    );
    c.header("Cache-Control", "public, max-age=30");
    return c.json({
      title: page.title,
      description: page.description,
      incident: page.incident,
      incidentAt: page.incidentAt,
      monitors: items,
    });
  });
  app.on(["GET", "POST", "PUT", "PATCH"], "/api/push/:token", async (c) => {
    const token = c.req.param("token");
    if (token.length > 128) return c.json({ ok: false }, 404);
    const m = await rt.store.db
      .select()
      .from(monitors)
      .where(
        and(
          eq(monitors.pushHash, await sha256(token)),
          eq(monitors.type, "push"),
          eq(monitors.paused, false),
        ),
      )
      .get();
    if (!m) return c.json({ ok: false }, 404);
    if (m.lastPush && Date.now() - m.lastPush < 30000)
      return c.json({ ok: false, msg: "Rate limited" }, 429);
    const status = c.req.query("status") ?? "up";
    if (!["up", "down"].includes(status)) return c.json({ ok: false }, 400);
    const latency = c.req.query("ping") === undefined ? null : Number(c.req.query("ping"));
    if (latency !== null && (!Number.isFinite(latency) || latency < 0 || latency > 30000))
      return c.json({ ok: false }, 400);
    const message = (
      c.req.query("msg") ?? (status === "up" ? "Heartbeat received" : "Heartbeat reported down")
    ).slice(0, 250);
    await rt.store.db
      .update(monitors)
      .set({
        lastPush: Date.now(),
        pushStatus: status === "up",
        pushLatency: latency,
        pushMessage: message,
      })
      .where(eq(monitors.id, m.id))
      .run();
    return c.json({ ok: true });
  });
  app.get("/api/v1/openapi.json", (c) => {
    const schemas: Record<string, z.ZodType> = {
      "/api/v1/api-keys": apiKeyInput,
      "/api/v1/agents": agentCreateInput,
      "/api/v1/monitors/{id}/agent": agentAssignmentInput,
      "/api/v1/monitors/{id}/dependencies": monitorDependenciesInput,
      "/api/v1/monitors": monitorMutationInput,
      "/api/v1/monitors/bulk-group": bulkGroupInput,
      "/api/v1/monitors/bulk-pause": bulkPauseInput,
      "/api/v1/monitors/{id}": monitorMutationInput,
      "/api/v1/channels": channelInput,
      "/api/v1/channels/{id}": channelInput,
      "/api/v1/pages": pageInput,
      "/api/v1/pages/{id}": pageInput,
      "/api/v1/maintenance": maintenanceInput,
      "/api/v1/maintenance/{id}": maintenanceInput,
    };
    const paths: Record<string, Record<string, unknown>> = {};
    for (const route of app.routes) {
      if (!route.path.startsWith("/api/v1/") || route.method === "ALL") continue;
      const path = route.path.replace(/:([a-zA-Z]+)/g, "{$1}"),
        method = route.method.toLowerCase();
      const resource = method === "get" && readResource(path);
      const requestSchema =
        method === "patch" && path === "/api/v1/maintenance/{id}"
          ? maintenanceEnabledInput
          : schemas[path];
      const parameters = [...path.matchAll(/{([^}]+)}/g)].map((match) => ({
        name: match[1],
        in: "path",
        required: true,
        schema: { type: "string" },
      }));
      paths[path] ??= {};
      paths[path][method] = {
        operationId: method + "_" + path.replace(/[^a-z0-9]/gi, "_"),
        parameters,
        security: resource ? [{ session: [] }, { bearer: [] }] : [{ session: [] }],
        ...(resource ? { description: "API key scope: " + resource + ":read" } : {}),
        ...(["post", "put", "patch"].includes(method) && requestSchema
          ? {
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: z.toJSONSchema(requestSchema, { unrepresentable: "any" }),
                  },
                },
              },
            }
          : {}),
        responses: {
          "200": { description: "Success" },
          "201": { description: "Created" },
          ...(path.startsWith("/api/v1/monitors/{id}/test")
            ? {
                "202": {
                  description:
                    "Agent test pending; poll GET /api/v1/monitors/{id}/test/{jobId} before expiresAt",
                },
              }
            : {}),
          "400": { description: "Invalid input" },
          "401": { description: "Authentication required" },
          "403": { description: "Forbidden" },
          "404": { description: "Not found" },
          "409": { description: "Conflict" },
        },
      };
    }
    return c.json({
      openapi: "3.1.0",
      info: { title: "Ispeachy API", version: "0.1.0" },
      components: {
        securitySchemes: {
          bearer: { type: "http", scheme: "bearer" },
          session: { type: "apiKey", in: "cookie", name: "better-auth.session_token" },
        },
      },
      paths,
    });
  });
  app.notFound((c) => c.json({ error: { code: "NOT_FOUND", message: "Not found" } }, 404));
  return app;
}
