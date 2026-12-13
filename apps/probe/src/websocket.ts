import { summarizeWebSocket, type MonitorInput, type Observation } from "@ispeachy/contracts";
import { ExecutionError, publicUrl, validateDns } from "@ispeachy/probes";

// Workers fetch performs the upgrade. Never follow a redirect or send application data.
export async function handshake(config: MonitorInput): Promise<Observation> {
  const url = publicUrl(config.url!.replace(/^ws/i, "http"));
  const signal = AbortSignal.timeout(config.timeout * 1000);
  const started = performance.now();
  await validateDns(url, fetch, signal);
  const policyMs = performance.now() - started;
  const response = await fetch(url, {
    headers: { Upgrade: "websocket" },
    redirect: "manual",
    signal,
  });
  const socket = response.webSocket;
  if (socket) {
    socket.accept();
    socket.close(1000);
  } else {
    await response.body?.cancel();
    // Edge errors and quota restrictions are not evidence of a rejected origin handshake.
    if (response.status === 101 || response.status === 429 || response.status >= 500)
      throw new ExecutionError("WebSocket upgrade unavailable");
  }
  const websocket = { state: socket ? "connected" : "handshake" } as const;
  const totalMs = performance.now() - started;
  return {
    ...summarizeWebSocket(websocket, config)!,
    websocket,
    observedAt: Date.now(),
    latency: Math.max(0, totalMs - policyMs),
    timing: { totalMs, policyMs },
  };
}
