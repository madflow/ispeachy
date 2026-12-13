import { env } from "cloudflare:workers";
import { runtime, type Env } from "./runtime";
export function getRuntime() {
  return runtime(env as unknown as Env);
}
