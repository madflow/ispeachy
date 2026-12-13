import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import type { LookupAddress } from "node:dns";
import {
  monitorInput,
  summarizeIcmp,
  type MonitorInput,
  type Observation,
  type IcmpResult,
} from "@ispeachy/contracts";
import { publicUrl, ExecutionError } from "./index";
import { publicAddresses } from "./node-dns";

const executable = "/usr/bin/ping";
let processes = 0;
type Output = { code: number | null; stdout: string; stderr: string };
async function command(args: string[], signal: AbortSignal): Promise<Output> {
  signal.throwIfAborted();
  if (processes >= 5) throw new ExecutionError("ICMP executor busy");
  processes++;
  return new Promise<Output>((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(executable, args, {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: { PATH: "/usr/bin:/bin", LC_ALL: "C", IPUTILS_PING_PTR_LOOKUP: "0" },
      });
    } catch {
      processes--;
      reject(new ExecutionError("ICMP execution unavailable"));
      return;
    }
    let stdout = "",
      stderr = "",
      bytes = 0,
      failure: Error | undefined;
    const stop = (message: string) => {
      failure ??= new ExecutionError(message);
      child.kill("SIGKILL");
    };
    const aborted = () => stop("ICMP execution cancelled or exceeded its deadline");
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) aborted();
    for (const [stream, name] of [
      [child.stdout, "stdout"],
      [child.stderr, "stderr"],
    ] as const)
      stream?.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 4096) {
          stop("ICMP output budget exceeded");
          return;
        }
        if (name === "stdout") stdout += chunk.toString("utf8");
        else stderr += chunk.toString("utf8");
      });
    child.once("error", () => {
      failure ??= new ExecutionError("ICMP execution unavailable");
    });
    child.once("close", (code, termination) => {
      signal.removeEventListener("abort", aborted);
      processes--;
      if (failure) reject(failure);
      else if (termination) reject(new ExecutionError("ICMP execution interrupted"));
      else resolve({ code, stdout, stderr });
    });
  });
}
async function echo(
  address: LookupAddress,
  remaining: number,
  signal: AbortSignal,
): Promise<IcmpResult> {
  // Leave time for a clean iputils timeout/exit before the overall hard deadline.
  if (remaining < 200) throw new ExecutionError("Insufficient ICMP execution budget");
  const output = await command(
    [
      "-n",
      "-q",
      address.family === 6 ? "-6" : "-4",
      "-c",
      "1",
      // Do not combine -c with -w: iputils then counts replies and may send extra packets.
      "-W",
      ((remaining - 100) / 1000).toFixed(3),
      "--",
      address.address,
    ],
    signal,
  );
  signal.throwIfAborted();
  const summary = /^1 packets transmitted, ([01]) received(?:,.*)?$/m.exec(output.stdout);
  if (output.code === 1 && summary?.[1] === "0" && !output.stderr.trim())
    return { state: "no-reply", roundTripMs: null };
  if (output.code === 0 && summary?.[1] === "1") {
    const stats =
      /^(?:rtt|round-trip) min\/avg\/max\/(?:mdev|stddev) = [0-9.]+\/([0-9.]+)\/[0-9.]+\/[0-9.]+ ms$/m.exec(
        output.stdout,
      );
    const ms = stats ? Number(stats[1]) : NaN;
    if (Number.isFinite(ms) && ms >= 0 && ms <= 10000 && ms <= remaining)
      return { state: "reply", roundTripMs: ms };
  }
  // Missing binaries/permissions, local routing/resource errors and malformed output
  // are infrastructure failures, never fabricated target downtime.
  throw new ExecutionError(
    "ICMP execution unavailable; check iputils, ping-socket permissions and routing",
  );
}

/** Called only after explicit agent opt-in; never grants privileges or changes sysctls. */
export async function verifyIcmpSupport() {
  if (process.platform !== "linux")
    throw new ExecutionError("ICMP requires a Linux agent with iputils ping");
  const info = await stat(executable).catch(() => null);
  if (!info?.isFile() || info.uid !== 0 || info.mode & 0o022)
    throw new ExecutionError("ICMP requires a root-owned, non-writable /usr/bin/ping");
  const signal = AbortSignal.timeout(2000);
  const version = await command(["-V"], signal);
  if (version.code !== 0 || !/iputils/.test(version.stdout))
    throw new ExecutionError("ICMP requires Linux iputils ping");
  // Deliberately local, bounded permission self-test; not a monitor destination.
  const result = await echo({ address: "127.0.0.1", family: 4 }, 1000, signal);
  if (result.state !== "reply") throw new ExecutionError("ICMP ping-socket self-test failed");
}
export async function executeIcmp(
  input: MonitorInput,
  external?: AbortSignal,
): Promise<Observation> {
  const parsed = monitorInput.safeParse(input);
  if (!parsed.success || parsed.data.type !== "icmp" || !parsed.data.host)
    throw new ExecutionError("Invalid ICMP configuration");
  const config = parsed.data,
    started = performance.now();
  const signal = AbortSignal.any([
    AbortSignal.timeout(config.timeout * 1000),
    ...(external ? [external] : []),
  ]);
  let host: string;
  try {
    const value =
      config.host!.includes(":") && !config.host!.startsWith("[")
        ? "[" + config.host! + "]"
        : config.host!;
    host = publicUrl("http://" + value).hostname.replace(/^\[|\]$/g, "");
  } catch {
    throw new ExecutionError("ICMP destination is not permitted");
  }
  try {
    signal.throwIfAborted();
    let addresses: LookupAddress[];
    try {
      addresses = await publicAddresses(host, signal);
    } catch (error) {
      if (error instanceof ExecutionError) throw error;
      throw new ExecutionError("ICMP DNS lookup unavailable");
    }
    const policyMs = Math.max(0, performance.now() - started);
    signal.throwIfAborted();
    const result = await echo(addresses[0]!, config.timeout * 1000 - policyMs, signal);
    return {
      ...summarizeIcmp(result),
      icmp: result,
      observedAt: Date.now(),
      timing: { totalMs: Math.max(0, performance.now() - started), policyMs },
    };
  } catch (error) {
    if (external?.aborted) throw new ExecutionError("Probe execution cancelled");
    if (error instanceof ExecutionError) throw error;
    throw new ExecutionError("ICMP execution unavailable");
  }
}
