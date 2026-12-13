import { setTimeout as delay } from "node:timers/promises";
import { observationSchema, type Observation, type ProbeJob } from "@ispeachy/contracts";
import { executeNodeJob } from "@ispeachy/probes/node";
import { executeIcmp } from "@ispeachy/probes/icmp";
import { AgentClient, AgentError } from "./client";
import type { Session } from "./state";

type Options = {
  execute?: (job: ProbeJob, signal: AbortSignal) => Promise<Observation>;
  contact?: () => Promise<void>;
  log?: (event: string, status?: number) => void;
};
const pause = async (ms: number, signal: AbortSignal) => {
  await delay(ms, undefined, { signal });
};

export class AgentRunner {
  private readonly seen = new Map<string, number>();
  constructor(
    private readonly client: AgentClient,
    private readonly session: Session,
    private readonly options: Options = {},
  ) {
    if (client.server !== session.server)
      throw new Error("Credential belongs to a different server; refusing to send it");
  }

  async heartbeat(signal: AbortSignal) {
    await this.client.heartbeat(this.session.credential, signal);
    await this.options.contact?.();
  }

  async pollOnce(signal: AbortSignal) {
    const batch = await this.client.poll(this.session.credential, signal);
    await this.options.contact?.();
    for (const [id, expires] of this.seen) if (expires <= performance.now()) this.seen.delete(id);
    for (const item of batch.items) {
      if (
        item.agentId !== this.session.id ||
        !this.client.capabilities.includes(item.job.config.type) ||
        item.job.slot > batch.serverTime ||
        item.job.slot < batch.serverTime - 120000 ||
        item.job.expiresAt - batch.serverTime > 45000
      )
        throw new AgentError("protocol");
    }
    // No overlapping batches; at most five target executions can run concurrently.
    // Batch time is anchored to the server and advances monotonically, not by wall-clock drift.
    const outcomes = await Promise.allSettled(
      batch.items.map(async (item) => {
        const remaining = () =>
          item.job.expiresAt -
          batch.serverTime -
          (performance.now() - batch.receivedAt) -
          batch.roundTripMs -
          1000;
        if (this.seen.has(item.jobId) || remaining() < item.job.config.timeout * 1000 + 2000) {
          this.options.log?.("agent.job_skipped");
          return;
        }
        if (this.seen.size >= 64) throw new AgentError("protocol");
        this.seen.set(item.jobId, performance.now() + Math.max(0, remaining()));
        const executionBudget = Math.floor(remaining() - 2000);
        const executionSignal = AbortSignal.any([signal, AbortSignal.timeout(executionBudget)]);
        let result;
        try {
          const localJob = { ...item.job, expiresAt: Date.now() + executionBudget };
          const observation = observationSchema.parse(
            await (this.options.execute
              ? this.options.execute(localJob, executionSignal)
              : localJob.config.type === "icmp"
                ? executeIcmp(localJob.config, executionSignal)
                : executeNodeJob(localJob, executionSignal)),
          );
          signal.throwIfAborted();
          if (executionSignal.aborted) throw new Error("Execution budget exhausted");
          result = {
            success: true as const,
            observation: {
              ...observation,
              message: observation.ok ? "OK" : `${item.job.config.type.toUpperCase()} check failed`,
              observedAt: Math.floor(batch.serverTime + performance.now() - batch.receivedAt),
            },
          };
        } catch {
          signal.throwIfAborted();
          result = {
            success: false as const,
            error: { code: "EXECUTION" as const, message: "Agent execution unavailable" },
          };
        }
        const body = { protocolVersion: 1, jobId: item.jobId, lease: item.lease, result };
        // Retry delivery only, never execution. A 409 can mean an earlier ambiguous attempt committed.
        for (let attempt = 0; attempt < 3 && remaining() > 250; attempt++) {
          try {
            await this.client.submit(
              this.session.credential,
              body,
              AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, Math.floor(remaining())))]),
            );
            this.options.log?.("agent.result_accepted");
            return;
          } catch (error) {
            signal.throwIfAborted();
            if (!(error instanceof AgentError)) {
              if (remaining() <= 1000) return;
              throw error;
            }
            if (error.status === 409) {
              this.options.log?.("agent.result_inactive");
              return;
            }
            if (error.fatal) throw error;
            const wait = Math.max(error.retryAfterMs, 1000 * 2 ** attempt);
            if (attempt === 2 || wait + 250 >= remaining()) break;
            await pause(wait, signal);
          }
        }
        this.options.log?.("agent.result_unconfirmed");
      }),
    );
    const failed = outcomes.find((outcome) => outcome.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  }

  async run(signal: AbortSignal) {
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal]);
    const loop = async (interval: number, work: () => Promise<void>) => {
      let failures = 0;
      while (!combined.aborted) {
        let wait = interval;
        try {
          await work();
          failures = 0;
        } catch (error) {
          combined.throwIfAborted();
          if (!(error instanceof AgentError) || error.fatal) throw error;
          failures++;
          wait = Math.max(
            interval,
            error.retryAfterMs,
            Math.min(60000, 1000 * 2 ** Math.min(failures, 6)),
          );
          this.options.log?.("agent.api_retry", error.status || undefined);
        }
        await pause(wait, combined);
      }
    };
    const tasks = [
      loop(30000, () => this.heartbeat(combined)),
      loop(5000, () => this.pollOnce(combined)),
    ];
    try {
      await Promise.all(tasks);
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      controller.abort();
      await Promise.allSettled(tasks);
    }
  }
}
