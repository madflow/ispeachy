import { and, eq, lte, sql, desc, isNull, or, gte, type SQL } from "drizzle-orm";
import {
  monitors,
  agentJobs,
  checkBuckets,
  incidents,
  maintenance,
  hourly,
  daily,
  type Store,
} from "@ispeachy/db";
import {
  observationSchema,
  type MonitorInput,
  type Observation,
  type ProbeJob,
  type Status,
} from "@ispeachy/contracts";
import { unseal } from "./crypto";
import { queueAgentJob, expireAgentJobs } from "./agent-dispatch";
import { recurringMaintenanceActive } from "./maintenance";
export { dependenciesFor, replaceDependencies } from "./dependencies";
export { bulkGroupMonitors, bulkPauseMonitors } from "./bulk";
export {
  assignMonitorAgent,
  monitorExecutionGuard,
  pollAgentJobs,
  manualAgentCheck,
  queueManualAgentCheck,
  submitAgentResult,
} from "./agent-dispatch";
export { seal, unseal, sha256 } from "./crypto";
export {
  createAgent,
  listAgents,
  renewAgentEnrollment,
  revokeAgent,
  enrollAgent,
  heartbeatAgent,
} from "./agents";
export type Monitor = typeof monitors.$inferSelect;
export type Executor = (job: ProbeJob) => Promise<Observation>;
export function transition(
  status: string,
  failures: number,
  ok: boolean,
  recoverySuccesses = 0,
  {
    failureThreshold = 2,
    recoveryThreshold = 1,
  }: Partial<Pick<MonitorInput, "failureThreshold" | "recoveryThreshold">> = {},
) {
  if (ok) {
    const recovering = status === "down" && recoverySuccesses + 1 < recoveryThreshold;
    return {
      status: recovering ? "down" : "up",
      failures: 0,
      recoverySuccesses: recovering ? recoverySuccesses + 1 : 0,
    };
  }
  return {
    failures: failures + 1,
    recoverySuccesses: 0,
    status: (status === "down" || failures + 1 >= failureThreshold
      ? "down"
      : status === "up"
        ? "up"
        : "pending") as Status,
  };
}
export async function maintenanceFor(store: Store, id: string, now: number) {
  return (await maintenanceForMany(store, [id], now)).has(id);
}
export async function maintenanceForMany(store: Store, ids: string[], now: number) {
  const covered = new Set<string>(),
    requested = new Set(ids);
  if (!ids.length) return covered;
  const rows = await store.db
    .select()
    .from(maintenance)
    .where(
      and(
        eq(maintenance.enabled, true),
        or(
          sql`${maintenance.recurrence} IS NOT NULL`,
          and(lte(maintenance.startsAt, now), sql`${maintenance.endsAt} > ${now}`),
        ),
      ),
    )
    .all();
  // Filter monitor membership in memory: json_each in SQL would add virtual-table
  // scans to every check. Inventory is bounded at creation; no occurrence writes.
  for (const window of rows) {
    const selected = window.monitorIds.filter((id) => requested.has(id));
    if (
      selected.length &&
      (window.recurrence === null || recurringMaintenanceActive(window.recurrence, now))
    )
      for (const id of selected) covered.add(id);
  }
  return covered;
}
export async function commitObservation(
  store: Store,
  monitor: Monitor,
  lease: string,
  slot: number,
  obs: Observation,
  key: string,
  agent?: { jobId: string; agentId: string; credentialHash: string; now: () => number },
) {
  const current = await store.db
    .select()
    .from(monitors)
    .where(
      and(
        eq(monitors.id, monitor.id),
        eq(monitors.lease, lease),
        eq(monitors.version, monitor.version),
      ),
    )
    .get();
  if (!current || (current.lastChecked !== null && current.lastChecked >= slot)) return false;
  const maintenanceActive = await maintenanceFor(store, monitor.id, slot);
  const open = await store.db
    .select()
    .from(incidents)
    .where(and(eq(incidents.monitorId, monitor.id), isNull(incidents.resolvedAt)))
    .limit(1)
    .get();
  const config = await unseal<MonitorInput>(monitor.config, key);
  // Missing coverage can mark an open incident stale, but cannot resolve it.
  const next = maintenanceActive
    ? current
    : transition(
        open ? "down" : current.status,
        current.failures,
        obs.ok,
        current.recoverySuccesses,
        config,
      );
  const delay =
    !maintenanceActive && !obs.ok && next.status !== "down"
      ? (config.retryInterval ?? current.interval)
      : current.interval;
  const event =
    !maintenanceActive &&
    (next.status === "down" && !open ? "down" : next.status === "up" && open ? "recovery" : null);
  const hour = Math.floor(slot / 3600000) * 3600000;
  const sample = JSON.stringify({
    s: maintenanceActive ? "maintenance" : obs.ok ? "up" : "down",
    ms: obs.latency,
    d: Math.min(delay, 3600 - (slot - hour) / 1000),
  });
  // Keep the lease guard valid until the final statement, so all side effects share the same guard.
  const monitorGuard = sql`EXISTS(SELECT 1 FROM monitors WHERE id=${monitor.id} AND lease=${lease} AND version=${monitor.version} AND paused=0 AND (last_checked IS NULL OR last_checked<${slot}))`;
  const receipt = crypto.randomUUID();
  const guard = agent
    ? sql`${monitorGuard} AND EXISTS(SELECT 1 FROM agent_jobs WHERE id=${agent.jobId} AND completion_token=${receipt})`
    : monitorGuard;
  const queries: SQL[] = [];
  if (agent)
    queries.push(sql`UPDATE agent_jobs SET completion_token=${receipt}
    WHERE id=${agent.jobId} AND agent_id=${agent.agentId} AND credential_hash=${agent.credentialHash}
    AND monitor_id=${monitor.id} AND monitor_version=${monitor.version} AND lease=${lease}
    AND slot=${slot} AND delivered_at IS NOT NULL AND completion_token IS NULL AND expires_at>${agent.now()}
    AND ${monitorGuard} AND EXISTS(SELECT 1 FROM agents WHERE id=${agent.agentId}
      AND credential_hash=${agent.credentialHash} AND revoked_at IS NULL
      AND EXISTS(SELECT 1 FROM json_each(agents.capabilities) WHERE value=${monitor.type}))
    AND EXISTS(SELECT 1 FROM monitors WHERE id=${monitor.id} AND agent_id=${agent.agentId})`);
  queries.push(
    sql`INSERT INTO check_buckets(monitor_id,hour,samples) SELECT ${monitor.id},${hour},json_object(${String(slot)},json(${sample})) WHERE ${guard}
  ON CONFLICT(monitor_id,hour) DO UPDATE SET samples=json_set(samples,${'$."' + slot + '"'},json(${sample}))`,
  );
  if (event === "down")
    queries.push(
      sql`INSERT INTO incidents(id,monitor_id,started_at,message) SELECT ${crypto.randomUUID()},${monitor.id},${slot},${obs.message} WHERE ${guard}`,
    );
  if (event === "recovery")
    queries.push(
      sql`UPDATE incidents SET resolved_at=${slot} WHERE monitor_id=${monitor.id} AND resolved_at IS NULL AND ${guard}`,
    );
  if (event)
    for (const channelId of config.channelIds) {
      queries.push(sql`INSERT OR IGNORE INTO outbox(id,monitor_id,channel_id,kind,payload,next_attempt,created_at)
   SELECT ${monitor.id + ":" + slot + ":" + channelId + ":" + event},${monitor.id},${channelId},${event},
   ${JSON.stringify({ monitor: monitor.name, status: event, at: slot })},${Date.now()},${Date.now()}
   WHERE ${guard} AND EXISTS(SELECT 1 FROM channels WHERE id=${channelId})`);
    }
  if (event === "recovery")
    queries.push(
      sql`UPDATE outbox SET status='cancelled' WHERE monitor_id=${monitor.id} AND kind='down' AND status='pending' AND ${guard}`,
    );
  queries.push(
    sql`UPDATE monitors SET status=${next.status},failures=${next.failures},recovery_successes=${next.recoverySuccesses},next_check=${slot + delay * 1000},latency=${obs.latency},message=${obs.message},last_checked=${slot},lease=NULL,lease_until=0 WHERE id=${monitor.id} AND ${guard}`,
  );
  await store.atomic(queries);
  if (agent)
    return Boolean(
      await store.db
        .select({ id: agentJobs.id })
        .from(agentJobs)
        .where(and(eq(agentJobs.id, agent.jobId), eq(agentJobs.completionToken, receipt)))
        .get(),
    );
  return true;
}
export async function schedule(
  store: Store,
  key: string,
  executor: Executor,
  now = Date.now(),
  capacity = 20,
) {
  await expireAgentJobs(store, now);
  const due = await store.db
    .select()
    .from(monitors)
    .where(
      and(eq(monitors.paused, false), lte(monitors.nextCheck, now), lte(monitors.leaseUntil, now)),
    )
    .orderBy(monitors.nextCheck)
    .limit(Math.min(1000, capacity))
    .all();
  const run = async (m: Monitor) => {
    const lease = crypto.randomUUID(),
      slot = Math.floor(now / 60000) * 60000;
    const claimed = await store.db
      .update(monitors)
      .set({ lease, leaseUntil: now + 55000, nextCheck: slot + m.interval * 1000 })
      .where(
        and(
          eq(monitors.id, m.id),
          eq(monitors.version, m.version),
          lte(monitors.leaseUntil, now),
          lte(monitors.nextCheck, now),
        ),
      )
      .returning()
      .get();
    if (!claimed) return;
    try {
      if (claimed.agentId !== null) {
        await queueAgentJob(store, claimed, lease, slot, now);
        return;
      }
      const config = await unseal<MonitorInput>(m.config, key);
      const obs =
        m.type === "push"
          ? {
              ok:
                claimed.pushStatus &&
                claimed.lastPush !== null &&
                now - claimed.lastPush <= (config.interval + config.grace) * 1000,
              latency: claimed.pushLatency,
              message:
                claimed.lastPush !== null &&
                now - claimed.lastPush <= (config.interval + config.grace) * 1000
                  ? claimed.pushMessage
                  : "Heartbeat overdue",
              observedAt: now,
            }
          : observationSchema.parse(
              await executor({ id: m.id, slot, expiresAt: now + 45000, config }),
            );
      if (Math.abs(obs.observedAt - Date.now()) > 60000) throw new Error("Stale observation");
      await commitObservation(store, m, lease, slot, obs, key);
    } catch {
      await store.db
        .update(monitors)
        .set({
          status: "stale",
          message: "Probe execution unavailable",
          lease: null,
          leaseUntil: 0,
        })
        .where(
          and(eq(monitors.id, m.id), eq(monitors.lease, lease), eq(monitors.version, m.version)),
        )
        .run();
    }
  };
  // Bound dispatch concurrency and total work. One failed job never aborts other monitors.
  for (let i = 0; i < due.length; i += 5) await Promise.allSettled(due.slice(i, i + 5).map(run));
}
export async function retain(store: Store, now = Date.now()) {
  const currentHour = Math.floor(now / 3600000) * 3600000;
  // Refresh recent hours and drain missing rollups after an interrupted scheduler.
  const buckets = await store.db
    .select({
      monitorId: checkBuckets.monitorId,
      hour: checkBuckets.hour,
      samples: checkBuckets.samples,
    })
    .from(checkBuckets)
    .leftJoin(
      hourly,
      and(eq(hourly.monitorId, checkBuckets.monitorId), eq(hourly.hour, checkBuckets.hour)),
    )
    .where(
      and(
        sql`${checkBuckets.hour}<${currentHour}`,
        or(isNull(hourly.hour), gte(checkBuckets.hour, currentHour - 2 * 3600000)),
      ),
    )
    .orderBy(desc(checkBuckets.hour))
    .limit(100)
    .all();
  for (const bucket of buckets) {
    const samples = Object.values(bucket.samples) as { s: string; d: number; ms: number | null }[];
    let up = 0,
      down = 0,
      excluded = 0,
      totalLatency = 0,
      count = 0;
    for (const s of samples) {
      if (s.s === "up") up += s.d;
      else if (s.s === "down") down += s.d;
      else excluded += s.d;
      if (s.ms !== null) {
        totalLatency += s.ms;
        count++;
      }
    }
    await store.db
      .insert(hourly)
      .values({
        monitorId: bucket.monitorId,
        hour: bucket.hour,
        up,
        down,
        unknown: Math.max(0, 3600 - up - down - excluded),
        latency: count ? totalLatency / count : null,
      })
      .onConflictDoUpdate({
        target: [hourly.monitorId, hourly.hour],
        set: {
          up,
          down,
          unknown: Math.max(0, 3600 - up - down - excluded),
          latency: count ? totalLatency / count : null,
        },
      })
      .run();
  }
  const days = new Map<string, { id: string; day: number }>();
  for (const b of buckets) {
    const day = Math.floor(b.hour / 86400000) * 86400000;
    days.set(b.monitorId + day, { id: b.monitorId, day });
  }
  for (const { id, day } of days.values()) {
    const totals = await store.db
      .select({
        up: sql<number>`coalesce(sum(${hourly.up}),0)`,
        down: sql<number>`coalesce(sum(${hourly.down}),0)`,
      })
      .from(hourly)
      .where(
        and(eq(hourly.monitorId, id), gte(hourly.hour, day), sql`${hourly.hour}<${day + 86400000}`),
      )
      .get();
    await store.db
      .insert(daily)
      .values({ monitorId: id, day, up: totals!.up, down: totals!.down })
      .onConflictDoUpdate({
        target: [daily.monitorId, daily.day],
        set: { up: totals!.up, down: totals!.down },
      })
      .run();
  }
  await store.atomic([
    sql`DELETE FROM daily WHERE rowid IN (SELECT rowid FROM daily WHERE day<${now - 90 * 86400000} LIMIT 100)`,
    sql`DELETE FROM check_buckets WHERE rowid IN (SELECT rowid FROM check_buckets WHERE hour<${now - 7 * 86400000} AND EXISTS(SELECT 1 FROM hourly WHERE hourly.monitor_id=check_buckets.monitor_id AND hourly.hour=check_buckets.hour) LIMIT 100)`,
    sql`DELETE FROM hourly WHERE rowid IN (SELECT rowid FROM hourly WHERE hour<${now - 90 * 86400000} LIMIT 100)`,
    sql`DELETE FROM incidents WHERE id IN (SELECT id FROM incidents WHERE resolved_at<${now - 365 * 86400000} LIMIT 100)`,
    sql`DELETE FROM outbox WHERE id IN (SELECT id FROM outbox WHERE status IN ('sent','cancelled','dead') AND created_at<${now - 7 * 86400000} LIMIT 100)`,
    sql`DELETE FROM session WHERE id IN (SELECT id FROM session WHERE expires_at<${now} LIMIT 100)`,
    sql`DELETE FROM verification WHERE id IN (SELECT id FROM verification WHERE expires_at<${now} LIMIT 100)`,
    sql`DELETE FROM rate_limit WHERE id IN (SELECT id FROM rate_limit WHERE last_request<${now - 86400000} LIMIT 100)`,
  ]);
}
export async function history(
  store: Store,
  id: string,
  options: { hours?: number; aggregates?: boolean } = {},
) {
  const buckets = await store.db
    .select()
    .from(checkBuckets)
    .where(eq(checkBuckets.monitorId, id))
    .orderBy(desc(checkBuckets.hour))
    .limit(options.hours ?? 168)
    .all();
  const samples = buckets
    .flatMap((b) =>
      Object.entries(b.samples).map(([at, v]) => ({
        at: Number(at),
        ...(v as { s: string; ms: number | null; d: number }),
      })),
    )
    .sort((a, b) => a.at - b.at);
  const aggregates = options.aggregates
    ? await store.db
        .select()
        .from(hourly)
        .where(eq(hourly.monitorId, id))
        .orderBy(desc(hourly.hour))
        .limit(2160)
        .all()
    : [];
  const up = samples.filter((s) => s.s === "up").reduce((n, s) => n + s.d, 0),
    down = samples.filter((s) => s.s === "down").reduce((n, s) => n + s.d, 0);
  return { samples, aggregates, uptime: up + down ? (100 * up) / (up + down) : null };
}
export async function publicSummary(store: Store, id: string, now = Date.now()) {
  const day = Math.floor(now / 86400000) * 86400000,
    hour = Math.floor(now / 3600000) * 3600000;
  const days = await store.db
    .select()
    .from(daily)
    .where(and(eq(daily.monitorId, id), gte(daily.day, day - 6 * 86400000)))
    .limit(7)
    .all();
  const buckets = await store.db
    .select()
    .from(checkBuckets)
    .where(eq(checkBuckets.monitorId, id))
    .orderBy(desc(checkBuckets.hour))
    .limit(2)
    .all();
  const samples = buckets
    .flatMap((b) =>
      Object.entries(b.samples).map(([at, value]) => ({
        at: Number(at),
        ...(value as { s: string; d: number; ms: number | null }),
      })),
    )
    .sort((a, b) => a.at - b.at);
  const recent = samples.filter((s) => s.at >= hour);
  const up =
    days.reduce((n, d) => n + d.up, 0) +
    recent.filter((s) => s.s === "up").reduce((n, s) => n + s.d, 0);
  const down =
    days.reduce((n, d) => n + d.down, 0) +
    recent.filter((s) => s.s === "down").reduce((n, s) => n + s.d, 0);
  return { samples, uptime: up + down ? (100 * up) / (up + down) : null };
}
