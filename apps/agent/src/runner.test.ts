import { afterEach, expect, it, vi } from "vitest";
import { monitorInput } from "@ispeachy/contracts";
import { AgentClient } from "./client";
import { AgentRunner } from "./runner";

const session = {
  format: 1 as const,
  server: "https://app.example",
  id: crypto.randomUUID(),
  credential: "ac1_" + "a".repeat(64),
};
function job(now: number, url = "https://target.example") {
  return {
    protocolVersion: 1,
    jobId: crypto.randomUUID(),
    agentId: session.id,
    lease: crypto.randomUUID(),
    monitorVersion: 1,
    job: {
      id: crypto.randomUUID(),
      slot: Math.floor(now / 60000) * 60000,
      expiresAt: now + 45000,
      config: monitorInput.parse({
        name: "Private target name",
        url,
        headers: { authorization: "target-secret" },
      }),
    },
  };
}
const observation = { ok: true, latency: 10, message: "target-secret", observedAt: Date.now() };
afterEach(() => vi.useRealTimers());

it("executes at most five HTTP jobs, normalizes clock skew, and does not re-execute duplicate leases", async () => {
  const serverTime = Date.now() - 600000; // A deliberately skewed local wall clock.
  const items = Array.from({ length: 5 }, () => job(serverTime));
  const submissions: Record<string, unknown>[] = [];
  const client = new AgentClient(session.server, async (url, init) => {
    if (String(url).endsWith("/poll"))
      return Response.json({ items, pollIntervalSeconds: 5, serverTime });
    submissions.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true });
  });
  let active = 0,
    maximum = 0;
  const execute = vi.fn(async (_job, signal: AbortSignal) => {
    active++;
    maximum = Math.max(maximum, active);
    expect(signal.aborted).toBe(false);
    await Promise.resolve();
    active--;
    return observation;
  });
  const log = vi.fn();
  const runner = new AgentRunner(client, session, { execute, log });
  await runner.pollOnce(new AbortController().signal);
  expect(execute).toHaveBeenCalledTimes(5);
  expect(maximum).toBe(5);
  expect(submissions).toHaveLength(5);
  expect(JSON.stringify(submissions)).not.toContain("target-secret");
  const first = submissions[0] as { result: { observation: { observedAt: number } } };
  expect(first.result.observation.observedAt).toBeGreaterThanOrEqual(serverTime);
  expect(first.result.observation.observedAt).toBeLessThan(serverTime + 1000);
  await runner.pollOnce(new AbortController().signal);
  expect(execute).toHaveBeenCalledTimes(5);
  expect(JSON.stringify(log.mock.calls)).not.toContain("target-secret");
});

it("skips nearly expired jobs and fails closed on foreign agents or unsupported jobs", async () => {
  const now = Date.now(),
    item = job(now);
  item.job.expiresAt = now + 100;
  const execute = vi.fn(async () => observation);
  const client = new AgentClient(session.server, async () =>
    Response.json({ items: [item], pollIntervalSeconds: 5, serverTime: now }),
  );
  const runner = new AgentRunner(client, session, { execute });
  await runner.pollOnce(new AbortController().signal);
  expect(execute).not.toHaveBeenCalled();
  item.agentId = crypto.randomUUID();
  await expect(runner.pollOnce(new AbortController().signal)).rejects.toMatchObject({
    kind: "protocol",
  });
  expect(execute).not.toHaveBeenCalled();
  expect(() => new AgentRunner(new AgentClient("https://other.example"), session)).toThrow(
    "different server",
  );
});

it("uses the real pinned Node executor and reports private-target policy failure as infrastructure, not DOWN", async () => {
  const now = Date.now(),
    item = job(now, "http://127.0.0.1");
  let submitted: unknown;
  const client = new AgentClient(session.server, async (url, init) => {
    if (String(url).endsWith("/poll"))
      return Response.json({ items: [item], pollIntervalSeconds: 5, serverTime: now });
    submitted = JSON.parse(String(init?.body));
    return Response.json({ ok: true });
  });
  await new AgentRunner(client, session).pollOnce(new AbortController().signal);
  expect(submitted).toMatchObject({ result: { success: false, error: { code: "EXECUTION" } } });
  expect(JSON.stringify(submitted)).not.toContain("target-secret");
});

it("retries only result delivery after an ambiguous acknowledgement", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const now = Date.now(),
    item = job(now);
  let attempts = 0;
  const bodies: string[] = [];
  const client = new AgentClient(session.server, async (url, init) => {
    if (String(url).endsWith("/poll"))
      return Response.json({ items: [item], pollIntervalSeconds: 5, serverTime: now });
    attempts++;
    bodies.push(String(init?.body));
    if (attempts === 1) throw new Error("network target-secret");
    return new Response(null, { status: 409 });
  });
  const execute = vi.fn(async () => observation);
  const pending = new AgentRunner(client, session, { execute }).pollOnce(
    new AbortController().signal,
  );
  await vi.advanceTimersByTimeAsync(1000);
  await pending;
  expect(execute).toHaveBeenCalledTimes(1);
  expect(attempts).toBe(2);
  expect(bodies[0]).toBe(bodies[1]);
});

it("aborts target execution on shutdown and does not submit an invented failure", async () => {
  const now = Date.now(),
    item = job(now),
    stop = new AbortController();
  let submissions = 0;
  const client = new AgentClient(session.server, async (url) => {
    if (String(url).endsWith("/poll"))
      return Response.json({ items: [item], pollIntervalSeconds: 5, serverTime: now });
    submissions++;
    return Response.json({ ok: true });
  });
  const execute = vi.fn(async (_job, signal: AbortSignal) => {
    stop.abort();
    signal.throwIfAborted();
    return observation;
  });
  await expect(
    new AgentRunner(client, session, { execute }).pollOnce(stop.signal),
  ).rejects.toThrow();
  expect(submissions).toBe(0);
});

it("stops both loops on revocation and shuts down cleanly when requested", async () => {
  const revoked = new AgentClient(session.server, async () => new Response(null, { status: 401 }));
  await expect(
    new AgentRunner(revoked, session).run(new AbortController().signal),
  ).rejects.toMatchObject({ status: 401 });
  const controller = new AbortController();
  const client = new AgentClient(session.server, async (url) =>
    String(url).endsWith("/poll")
      ? Response.json({ items: [], pollIntervalSeconds: 5, serverTime: Date.now() })
      : Response.json({ ok: true }),
  );
  const runner = new AgentRunner(client, session, { contact: async () => controller.abort() });
  await expect(runner.run(controller.signal)).resolves.toBeUndefined();
});
