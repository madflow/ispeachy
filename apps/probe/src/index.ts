import { connect } from "cloudflare:sockets";
import { workerTcp } from "@ispeachy/probes/worker-tcp";
import { handshake } from "./websocket";
import { WorkerEntrypoint } from "cloudflare:workers";
import { executeDoh } from "@ispeachy/probes/doh";
import { workerSupports, jobSchema, type ProbeResult } from "@ispeachy/contracts";
import { executeHttp, ExecutionError } from "@ispeachy/probes";
import { cloudflareFetch } from "@ispeachy/probes/egress";
type Env = { EGRESS_MODE?: string; EGRESS_GATEWAY_URL?: string; EGRESS_GATEWAY_TOKEN?: string };
export default class ProbeWorker extends WorkerEntrypoint<Env> {
  async execute(input: unknown): Promise<ProbeResult> {
    const parsed = jobSchema.safeParse(input);
    if (!parsed.success)
      return { success: false, error: { code: "EXECUTION", message: "Invalid probe job" } };
    try {
      const job = parsed.data;
      if (job.expiresAt < Date.now()) throw new ExecutionError("Expired probe job");
      if (!workerSupports(job.config, this.env))
        throw new ExecutionError("Unsupported Worker configuration; select a compatible executor");
      if (job.config.type === "tcp")
        return { success: true, observation: await workerTcp(job.config, connect) };
      if (job.config.type === "dns")
        return { success: true, observation: await executeDoh(job.config) };
      if (job.config.type === "websocket")
        return { success: true, observation: await handshake(job.config) };
      let policyMs = 0;
      const observation = await executeHttp(job.config, {
        fetcher: cloudflareFetch({
          mode: this.env.EGRESS_MODE,
          url: this.env.EGRESS_GATEWAY_URL,
          token: this.env.EGRESS_GATEWAY_TOKEN,
          onPolicyDuration: (milliseconds) => {
            policyMs += milliseconds;
          },
        }),
        dns: false,
        policyDurationMs: () => policyMs,
      });
      return { success: true, observation };
    } catch (error) {
      return {
        success: false,
        error: {
          code: "EXECUTION",
          message: error instanceof ExecutionError ? error.message : "Probe execution unavailable",
        },
      };
    }
  }
  async fetch() {
    return new Response("Not found", { status: 404 });
  }
}
