import type { MonitorInput, Observation } from "@ispeachy/contracts";
import { ExecutionError, publicUrl, validateDns } from "./index";

type Connect = (address: { hostname: string; port: number }) => {
  opened: Promise<unknown>;
  closed: Promise<unknown>;
  close(): Promise<unknown>;
};

export async function workerTcp(
  config: MonitorInput,
  connect: Connect,
  fetcher: typeof fetch = fetch,
): Promise<Observation> {
  if (config.type !== "tcp" || !config.host || !config.port || config.port === 25)
    throw new ExecutionError("Unsupported Worker TCP destination");
  const host =
    config.host.includes(":") && !config.host.startsWith("[") ? `[${config.host}]` : config.host;
  const url = publicUrl(`http://${host}`);
  const started = performance.now();
  const signal = AbortSignal.timeout(config.timeout * 1000);
  const hostname = await validateDns(url, fetcher, signal);
  signal.throwIfAborted();
  const policyMs = performance.now() - started;
  const observation = (ok: boolean, message: string): Observation => {
    const totalMs = performance.now() - started;
    return {
      ok,
      message,
      observedAt: Date.now(),
      latency: Math.max(0, totalMs - policyMs),
      timing: { totalMs, policyMs },
    };
  };
  // Pin to the numeric address checked above. Never send bytes or retry on another host.
  const socket = connect({ hostname, port: config.port });
  void socket.closed.catch(() => {});
  let abort = () => {};
  try {
    const timeout = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
    await Promise.race([socket.opened, timeout]);
    return observation(true, "TCP connection established");
  } catch (error) {
    if (signal.aborted) return observation(false, "TCP connection timed out");
    // Worker proxies can reject addresses independently of the monitored service.
    // Only classify an explicit refusal; ambiguous platform errors mean stale coverage.
    if (
      error instanceof Error &&
      (("code" in error && error.code === "ECONNREFUSED") ||
        /^connect(?:\(\))?:? connection refused\.?$/i.test(error.message))
    )
      return observation(false, "TCP connection refused");
    throw new ExecutionError("Worker TCP connection unavailable");
  } finally {
    signal.removeEventListener("abort", abort);
    await socket.close().catch(() => {});
  }
}
