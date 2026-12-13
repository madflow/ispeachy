import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { fixture } from "../../support/database";
import { authenticated } from "../../support/auth";
import { key, origin } from "../../support/constants";
import { createApi } from "../../../apps/web/src/backend/api";
import { agents, checkBuckets } from "../../../packages/db/src/index";
import {
  createAgent,
  enrollAgent,
  schedule,
  pollAgentJobs,
  submitAgentResult,
} from "../../../packages/domain/src/index";
let store: ReturnType<typeof fixture>;
beforeEach(() => {
  store = fixture();
});
afterEach(() => store.sqlite.close());
const input = {
  name: "DNS",
  type: "dns",
  dnsName: "monitor.example",
  dnsRecord: "A",
  resolver: "1.1.1.1",
  expectedAnswers: ["192.0.2.10"],
};
async function setup(applicationProtocols = ["http"], nativeWorker = false) {
  const { auth, cookie } = await authenticated(store);
  const execute = vi.fn(async () => ({
    ok: true,
    latency: 7,
    message: "DNS assertion passed",
    observedAt: Date.now(),
  }));
  const app = createApi({
    store,
    auth,
    key,
    origin,
    maxMonitors: 20,
    applicationProtocols,
    nativeWorker,
    execute,
  });
  const request = (path: string, method = "GET", data?: unknown) =>
    app.request(origin + path, {
      method,
      headers: { cookie, origin, "content-type": "application/json" },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
  return { execute, request };
}
async function agent(capabilities: string[]) {
  const created = (await createAgent(store, { name: "Agent" }))!;
  return (await enrollAgent(store, {
    token: created.enrollmentToken,
    protocolVersion: 1,
    version: "test",
    capabilities,
  }))!;
}
it("requires DNS-capable agents on Workers, retains assignment/assertions, and blocks native fallback", async () => {
  const { request, execute } = await setup();
  expect((await request("/api/v1/monitors", "POST", input)).status).toBe(409);
  const old = await agent(["http", "tcp"]),
    dns = await agent(["dns"]);
  expect((await request("/api/v1/monitors", "POST", { ...input, agentId: old.id })).status).toBe(
    409,
  );
  expect(
    (
      await request("/api/v1/monitors", "POST", {
        ...input,
        agentId: dns.id,
        resolver: "https://1.1.1.1",
      })
    ).status,
  ).toBe(400);
  const created = await request("/api/v1/monitors", "POST", { ...input, agentId: dns.id });
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { id: string };
  expect(
    (await request(`/api/v1/monitors/${id}`, "PUT", { ...input, dnsMatch: "exact" })).status,
  ).toBe(200);
  const detail = (await (await request(`/api/v1/monitors/${id}`)).json()) as {
    agentId: string;
    config: Record<string, unknown>;
  };
  expect(detail.agentId).toBe(dns.id);
  expect(detail.config).toMatchObject({ dnsMatch: "exact", expectedAnswers: ["192.0.2.10"] });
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
  const polled = await pollAgentJobs(store, key, dns.credential, now + 1000);
  expect(polled.status).toBe("ok");
  if (polled.status !== "ok") throw new Error("Expected poll");
  expect(polled.items).toHaveLength(1);
  expect(polled.items[0].job.config.type).toBe("dns");
  expect(await pollAgentJobs(store, key, old.credential, now + 1000)).toMatchObject({
    status: "ok",
    items: [],
  });
  await store.db
    .update(agents)
    .set({ capabilities: ["http", "tcp"] })
    .where(eq(agents.id, dns.id))
    .run();
  const job = polled.items[0];
  expect(
    await submitAgentResult(
      store,
      key,
      dns.credential,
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
  expect(execute).not.toHaveBeenCalled();
  expect(await store.db.select().from(checkBuckets).all()).toHaveLength(0);
});
it("keeps Worker DoH and agent DNS explicit even when reassigning", async () => {
  const { request } = await setup(["http", "http-json", "dns"], true);
  const dns = await agent(["dns"]);
  const doh = { ...input, resolver: "cloudflare-doh" };
  const path = "/api/v1/monitors";
  expect((await request(path, "POST", input)).status).toBe(409);
  expect((await request(path, "POST", { ...doh, agentId: dns.id })).status).toBe(409);
  const response = await request(path, "POST", doh);
  expect(response.ok).toBe(true);
  const { id } = (await response.json()) as { id: string };
  expect((await request(path + "/" + id + "/agent", "PUT", { agentId: dns.id })).status).toBe(409);
  expect((await request(path + "/" + id, "PUT", { ...input, agentId: dns.id })).ok).toBe(true);
  expect((await request(path + "/" + id + "/agent", "PUT", { agentId: null })).status).toBe(409);
});
it("permits explicitly selected Node DNS and persists normal observations", async () => {
  const { request, execute } = await setup(["http", "tcp", "dns"]);
  const response = await request("/api/v1/monitors", "POST", { ...input, agentId: null });
  expect(response.status).toBe(201);
  const { id } = (await response.json()) as { id: string };
  expect((await request(`/api/v1/monitors/${id}/test`, "POST")).status).toBe(200);
  await schedule(store, key, execute);
  expect(execute).toHaveBeenCalledTimes(2);
  expect(await store.db.select().from(checkBuckets).all()).toHaveLength(1);
});
