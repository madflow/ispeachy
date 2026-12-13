import type { MonitorInput, Observation, ProbeJob } from "@ispeachy/contracts";
import ipaddr from "ipaddr.js";
import { checkJsonAssertions } from "./http-json";
export function isPublicAddress(address: string) {
  try {
    return ipaddr.process(address).range() === "unicast";
  } catch {
    return false;
  }
}
export class ExecutionError extends Error {}
// URL parsing canonicalizes alternate numeric IPv4 encodings before this check.
export function publicUrl(value: string): URL {
  const u = new URL(value);
  if (
    !["http:", "https:"].includes(u.protocol) ||
    u.username ||
    u.password ||
    (u.port && !["80", "443"].includes(u.port))
  )
    throw new ExecutionError("Destination is not permitted");
  const host = u.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".test")
  )
    throw new ExecutionError("Private destination is not permitted");
  if (ipaddr.isValid(host) && !isPublicAddress(host))
    throw new ExecutionError("Reserved destination is not permitted");
  return u;
}
export async function validateDns(url: URL, fetcher: typeof fetch = fetch, signal?: AbortSignal) {
  const literal = url.hostname.replace(/^\[|\]$/g, "");
  if (ipaddr.isValid(literal)) {
    if (!isPublicAddress(literal)) throw new ExecutionError("Reserved destination");
    return literal;
  }
  const response = await fetcher(
    "https://cloudflare-dns.com/dns-query?name=" + encodeURIComponent(url.hostname) + "&type=A",
    {
      headers: { accept: "application/dns-json" },
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(3000)])
        : AbortSignal.timeout(3000),
    },
  );
  if (!response.ok) throw new ExecutionError("DNS policy lookup unavailable");
  const data = JSON.parse(await boundedText(response, 65536)) as {
    Status: number;
    Answer?: { type: number; data: string }[];
  };
  const answers = data.Answer?.filter((a) => a.type === 1) ?? [];
  if (data.Status !== 0 || !answers.length)
    throw new ExecutionError("No supported public IPv4 address");
  for (const a of answers)
    if (!isPublicAddress(a.data)) throw new ExecutionError("Reserved DNS destination");
  const ipv6 = await fetcher(
    "https://cloudflare-dns.com/dns-query?name=" + encodeURIComponent(url.hostname) + "&type=AAAA",
    {
      headers: { accept: "application/dns-json" },
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(3000)])
        : AbortSignal.timeout(3000),
    },
  );
  if (!ipv6.ok) throw new ExecutionError("DNS policy lookup unavailable");
  const v6 = JSON.parse(await boundedText(ipv6, 65536)) as {
    Status: number;
    Answer?: { type: number; data: string }[];
  };
  if (v6.Status !== 0) throw new ExecutionError("DNS policy lookup failed");
  for (const a of v6.Answer ?? [])
    if (a.type === 28 && !isPublicAddress(a.data))
      throw new ExecutionError("Reserved IPv6 DNS destination");
  // TCP pins this address. HTTP and WebSocket fetch still resolve the name again.
  return ipaddr.parse(answers[0].data).toString();
}
export async function boundedText(response: Response, limit = 262144): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) throw new ExecutionError("Response exceeds size limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const data = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(data);
}
export async function executeHttp(
  config: MonitorInput,
  options: {
    fetcher?: typeof fetch;
    dns?: boolean;
    policyDurationMs?: () => number;
    signal?: AbortSignal;
  } = {},
): Promise<Observation> {
  if (!["http", "http-json"].includes(config.type))
    throw new ExecutionError("HTTP executor does not support this monitor type");
  const fetcher = options.fetcher ?? fetch,
    started = Date.now();
  let policyMs = 0;
  // Keep the end-to-end timeout, but do not report our separate security lookups
  // as website response time. Native transports report their own preflight time.
  const measured = () => {
    const totalMs = Math.max(0, Date.now() - started);
    const excludedMs = Math.min(totalMs, policyMs + (options.policyDurationMs?.() ?? 0));
    return { latency: totalMs - excludedMs, timing: { totalMs, policyMs: excludedMs } };
  };
  let url = publicUrl(config.url!);
  const controller = new AbortController(),
    timer = setTimeout(() => controller.abort(), config.timeout * 1000);
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;
  try {
    signal.throwIfAborted();
    let response: Response | undefined;
    let method = config.method,
      body = config.body || undefined,
      headers = new Headers(config.headers);
    headers.delete("host");
    headers.delete("connection");
    for (let redirects = 0; redirects <= 5; redirects++) {
      if (options.dns !== false) {
        const policyStarted = Date.now();
        try {
          await validateDns(url, fetcher, signal);
        } finally {
          policyMs += Date.now() - policyStarted;
        }
      }
      response = await fetcher(url, {
        method,
        headers,
        body: ["GET", "HEAD"].includes(method) ? undefined : body,
        redirect: "manual",
        signal,
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) throw new Error("Redirect missing location");
      const next = publicUrl(new URL(location, url).href);
      if (next.origin !== url.origin) {
        headers = new Headers();
        body = undefined;
        method = "GET";
      }
      if (response.status === 303 || ([301, 302].includes(response.status) && method === "POST")) {
        method = "GET";
        body = undefined;
      }
      url = next;
      if (redirects === 5) throw new Error("Too many redirects");
    }
    const isJson = config.type === "http-json";
    const text = await boundedText(response!, isJson ? 65536 : 262144);
    signal.throwIfAborted();
    const json = isJson ? checkJsonAssertions(text, config.jsonAssertions) : "match";
    if (json === "limit") throw new ExecutionError("JSON response exceeds assertion limits");
    const match =
      response!.status >= config.statusMin &&
      response!.status <= config.statusMax &&
      (!config.keyword || text.includes(config.keyword)) &&
      json === "match";
    const ok = !isJson && config.invert ? !match : match;
    return {
      ok,
      ...measured(),
      message: ok
        ? "OK"
        : json === "invalid"
          ? "HTTP JSON response is invalid"
          : `${isJson ? "HTTP JSON" : "HTTP"} assertion failed (${response!.status})`,
      observedAt: Date.now(),
    };
  } catch (error) {
    if (options.signal?.aborted) throw new ExecutionError("Probe execution cancelled");
    if (error instanceof ExecutionError) throw error;
    if (
      ["EMFILE", "ENFILE", "ENOMEM", "ENOBUFS", "EADDRNOTAVAIL"].includes(
        (error as { code?: string }).code ?? "",
      )
    )
      throw new ExecutionError("HTTP execution unavailable");
    return {
      ok: false,
      ...measured(),
      message: controller.signal.aborted ? "Request timed out" : "Connection failed",
      observedAt: Date.now(),
    };
  } finally {
    clearTimeout(timer);
  }
}
export async function executeJob(job: ProbeJob): Promise<Observation> {
  if (job.expiresAt < Date.now()) throw new ExecutionError("Expired probe job");
  return executeHttp(job.config);
}
