import { d1Store, type Store } from "@ispeachy/db";
import { createAuth } from "@ispeachy/auth";
import { cloudflareFetch } from "@ispeachy/probes/egress";
import {
  workerCapabilities,
  workerSupports,
  probeResultSchema,
  type Observation,
  type ProbeJob,
  type ProbeResult,
} from "@ispeachy/contracts";
import { ExecutionError } from "@ispeachy/probes";
export type Env = {
  DB: D1Database;
  PROBE: { execute: (job: ProbeJob) => Promise<ProbeResult> };
  ADMIN_EMAIL: string;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  ENCRYPTION_KEY: string;
  MAX_MONITORS?: string;
  EGRESS_MODE?: string;
  EGRESS_GATEWAY_URL?: string;
  EGRESS_GATEWAY_TOKEN?: string;
};
export type Runtime = {
  store: Store;
  auth: ReturnType<typeof createAuth>;
  key: string;
  maxMonitors: number;
  execute: (job: ProbeJob) => Promise<Observation>;
  origin: string;
  fetcher?: typeof fetch;
  nativeWorker?: boolean;
  applicationProtocols?: readonly string[];
};
export function runtime(env: Env): Runtime {
  const store = d1Store(env.DB);
  return {
    store,
    auth: createAuth(store.db, {
      secret: env.BETTER_AUTH_SECRET,
      url: env.BETTER_AUTH_URL,
      adminEmail: env.ADMIN_EMAIL,
    }),
    key: env.ENCRYPTION_KEY,
    maxMonitors: Math.min(20, Number(env.MAX_MONITORS) || 20),
    ...workerCapabilities(env),
    execute: async (job) => {
      if (!workerSupports(job.config, env))
        throw new ExecutionError("Unsupported Worker configuration; select a compatible executor");
      let result;
      try {
        result = probeResultSchema.parse(await env.PROBE.execute(job));
      } catch {
        throw new ExecutionError("Probe service unavailable");
      }
      if (!result.success) throw new ExecutionError(result.error.message);
      return result.observation;
    },
    fetcher: cloudflareFetch({
      mode: env.EGRESS_MODE,
      url: env.EGRESS_GATEWAY_URL,
      token: env.EGRESS_GATEWAY_TOKEN,
    }),
    origin: env.BETTER_AUTH_URL,
  };
}
