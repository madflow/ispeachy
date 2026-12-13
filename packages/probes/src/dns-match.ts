import type { MonitorInput } from "@ispeachy/contracts";
import ipaddr from "ipaddr.js";
import { ExecutionError } from "./index";

function normalized(record: MonitorInput["dnsRecord"], value: string) {
  if (record === "TXT") return value;
  if (record === "A" || record === "AAAA") return ipaddr.parse(value.trim()).toString();
  if (record === "MX") {
    const [priority, ...host] = value.trim().split(/\s+/);
    return `${Number(priority)} ${host.join(" ").toLowerCase().replace(/\.$/, "")}`;
  }
  return value.trim().toLowerCase().replace(/\.$/, "");
}

export function matchDns(config: MonitorInput, records: string[]) {
  const encoder = new TextEncoder();
  if (
    records.length > 64 ||
    records.reduce((bytes, r) => bytes + encoder.encode(r).length, 0) > 16384
  )
    throw new ExecutionError("DNS response exceeds size limit");
  if (!records.length) return { ok: false, message: "DNS record not found" };
  const actual = new Set(records.map((r) => normalized(config.dnsRecord, r)));
  const expected = new Set(config.expectedAnswers.map((r) => normalized(config.dnsRecord, r)));
  const ok =
    [...expected].every((r) => actual.has(r)) &&
    (!expected.size || config.dnsMatch !== "exact" || actual.size === expected.size);
  return { ok, message: ok ? "DNS assertion passed" : "DNS answer assertion failed" };
}
