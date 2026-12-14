import { and, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { agents, agentJobs, monitors, type Store } from "@ispeachy/db";
import {
  supportsExecutorConfig,
  agentAssignmentInput,
  agentJobSchema,
  agentResultInput,
  monitorInput,
  summarizeTls,
  summarizeWebSocket,
  summarizeIcmp,
} from "@ispeachy/contracts";
import { authenticateAgent } from "./agents";
import { unseal } from "./crypto";
import { commitObservation, type Monitor } from "./index";

export function monitorExecutionGuard(
  type: string,
  agentId: string | null,
  applicationProtocols: readonly string[] = ["http", "http-json"],
) {
  if (agentId === null)
    return sql`${type !== "icmp" && (type === "push" || applicationProtocols.includes(type)) ? 1 : 0}`;
  if (!["http", "http-json", "tcp", "dns", "tls", "websocket", "icmp"].includes(type))
    return sql`0`;
  return sql`EXISTS(SELECT 1 FROM agents WHERE id=${agentId} AND revoked_at IS NULL AND credential_hash IS NOT NULL
    AND EXISTS(SELECT 1 FROM json_each(agents.capabilities) WHERE value=${type}))`;
}

export async function assignMonitorAgent(
  store: Store,
  monitorId: string,
  input: unknown,
  applicationProtocols: readonly string[] = ["http", "http-json"],
  runtime?: { key: string; nativeWorker?: boolean },
) {
  const { agentId } = agentAssignmentInput.parse(input);
  const monitor = await store.db.select().from(monitors).where(eq(monitors.id, monitorId)).get();
  if (!monitor) return "not_found";
  if (!["http", "http-json", "tcp", "dns", "tls", "websocket", "icmp"].includes(monitor.type))
    return "unsupported";
  if (
    ["dns", "websocket", "tcp"].includes(monitor.type) &&
    runtime &&
    !supportsExecutorConfig(
      monitorInput.parse(await unseal(monitor.config, runtime.key)),
      agentId,
      runtime.nativeWorker,
    )
  )
    return "unsupported";
  const validAgent = monitorExecutionGuard(monitor.type, agentId, applicationProtocols);
  const updated = await store.db
    .update(monitors)
    .set({
      agentId,
      version: sql`${monitors.version}+1`,
      lease: null,
      leaseUntil: 0,
      nextCheck: 0,
      status: "stale",
      message: agentId === null ? "Awaiting application check" : "Awaiting assigned agent",
    })
    .where(and(eq(monitors.id, monitorId), eq(monitors.version, monitor.version), validAgent))
    .returning({ id: monitors.id })
    .get();
  return updated ? "ok" : "conflict";
}

export async function expireAgentJobs(store: Store, now: number) {
  await store.atomic([
    sql`UPDATE monitors SET status='stale',message='Agent result overdue',lease=NULL,lease_until=0
      WHERE paused=0 AND EXISTS(SELECT 1 FROM agent_jobs WHERE monitor_id=monitors.id
        AND manual=0 AND lease=monitors.lease AND monitor_version=monitors.version AND completion_token IS NULL
        AND id IN (SELECT id FROM agent_jobs WHERE expires_at<=${now} LIMIT 1000))`,
    sql`DELETE FROM agent_jobs WHERE id IN (SELECT id FROM agent_jobs WHERE expires_at<=${now} LIMIT 1000)`,
  ]);
}

export async function queueAgentJob(
  store: Store,
  monitor: Monitor,
  lease: string,
  slot: number,
  now: number,
) {
  const agent = await store.db
    .select()
    .from(agents)
    .where(
      and(
        eq(agents.id, monitor.agentId!),
        isNull(agents.revokedAt),
        gt(agents.lastSeen, now - 90000),
      ),
    )
    .get();
  if (
    !agent?.credentialHash ||
    !agent.capabilities.includes(monitor.type) ||
    !["http", "http-json", "tcp", "dns", "tls", "websocket", "icmp"].includes(monitor.type)
  )
    throw new Error("Assigned agent unavailable");
  await store.atomic([
    sql`INSERT INTO agent_jobs(id,agent_id,credential_hash,monitor_id,monitor_version,slot,lease,expires_at)
      SELECT ${crypto.randomUUID()},${agent.id},${agent.credentialHash},${monitor.id},${monitor.version},${slot},${lease},${now + 45000}
      WHERE EXISTS(SELECT 1 FROM monitors WHERE id=${monitor.id} AND lease=${lease}
        AND version=${monitor.version} AND agent_id=${agent.id} AND paused=0)
      AND EXISTS(SELECT 1 FROM agents WHERE id=${agent.id} AND credential_hash=${agent.credentialHash} AND revoked_at IS NULL
        AND EXISTS(SELECT 1 FROM json_each(agents.capabilities) WHERE value=${monitor.type}))`,
  ]);
}

// Manual checks own their job lease, never the monitor's scheduled lease.
const currentManualJob = sql`agent_jobs.manual=1 AND EXISTS(
  SELECT 1 FROM monitors m JOIN agents a ON a.id=m.agent_id
  WHERE m.id=agent_jobs.monitor_id AND m.version=agent_jobs.monitor_version AND m.paused=0
    AND a.id=agent_jobs.agent_id AND a.credential_hash=agent_jobs.credential_hash AND a.revoked_at IS NULL
    AND EXISTS(SELECT 1 FROM json_each(a.capabilities) WHERE value=m.type))`;

export async function manualAgentCheck(
  store: Store,
  monitorId: string,
  jobId: string,
  now = Date.now(),
) {
  const job = await store.db
    .select({
      result: agentJobs.manualResult,
      completion: agentJobs.completionToken,
      expiresAt: agentJobs.expiresAt,
    })
    .from(agentJobs)
    .where(
      and(
        eq(agentJobs.id, jobId),
        eq(agentJobs.monitorId, monitorId),
        gt(agentJobs.expiresAt, now),
        currentManualJob,
      ),
    )
    .get();
  if (!job || (job.completion && !job.result)) return null;
  return job.result ?? { jobId, expiresAt: job.expiresAt };
}

export async function queueManualAgentCheck(store: Store, monitor: Monitor, now = Date.now()) {
  const id = crypto.randomUUID();
  await store.atomic([
    sql`INSERT INTO agent_jobs(id,agent_id,credential_hash,monitor_id,monitor_version,slot,lease,expires_at,manual)
      SELECT ${id},a.id,a.credential_hash,m.id,m.version,${now},${crypto.randomUUID()},${now + 45000},1
      FROM monitors m JOIN agents a ON a.id=m.agent_id
      WHERE m.id=${monitor.id} AND m.version=${monitor.version} AND m.paused=0
        AND a.id=${monitor.agentId} AND a.last_seen>${now - 90000}
        AND ${monitorExecutionGuard(monitor.type, monitor.agentId)}`,
  ]);
  return manualAgentCheck(store, monitor.id, id, now);
}

export async function pollAgentJobs(
  store: Store,
  key: string,
  credential: string,
  now = Date.now(),
) {
  const agent = await authenticateAgent(store, credential);
  if (!agent?.credentialHash) return { status: "unauthorized" as const };
  // Atomic poll-frequency claim serializes polls for this agent across isolates.
  const permit = await store.db
    .update(agents)
    .set({ lastPoll: now })
    .where(
      and(
        eq(agents.id, agent.id),
        eq(agents.credentialHash, agent.credentialHash),
        isNull(agents.revokedAt),
        or(isNull(agents.lastPoll), lte(agents.lastPoll, now - 5000)),
      ),
    )
    .returning({ id: agents.id })
    .get();
  if (!permit) return { status: "rate_limited" as const };
  const active = await store.db
    .select({ count: sql<number>`count(*)` })
    .from(agentJobs)
    .where(
      and(
        eq(agentJobs.agentId, agent.id),
        gt(agentJobs.expiresAt, now),
        isNull(agentJobs.completionToken),
        sql`${agentJobs.deliveredAt} IS NOT NULL`,
      ),
    )
    .get();
  const available = Math.max(0, 5 - (active?.count ?? 0));
  const items = [];
  if (
    available &&
    agent.capabilities.some((c) =>
      ["http", "http-json", "tcp", "dns", "tls", "websocket", "icmp"].includes(c),
    )
  ) {
    const candidates = await store.db
      .select()
      .from(agentJobs)
      .where(
        and(
          eq(agentJobs.agentId, agent.id),
          eq(agentJobs.credentialHash, agent.credentialHash),
          gt(agentJobs.expiresAt, now),
          isNull(agentJobs.deliveredAt),
          isNull(agentJobs.completionToken),
          sql`EXISTS(SELECT 1 FROM monitors WHERE id=agent_jobs.monitor_id AND type IN ('http','http-json','tcp','dns','tls','websocket','icmp')
            AND agent_id=agent_jobs.agent_id AND version=agent_jobs.monitor_version AND paused=0
            AND (agent_jobs.manual=1 OR lease=agent_jobs.lease)
            AND EXISTS(SELECT 1 FROM json_each(${JSON.stringify(agent.capabilities)}) WHERE value=monitors.type))`,
        ),
      )
      .orderBy(agentJobs.slot)
      .limit(available)
      .all();
    for (const candidate of candidates) {
      const freshMonitor = candidate.manual
        ? currentManualJob
        : sql`EXISTS(SELECT 1 FROM monitors WHERE id=${candidate.monitorId}
        AND agent_id=${agent.id} AND version=${candidate.monitorVersion} AND lease=${candidate.lease} AND paused=0
        AND (last_checked IS NULL OR last_checked<${candidate.slot}))`;
      const claimed = await store.db
        .update(agentJobs)
        .set({ deliveredAt: now })
        .where(
          and(
            eq(agentJobs.id, candidate.id),
            isNull(agentJobs.deliveredAt),
            isNull(agentJobs.completionToken),
            gt(agentJobs.expiresAt, now),
            freshMonitor,
            sql`EXISTS(SELECT 1 FROM agents WHERE id=${agent.id} AND credential_hash=${agent.credentialHash} AND revoked_at IS NULL
              AND EXISTS(SELECT 1 FROM json_each(agents.capabilities) WHERE value=(SELECT type FROM monitors WHERE id=${candidate.monitorId})))`,
          ),
        )
        .returning()
        .get();
      if (!claimed) continue;
      const monitor = await store.db
        .select()
        .from(monitors)
        .where(
          and(
            eq(monitors.id, claimed.monitorId),
            eq(monitors.version, claimed.monitorVersion),
            claimed.manual ? undefined : eq(monitors.lease, claimed.lease),
            eq(monitors.agentId, agent.id),
            eq(monitors.paused, false),
            sql`EXISTS(SELECT 1 FROM agents WHERE id=${agent.id} AND credential_hash=${agent.credentialHash} AND revoked_at IS NULL
              AND EXISTS(SELECT 1 FROM json_each(agents.capabilities) WHERE value=(SELECT type FROM monitors WHERE id=${claimed.monitorId})))`,
          ),
        )
        .get();
      if (!monitor) continue;
      const config = monitorInput.parse(await unseal(monitor.config, key));
      // Provider routing and UI tags are not required by an executor.
      items.push(
        agentJobSchema.parse({
          protocolVersion: 1,
          jobId: claimed.id,
          agentId: agent.id,
          lease: claimed.lease,
          monitorVersion: claimed.monitorVersion,
          job: {
            id: monitor.id,
            slot: claimed.slot,
            expiresAt: claimed.expiresAt,
            config: { ...config, channelIds: [], tags: [] },
          },
        }),
      );
    }
  }
  return { status: "ok" as const, items, pollIntervalSeconds: 5, serverTime: now };
}

export async function submitAgentResult(
  store: Store,
  key: string,
  credential: string,
  input: unknown,
  at?: number,
) {
  const clock = () => at ?? Date.now();
  const now = clock();
  const agent = await authenticateAgent(store, credential);
  if (!agent?.credentialHash) return "unauthorized";
  const inputResult = agentResultInput.parse(input);
  const job = await store.db
    .select()
    .from(agentJobs)
    .where(
      and(
        eq(agentJobs.id, inputResult.jobId),
        eq(agentJobs.agentId, agent.id),
        eq(agentJobs.credentialHash, agent.credentialHash),
        eq(agentJobs.lease, inputResult.lease),
        gt(agentJobs.expiresAt, now),
        isNull(agentJobs.completionToken),
        sql`${agentJobs.deliveredAt} IS NOT NULL`,
      ),
    )
    .get();
  if (!job) return "conflict";
  const monitor = await store.db
    .select()
    .from(monitors)
    .where(
      and(
        eq(monitors.id, job.monitorId),
        eq(monitors.agentId, agent.id),
        eq(monitors.version, job.monitorVersion),
        job.manual ? undefined : eq(monitors.lease, job.lease),
        eq(monitors.paused, false),
      ),
    )
    .get();
  if (!monitor) return "conflict";
  async function finishManual(result: typeof agentJobs.$inferSelect.manualResult) {
    const updated = await store.db
      .update(agentJobs)
      .set({ completionToken: crypto.randomUUID(), manualResult: result })
      .where(
        and(
          eq(agentJobs.id, inputResult.jobId),
          eq(agentJobs.lease, inputResult.lease),
          gt(agentJobs.expiresAt, clock()),
          isNull(agentJobs.completionToken),
          currentManualJob,
        ),
      )
      .returning({ id: agentJobs.id })
      .get();
    return updated ? ("accepted" as const) : ("conflict" as const);
  }
  if (inputResult.result.success) {
    const obs = inputResult.result.observation;
    // Accept neither results predating delivery nor future/stale agent timestamps.
    if (obs.observedAt < job.deliveredAt! || obs.observedAt > now || now - obs.observedAt > 60000)
      return "conflict";
    // Never persist arbitrary agent-supplied text: it could contain target credentials/body data.
    const safeObservation = { ...obs, message: obs.ok ? "OK" : "Agent check failed" };
    if (monitor.type === "icmp") {
      if (!obs.icmp) return "conflict";
      const config = monitorInput.parse(await unseal(monitor.config, key));
      if (obs.icmp.roundTripMs !== null && obs.icmp.roundTripMs > config.timeout * 1000)
        return "conflict";
      Object.assign(safeObservation, summarizeIcmp(obs.icmp));
    }
    if (monitor.type === "tls") {
      if (!obs.tls) return "conflict";
      const config = monitorInput.parse(await unseal(monitor.config, key));
      Object.assign(safeObservation, summarizeTls(obs.tls, config, obs.observedAt));
    }
    if (monitor.type === "websocket") {
      if (!obs.websocket) return "conflict";
      const config = monitorInput.parse(await unseal(monitor.config, key));
      const summary = summarizeWebSocket(obs.websocket, config);
      if (!summary) return "conflict";
      Object.assign(safeObservation, summary);
    }
    if (job.manual) {
      const { ok, message, latency, observedAt } = safeObservation;
      return finishManual({ ok, message, latency, observedAt });
    }
    return (await commitObservation(store, monitor, job.lease, job.slot, safeObservation, key, {
      jobId: job.id,
      agentId: agent.id,
      credentialHash: agent.credentialHash,
      now: clock,
    }))
      ? "accepted"
      : "conflict";
  }
  if (job.manual) return finishManual(null);
  // Infrastructure errors consume the job without creating a target DOWN observation/incident.
  const receipt = crypto.randomUUID();
  const guard = sql`EXISTS(SELECT 1 FROM monitors WHERE id=${monitor.id} AND lease=${job.lease}
    AND version=${job.monitorVersion} AND agent_id=${agent.id} AND paused=0
    AND (last_checked IS NULL OR last_checked<${job.slot}))
    AND EXISTS(SELECT 1 FROM agents WHERE id=${agent.id} AND credential_hash=${agent.credentialHash} AND revoked_at IS NULL
      AND EXISTS(SELECT 1 FROM json_each(agents.capabilities) WHERE value=${monitor.type}))`;
  await store.atomic([
    sql`UPDATE agent_jobs SET completion_token=${receipt} WHERE id=${job.id} AND completion_token IS NULL
      AND expires_at>${clock()} AND ${guard}`,
    sql`UPDATE monitors SET status='stale',message='Agent execution unavailable',lease=NULL,lease_until=0
      WHERE id=${monitor.id} AND ${guard}
      AND EXISTS(SELECT 1 FROM agent_jobs WHERE id=${job.id} AND completion_token=${receipt})`,
  ]);
  return (await store.db
    .select({ id: agentJobs.id })
    .from(agentJobs)
    .where(and(eq(agentJobs.id, job.id), eq(agentJobs.completionToken, receipt)))
    .get())
    ? "accepted"
    : "conflict";
}
