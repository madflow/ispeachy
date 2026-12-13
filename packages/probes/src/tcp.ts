import { createConnection } from "node:net";
import { monitorInput, type MonitorInput, type Observation } from "@ispeachy/contracts";
import { publicUrl, ExecutionError } from "./index";
import { publicAddresses } from "./node-dns";

export async function executeTcp(
  input: MonitorInput,
  external?: AbortSignal,
): Promise<Observation> {
  const parsed = monitorInput.safeParse(input);
  const config = parsed.success ? parsed.data : undefined;
  if (!config || config.type !== "tcp" || !config.host || !config.port)
    throw new ExecutionError("Invalid TCP configuration");
  // Reuse canonicalization and literal/private-host checks without applying HTTP port limits.
  let host: string;
  try {
    const value =
      config.host.includes(":") && !config.host.startsWith("[") ? `[${config.host}]` : config.host;
    host = publicUrl(`http://${value}`).hostname.replace(/^\[|\]$/g, "");
  } catch {
    throw new ExecutionError("TCP destination is not permitted");
  }
  const started = performance.now(),
    controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeout * 1000);
  const signal = external ? AbortSignal.any([controller.signal, external]) : controller.signal;
  let policyMs = 0,
    connecting = false;
  const observation = (ok: boolean, message: string): Observation => {
    const totalMs = Math.max(0, performance.now() - started);
    return {
      ok,
      latency: Math.max(0, totalMs - policyMs),
      timing: { totalMs, policyMs },
      message,
      observedAt: Date.now(),
    };
  };
  try {
    signal.throwIfAborted();
    let address;
    try {
      [address] = await publicAddresses(host, signal);
    } catch (error) {
      if (error instanceof ExecutionError) throw error;
      throw new ExecutionError("TCP DNS lookup unavailable");
    } finally {
      policyMs = Math.max(0, performance.now() - started);
    }
    signal.throwIfAborted();
    connecting = true;
    // A numeric destination avoids a second DNS resolution/rebinding window. Send no payload.
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection({
        host: address.address,
        family: address.family,
        port: config.port!,
        signal,
      });
      socket.once("error", reject);
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
    });
    signal.throwIfAborted();
    return observation(true, "TCP connection established");
  } catch (error) {
    if (external?.aborted) throw new ExecutionError("Probe execution cancelled");
    if (error instanceof ExecutionError) throw error;
    if (controller.signal.aborted) {
      if (!connecting) throw new ExecutionError("TCP DNS lookup timed out");
      return observation(false, "TCP connection timed out");
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (
      ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH"].includes(
        code ?? "",
      )
    )
      return observation(
        false,
        code === "ECONNREFUSED" ? "TCP connection refused" : "TCP connection failed",
      );
    throw new ExecutionError("TCP execution unavailable");
  } finally {
    clearTimeout(timer);
  }
}
