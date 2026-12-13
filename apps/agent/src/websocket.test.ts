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
function item(now: number, url = "wss://target.example/socket") {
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
        name: "Private Socket",
        type: "websocket",
        url,
        wsMode: "message",
        wsSend: "private request",
        wsExpected: "private response",
      }),
    },
  };
}
it("advertises the dedicated capability and preserves bounded structured WebSocket outcomes without resending on repeated leases", async () => {
  let metadata: unknown;
  await new AgentClient(session.server, async (_url, init) => {
    metadata = JSON.parse(String(init?.body));
    return Response.json({ ok: true });
  }).heartbeat(session.credential, new AbortController().signal);
  expect(metadata).toMatchObject({
    version: "0.7.0",
    capabilities: expect.arrayContaining(["websocket"]),
  });
  const now = Date.now(),
    job = item(now),
    submissions: unknown[] = [];
  const client = new AgentClient(session.server, async (url, init) => {
    if (String(url).endsWith("/poll"))
      return Response.json({ items: [job], pollIntervalSeconds: 5, serverTime: now });
    submissions.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true });
  });
  const execute = vi.fn(async () => ({
    ok: true,
    message: "private response",
    latency: 1,
    observedAt: now,
    websocket: { state: "matched" as const },
  }));
  const log = vi.fn(),
    runner = new AgentRunner(client, session, { execute, log });
  await runner.pollOnce(new AbortController().signal);
  await runner.pollOnce(new AbortController().signal);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(submissions).toHaveLength(1);
  expect(submissions[0]).toMatchObject({
    result: {
      success: true,
      observation: { ok: true, message: "OK", websocket: { state: "matched" } },
    },
  });
  expect(JSON.stringify({ submissions, logs: log.mock.calls })).not.toMatch(
    /private request|private response/,
  );
});
it("uses the real WebSocket executor's public-destination policy and reports infrastructure without fallback or target DOWN", async () => {
  const now = Date.now(),
    job = item(now, "ws://127.0.0.1/socket"),
    submissions: unknown[] = [];
  const client = new AgentClient(session.server, async (url, init) => {
    if (String(url).endsWith("/poll"))
      return Response.json({ items: [job], pollIntervalSeconds: 5, serverTime: now });
    submissions.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true });
  });
  await new AgentRunner(client, session).pollOnce(new AbortController().signal);
  expect(submissions).toEqual([
    expect.objectContaining({
      result: {
        success: false,
        error: { code: "EXECUTION", message: "Agent execution unavailable" },
      },
    }),
  ]);
  expect(JSON.stringify(submissions)).not.toMatch(/private request|private response|127\.0\.0\.1/);
});
