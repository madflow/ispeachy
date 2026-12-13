import { expect, it } from "vitest";
import { agentJobSchema, agentResultInput, monitorInput } from "./index";

it("validates versioned leased jobs and rejects unbounded or malformed results", () => {
  const jobId = crypto.randomUUID(),
    lease = crypto.randomUUID();
  const job = {
    protocolVersion: 1,
    jobId,
    lease,
    agentId: crypto.randomUUID(),
    monitorVersion: 1,
    job: {
      id: crypto.randomUUID(),
      slot: 1000,
      expiresAt: 46000,
      config: monitorInput.parse({ name: "Example", url: "https://example.com" }),
    },
  };
  expect(agentJobSchema.parse(job)).toEqual(job);
  expect(agentJobSchema.safeParse({ ...job, monitorVersion: 0 }).success).toBe(false);
  expect(agentJobSchema.safeParse({ ...job, protocolVersion: 2 }).success).toBe(false);
  const result = {
    protocolVersion: 1,
    jobId,
    lease,
    result: {
      success: true,
      observation: { ok: true, latency: 12, message: "OK", observedAt: 2000 },
    },
  };
  expect(agentResultInput.parse(result)).toEqual(result);
  expect(agentResultInput.safeParse({ ...result, agentId: crypto.randomUUID() }).success).toBe(
    false,
  );
  expect(agentResultInput.safeParse({ ...result, lease: "missing-lease" }).success).toBe(false);
  expect(
    agentResultInput.safeParse({
      ...result,
      result: {
        success: false,
        error: {
          code: "EXECUTION",
          message: "x".repeat(251),
        },
      },
    }).success,
  ).toBe(false);
});
