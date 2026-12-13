import { validDnsExpected, type MonitorInput, type Observation } from "@ispeachy/contracts";
import { boundedText, ExecutionError, publicUrl } from "./index";
import { matchDns } from "./dns-match";

const codes = { A: 1, NS: 2, CNAME: 5, MX: 15, TXT: 16, AAAA: 28 };

// DNS presentation format uses quoted chunks and decimal byte escapes, not JSON escapes.
function txt(data: string) {
  const chunks = /"((?:[^"\\]|\\.)*)"\s*/gy;
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  do {
    const chunk = chunks.exec(data);
    if (!chunk) throw new ExecutionError("Invalid DNS TXT answer");
    for (const [part, decimal] of chunk[1].matchAll(/\\(\d{3})|\\.|[^\\]+/gu)) {
      if (decimal) {
        if (Number(decimal) > 255) throw new ExecutionError("Invalid DNS TXT escape");
        bytes.push(Number(decimal));
      } else {
        for (const byte of encoder.encode(part.replace(/^\\/, ""))) bytes.push(byte);
      }
    }
  } while (chunks.lastIndex < data.length);
  return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
}

export async function executeDoh(
  config: MonitorInput,
  fetcher: typeof fetch = fetch,
): Promise<Observation> {
  if (config.type !== "dns" || config.resolver !== "cloudflare-doh" || !config.dnsName)
    throw new ExecutionError("Invalid DNS over HTTPS configuration");
  publicUrl(`http://${config.dnsName}`);
  const url = new URL("https://cloudflare-dns.com/dns-query");
  url.searchParams.set("name", config.dnsName.toLowerCase().replace(/\.$/, ""));
  url.searchParams.set("type", config.dnsRecord);
  const signal = AbortSignal.timeout(config.timeout * 1000);
  const started = performance.now();
  try {
    const response = await fetcher(url, {
      signal,
      redirect: "manual",
      headers: { accept: "application/dns-json" },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ExecutionError("DNS resolver unavailable");
    }
    const result = JSON.parse(await boundedText(response, 65536));
    if (
      ![0, 3].includes(result.Status) ||
      result.TC !== false ||
      !Array.isArray(result.Question) ||
      result.Question.length !== 1 ||
      result.Question[0].type !== codes[config.dnsRecord] ||
      result.Question[0].name.toLowerCase().replace(/\.$/, "") !== url.searchParams.get("name") ||
      (result.Answer !== undefined && !Array.isArray(result.Answer))
    )
      throw new ExecutionError("DNS resolver unavailable");
    const records: string[] = [];
    for (const answer of result.Answer ?? []) {
      if (!Number.isInteger(answer.type) || typeof answer.data !== "string")
        throw new ExecutionError("Invalid DNS response");
      if (answer.type !== codes[config.dnsRecord] || result.Status === 3) continue;
      if (!validDnsExpected(config.dnsRecord, answer.data))
        throw new ExecutionError("Invalid DNS answer");
      records.push(config.dnsRecord === "TXT" ? txt(answer.data) : answer.data);
    }
    return {
      ...matchDns(config, records),
      latency: Math.max(0, performance.now() - started),
      observedAt: Date.now(),
    };
  } catch (error) {
    if (signal.aborted) throw new ExecutionError("DNS resolver timed out");
    if (error instanceof ExecutionError) throw error;
    throw new ExecutionError("DNS resolver unavailable");
  }
}
