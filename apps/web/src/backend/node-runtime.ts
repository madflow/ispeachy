import { nodeStore } from "@ispeachy/db/node";
import { createAuth } from "@ispeachy/auth";
import { executeNodeJob, nodeFetch } from "@ispeachy/probes/node";
import type { Runtime } from "./runtime";
let instance: Runtime | undefined;
export function getRuntime(): Runtime {
  if (instance) return instance;
  const store = nodeStore(process.env.DATABASE_PATH ?? "../../data/ispeachy.sqlite");
  const origin = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
  const key = process.env.ENCRYPTION_KEY;
  if (!key) throw new Error("Set ENCRYPTION_KEY");
  instance = {
    store,
    auth: createAuth(store.db, {
      secret: process.env.BETTER_AUTH_SECRET ?? "",
      url: origin,
      adminEmail: process.env.ADMIN_EMAIL ?? "",
    }),
    origin,
    key,
    maxMonitors: Number(process.env.MAX_MONITORS) || 20,
    execute: executeNodeJob,
    applicationProtocols: ["http", "http-json", "tcp", "dns", "tls", "websocket"],
    fetcher: nodeFetch,
  };
  return instance;
}
