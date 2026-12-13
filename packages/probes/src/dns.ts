import { Resolver } from "node:dns/promises";
import { monitorInput, type MonitorInput, type Observation } from "@ispeachy/contracts";
import { matchDns } from "./dns-match";
import { ExecutionError, isPublicAddress, publicUrl } from "./index";

async function answers(
  resolver: Resolver,
  name: string,
  record: MonitorInput["dnsRecord"],
): Promise<string[]> {
  switch (record) {
    case "A":
      return resolver.resolve4(name);
    case "AAAA":
      return resolver.resolve6(name);
    case "CNAME":
      return resolver.resolveCname(name);
    case "NS":
      return resolver.resolveNs(name);
    case "MX":
      return (await resolver.resolveMx(name)).map((r) => `${r.priority} ${r.exchange}`);
    case "TXT":
      return (await resolver.resolveTxt(name)).map((chunks) => chunks.join(""));
  }
}

export async function executeDns(
  input: MonitorInput,
  external?: AbortSignal,
): Promise<Observation> {
  const parsed = monitorInput.safeParse(input);
  const config = parsed.success ? parsed.data : undefined;
  if (!config || config.type !== "dns" || !config.dnsName)
    throw new ExecutionError("Invalid DNS configuration");
  if (!isPublicAddress(config.resolver))
    throw new ExecutionError("DNS resolver must be a public IP address");
  try {
    publicUrl(`http://${config.dnsName}`);
  } catch {
    throw new ExecutionError("DNS question is not permitted");
  }
  const name = config.dnsName.toLowerCase().replace(/\.$/, "") + ".";
  const controller = new AbortController();
  const signal = external ? AbortSignal.any([controller.signal, external]) : controller.signal;
  const resolver = new Resolver({ timeout: config.timeout * 1000, tries: 1 });
  resolver.setServers([config.resolver.includes(":") ? `[${config.resolver}]` : config.resolver]);
  const started = performance.now();
  const timer = setTimeout(() => controller.abort(), config.timeout * 1000);
  const observation = (ok: boolean, message: string): Observation => ({
    ok,
    message,
    latency: Math.max(0, performance.now() - started),
    observedAt: Date.now(),
  });
  let abort = () => {};
  try {
    signal.throwIfAborted();
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => {
        resolver.cancel();
        reject(new ExecutionError("DNS query cancelled"));
      };
      signal.addEventListener("abort", abort, { once: true });
    });
    const records = await Promise.race([answers(resolver, name, config.dnsRecord), cancelled]);
    signal.throwIfAborted();
    const result = matchDns(config, records);
    return observation(result.ok, result.message);
  } catch (error) {
    if (external?.aborted) throw new ExecutionError("Probe execution cancelled");
    if (controller.signal.aborted) throw new ExecutionError("DNS resolver timed out");
    if (error instanceof ExecutionError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOTFOUND" || code === "ENODATA")
      return observation(false, "DNS record not found");
    throw new ExecutionError("DNS resolver unavailable");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    resolver.cancel();
  }
}
