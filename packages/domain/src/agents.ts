import { and, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { agents, type Store } from "@ispeachy/db";
import {
  agentCreateInput,
  agentEnrollmentInput,
  agentHeartbeatInput,
  agentCredential,
  type AgentView,
} from "@ispeachy/contracts";
import { sha256 } from "./crypto";

const enrollmentLifetime = 10 * 60000;
function token(prefix: string) {
  return (
    prefix +
    Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("")
  );
}

export async function createAgent(store: Store, input: unknown, now = Date.now()) {
  const { name } = agentCreateInput.parse(input);
  const id = crypto.randomUUID(),
    enrollmentToken = token("ae1_");
  const hash = await sha256(enrollmentToken),
    expiresAt = now + enrollmentLifetime;
  // Bound inventory and make the capacity check atomic across administrators' tabs.
  await store.atomic([
    sql`INSERT INTO agents(id,name,enrollment_hash,enrollment_expires_at,capabilities,created_at)
      SELECT ${id},${name},${hash},${expiresAt},'[]',${now}
      WHERE (SELECT count(*) FROM agents)<20`,
  ]);
  const row = await store.db.select({ id: agents.id }).from(agents).where(eq(agents.id, id)).get();
  return row ? { id, enrollmentToken, expiresAt } : null;
}

export async function listAgents(store: Store, now = Date.now()): Promise<AgentView[]> {
  const rows = await store.db
    .select({
      id: agents.id,
      name: agents.name,
      capabilities: agents.capabilities,
      version: agents.version,
      createdAt: agents.createdAt,
      enrolledAt: agents.enrolledAt,
      lastSeen: agents.lastSeen,
      revokedAt: agents.revokedAt,
      enrollmentExpiresAt: agents.enrollmentExpiresAt,
    })
    .from(agents)
    .orderBy(agents.createdAt)
    .limit(20)
    .all();
  return rows.map<AgentView>((row) => ({
    ...row,
    status:
      row.revokedAt !== null
        ? "revoked"
        : row.enrolledAt === null
          ? row.enrollmentExpiresAt !== null && row.enrollmentExpiresAt > now
            ? "pending"
            : "expired"
          : row.lastSeen !== null && now - row.lastSeen < 90000
            ? "online"
            : "offline",
  }));
}

export async function renewAgentEnrollment(store: Store, id: string, now = Date.now()) {
  const enrollmentToken = token("ae1_"),
    expiresAt = now + enrollmentLifetime;
  const row = await store.db
    .update(agents)
    .set({
      enrollmentHash: await sha256(enrollmentToken),
      enrollmentExpiresAt: expiresAt,
      credentialHash: null,
      enrolledAt: null,
      lastSeen: null,
      lastPoll: null,
      revokedAt: null,
      capabilities: [],
      version: null,
    })
    .where(eq(agents.id, id))
    .returning({ id: agents.id })
    .get();
  return row ? { id: row.id, enrollmentToken, expiresAt } : null;
}

export async function revokeAgent(store: Store, id: string, now = Date.now()) {
  return store.db
    .update(agents)
    .set({
      credentialHash: null,
      enrollmentHash: null,
      enrollmentExpiresAt: null,
      revokedAt: now,
    })
    .where(eq(agents.id, id))
    .returning({ id: agents.id })
    .get();
}

export async function enrollAgent(store: Store, input: unknown, now = Date.now()) {
  const enrollment = agentEnrollmentInput.parse(input),
    credential = token("ac1_");
  // A single conditional UPDATE consumes the token exactly once, including on D1.
  const row = await store.db
    .update(agents)
    .set({
      enrollmentHash: null,
      enrollmentExpiresAt: null,
      credentialHash: await sha256(credential),
      capabilities: enrollment.capabilities,
      version: enrollment.version,
      enrolledAt: now,
      lastSeen: now,
    })
    .where(
      and(
        eq(agents.enrollmentHash, await sha256(enrollment.token)),
        gt(agents.enrollmentExpiresAt, now),
        isNull(agents.revokedAt),
      ),
    )
    .returning({ id: agents.id })
    .get();
  return row ? { id: row.id, credential, protocolVersion: 1, heartbeatIntervalSeconds: 30 } : null;
}

export async function authenticateAgent(store: Store, credential: string) {
  if (!agentCredential.safeParse(credential).success) return undefined;
  return store.db
    .select()
    .from(agents)
    .where(and(eq(agents.credentialHash, await sha256(credential)), isNull(agents.revokedAt)))
    .get();
}

export async function heartbeatAgent(
  store: Store,
  credential: string,
  input: unknown,
  now = Date.now(),
) {
  if (!agentCredential.safeParse(credential).success) return "unauthorized";
  const heartbeat = agentHeartbeatInput.parse(input),
    hash = await sha256(credential);
  const row = await store.db
    .update(agents)
    .set({
      lastSeen: now,
      capabilities: heartbeat.capabilities,
      version: heartbeat.version,
    })
    .where(
      and(
        eq(agents.credentialHash, hash),
        isNull(agents.revokedAt),
        or(isNull(agents.lastSeen), lte(agents.lastSeen, now - 30000)),
      ),
    )
    .returning({ id: agents.id })
    .get();
  if (row) return "ok";
  const active = await store.db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.credentialHash, hash), isNull(agents.revokedAt)))
    .get();
  return active ? "rate_limited" : "unauthorized";
}
