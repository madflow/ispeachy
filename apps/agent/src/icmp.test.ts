import { expect, it, vi } from "vitest";
import { monitorInput } from "@ispeachy/contracts";
import { AgentClient } from "./client";
import { AgentRunner } from "./runner";
const session = {
  format: 1 as const,
  server: "https://app.example",
  id: crypto.randomUUID(),
  credential: "ac1_" + "a".repeat(64),
};
it("advertises ICMP only on explicit instance opt-in for enrollment and heartbeats", async () => {
  for (const enabled of [false, true]) {
    const bodies: Record<string, unknown>[] = [];
    const client = new AgentClient(
      session.server,
      async (url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return String(url).endsWith("/enroll")
          ? Response.json({
              id: session.id,
              credential: session.credential,
              protocolVersion: 1,
              heartbeatIntervalSeconds: 30,
            })
          : Response.json({ ok: true });
      },
      false,
      enabled,
    );
    await client.enroll("ae1_" + "b".repeat(64), new AbortController().signal);
    await client.heartbeat(session.credential, new AbortController().signal);
    for (const body of bodies) {
      expect(body.version).toBe("0.7.0");
      expect((body.capabilities as string[]).includes("icmp")).toBe(enabled);
    }
  }
});
it("rejects unsolicited ICMP jobs when disabled and preserves structured outcomes when enabled", async () => {
  const now = Date.now();
  const item = {
    protocolVersion: 1,
    jobId: crypto.randomUUID(),
    agentId: session.id,
    lease: crypto.randomUUID(),
    monitorVersion: 1,
    job: {
      id: crypto.randomUUID(),
      slot: Math.floor(now / 60000) * 60000,
      expiresAt: now + 45000,
      config: monitorInput.parse({ name: "Ping", type: "icmp", host: "example.com" }),
    },
  };
  for (const enabled of [false, true]) {
    const submissions: unknown[] = [];
    const client = new AgentClient(
      session.server,
      async (url, init) => {
        if (String(url).endsWith("/poll"))
          return Response.json({ items: [item], pollIntervalSeconds: 5, serverTime: now });
        submissions.push(JSON.parse(String(init?.body)));
        return Response.json({ ok: true });
      },
      false,
      enabled,
    );
    const execute = vi.fn(async () => ({
      ok: true,
      latency: 1,
      message: "private output",
      observedAt: now,
      icmp: { state: "reply" as const, roundTripMs: 1 },
    }));
    const runner = new AgentRunner(client, session, { execute });
    if (!enabled) {
      await expect(runner.pollOnce(new AbortController().signal)).rejects.toMatchObject({
        kind: "protocol",
      });
      expect(execute).not.toHaveBeenCalled();
    } else {
      await runner.pollOnce(new AbortController().signal);
      await runner.pollOnce(new AbortController().signal);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(submissions[0]).toMatchObject({
        result: { success: true, observation: { icmp: { state: "reply", roundTripMs: 1 } } },
      });
      expect(JSON.stringify(submissions)).not.toContain("private output");
    }
  }
});
