import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fixture } from "../support/database";
import { authenticated } from "../support/auth";
import { key, origin } from "../support/constants";
import { agents } from "../../packages/db/src/index";
import {
  createAgent,
  listAgents,
  enrollAgent,
  heartbeatAgent,
  revokeAgent,
  renewAgentEnrollment,
  assignMonitorAgent,
} from "../../packages/domain/src/index";
import { createApi } from "../../apps/web/src/backend/api";
import { addMonitor } from "../support/monitors";

const metadata = { protocolVersion: 1, version: "0.1.0", capabilities: ["http"] };
let store: ReturnType<typeof fixture>;
beforeEach(() => {
  store = fixture();
});
afterEach(() => store.sqlite.close());

describe("agent credentials", () => {
  it("stores hashes only, consumes enrollment once and bounds heartbeat writes", async () => {
    const created = (await createAgent(store, { name: "Home" }, 1000))!;
    const results = await Promise.all([
      enrollAgent(store, { ...metadata, token: created.enrollmentToken }, 2000),
      enrollAgent(store, { ...metadata, token: created.enrollmentToken }, 2000),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const enrolled = results.find(Boolean)!;
    const row = (await store.db.select().from(agents).get())!;
    expect(row.enrollmentHash).toBeNull();
    expect(row.enrollmentExpiresAt).toBeNull();
    expect(row.credentialHash).toHaveLength(64);
    expect(JSON.stringify(row)).not.toContain(enrolled.credential);
    expect(JSON.stringify(row)).not.toContain(created.enrollmentToken);
    expect(await heartbeatAgent(store, enrolled.credential, metadata, 2001)).toBe("rate_limited");
    expect(await heartbeatAgent(store, enrolled.credential, metadata, 32000)).toBe("ok");
    expect((await listAgents(store, 121999))[0].status).toBe("online");
    expect((await listAgents(store, 122000))[0].status).toBe("offline");
    expect(JSON.stringify(await listAgents(store))).not.toMatch(/credentialHash|enrollmentHash/);
    expect(await store.db.query.monitors.findFirst()).toBeUndefined();
  });

  it("expires enrollment at the exact deadline", async () => {
    const created = (await createAgent(store, { name: "Expired" }, 1000))!;
    expect(
      await enrollAgent(store, { ...metadata, token: created.enrollmentToken }, created.expiresAt),
    ).toBeNull();
    expect((await listAgents(store, created.expiresAt))[0].status).toBe("expired");
  });

  it("revokes and renews without accepting an old credential or enrollment", async () => {
    const created = (await createAgent(store, { name: "Home" }, 1000))!;
    const first = (await enrollAgent(
      store,
      { ...metadata, token: created.enrollmentToken },
      2000,
    ))!;
    const renewed = (await renewAgentEnrollment(store, created.id, 3000))!;
    expect(await heartbeatAgent(store, first.credential, metadata, 40000)).toBe("unauthorized");
    expect(
      await enrollAgent(store, { ...metadata, token: created.enrollmentToken }, 4000),
    ).toBeNull();
    const second = (await enrollAgent(
      store,
      { ...metadata, token: renewed.enrollmentToken },
      4000,
    ))!;
    expect(second.credential).not.toBe(first.credential);
    await revokeAgent(store, created.id, 5000);
    expect(await heartbeatAgent(store, second.credential, metadata, 40000)).toBe("unauthorized");
    expect((await listAgents(store, 5000))[0].status).toBe("revoked");
    const pending = (await renewAgentEnrollment(store, created.id, 6000))!;
    await revokeAgent(store, created.id, 7000);
    expect(
      await enrollAgent(store, { ...metadata, token: pending.enrollmentToken }, 8000),
    ).toBeNull();
  });

  it("bounds inventory atomically and reuses existing slots on renewal", async () => {
    const created = await Promise.all(
      Array.from({ length: 21 }, (_, n) => createAgent(store, { name: `Agent ${n}` })),
    );
    expect(created.filter(Boolean)).toHaveLength(20);
    expect(await listAgents(store)).toHaveLength(20);
    expect(await renewAgentEnrollment(store, created.find(Boolean)!.id)).not.toBeNull();
  });

  it("rejects malformed credentials and unsupported protocol/capabilities", async () => {
    expect(await heartbeatAgent(store, "not-a-credential", metadata)).toBe("unauthorized");
    await expect(
      enrollAgent(store, { ...metadata, token: "ae1_" + "0".repeat(64), protocolVersion: 2 }),
    ).rejects.toThrow();
    await expect(
      enrollAgent(store, {
        ...metadata,
        token: "ae1_" + "0".repeat(64),
        capabilities: ["http", "http"],
      }),
    ).rejects.toThrow();
  });
});

it("protects renewal and retains explicit assignments without executing native checks", async () => {
  const { auth, cookie } = await authenticated(store);
  let executions = 0;
  const api = createApi({
    store,
    auth,
    key,
    origin,
    maxMonitors: 20,
    execute: async () => {
      executions++;
      throw new Error("No fallback permitted");
    },
  });
  const created = (await createAgent(store, { name: "Managed" }))!;
  const enrolled = (await enrollAgent(store, { ...metadata, token: created.enrollmentToken }))!;
  const monitor = await addMonitor(store);
  await assignMonitorAgent(store, monitor.id, { agentId: created.id });
  const path = `${origin}/api/v1/agents/${created.id}/enrollment`;
  for (const headers of [
    new Headers({ cookie }),
    new Headers({ cookie, origin: "https://untrusted.example" }),
  ])
    expect((await api.request(path, { method: "POST", headers })).status).toBe(403);
  expect(
    (
      await api.request(path, {
        method: "POST",
        headers: { authorization: `Bearer ${enrolled.credential}`, origin },
      })
    ).status,
  ).toBe(401);
  const response = await api.request(path, { method: "POST", headers: { cookie, origin } });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const renewed = (await response.json()) as NonNullable<
    Awaited<ReturnType<typeof renewAgentEnrollment>>
  >;
  expect(renewed.id).toBe(created.id);
  expect(renewed.enrollmentToken === created.enrollmentToken).toBe(false);
  expect(await heartbeatAgent(store, enrolled.credential, metadata)).toBe("unauthorized");
  expect(await enrollAgent(store, { ...metadata, token: created.enrollmentToken })).toBeNull();
  const listedResponse = await api.request(origin + "/api/v1/agents", { headers: { cookie } });
  expect(listedResponse.headers.get("cache-control")).toBe("no-store");
  const listed = await listedResponse.text();
  expect(listed.includes(renewed.enrollmentToken)).toBe(false);
  expect(listed.includes(enrolled.credential)).toBe(false);
  expect(listed).not.toMatch(/credentialHash|enrollmentHash/);
  const state = (await store.db.query.monitors.findFirst())!;
  expect(state.agentId).toBe(created.id);
  expect(state.status).toBe("stale");
  expect(state.lastChecked).toBeNull();
  const manual = await api.request(`${origin}/api/v1/monitors/${monitor.id}/test`, {
    method: "POST",
    headers: { cookie, origin },
  });
  expect(manual.status).toBe(409);
  expect(executions).toBe(0);
  await api.request(origin + `/api/v1/agents/${created.id}`, {
    method: "DELETE",
    headers: { cookie, origin },
  });
  expect(await enrollAgent(store, { ...metadata, token: renewed.enrollmentToken })).toBeNull();
  expect((await store.db.query.monitors.findFirst())?.agentId).toBe(created.id);
  expect(await listAgents(store)).toHaveLength(1);
});

it("separates agent authentication from administrator sessions and protects secret responses", async () => {
  const { auth, cookie } = await authenticated(store);
  const api = createApi({
    store,
    auth,
    key,
    origin,
    maxMonitors: 20,
    execute: async () => {
      throw new Error("Agent management must not execute probes");
    },
  });
  const adminHeaders = { cookie, origin, "content-type": "application/json" };
  expect((await api.request(origin + "/api/v1/agents")).status).toBe(401);
  expect(
    (
      await api.request(origin + "/api/v1/agents", {
        method: "POST",
        headers: { ...adminHeaders, origin: "https://untrusted.example" },
        body: JSON.stringify({ name: "Home" }),
      })
    ).status,
  ).toBe(403);
  const createdResponse = await api.request(origin + "/api/v1/agents", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ name: "Home" }),
  });
  expect(createdResponse.status).toBe(201);
  expect(createdResponse.headers.get("cache-control")).toBe("no-store");
  const created = (await createdResponse.json()) as NonNullable<
    Awaited<ReturnType<typeof createAgent>>
  >;
  const enrollment = await api.request(origin + "/api/agent/enroll", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...metadata, token: created.enrollmentToken }),
  });
  expect(enrollment.status).toBe(201);
  expect(enrollment.headers.get("cache-control")).toBe("no-store");
  const enrolled = (await enrollment.json()) as NonNullable<
    Awaited<ReturnType<typeof enrollAgent>>
  >;
  expect(
    (
      await api.request(origin + "/api/v1/monitors", {
        headers: { authorization: `Bearer ${enrolled.credential}` },
      })
    ).status,
  ).toBe(401);
  const heartbeat = (headers: Record<string, string>) =>
    api.request(origin + "/api/agent/heartbeat", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(metadata),
    });
  expect((await heartbeat({ cookie })).status).toBe(401);
  const throttled = await heartbeat({ authorization: `Bearer ${enrolled.credential}` });
  expect(throttled.status).toBe(429);
  expect(throttled.headers.get("retry-after")).toBe("30");
  const listed = await api.request(origin + "/api/v1/agents", { headers: adminHeaders });
  const text = await listed.text();
  expect(text).not.toContain(enrolled.credential);
  expect(text).not.toContain(created.enrollmentToken);
  expect(text).not.toMatch(/credentialHash|enrollmentHash/);
  expect(
    (
      await api.request(origin + `/api/v1/agents/${created.id}`, {
        method: "DELETE",
        headers: adminHeaders,
      })
    ).status,
  ).toBe(200);
  expect((await heartbeat({ authorization: `Bearer ${enrolled.credential}` })).status).toBe(401);
  expect(
    (
      await api.request(origin + "/api/agent/enroll", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...metadata, token: created.enrollmentToken }),
      })
    ).status,
  ).toBe(401);
});
