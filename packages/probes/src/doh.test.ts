import { expect, it } from "vitest";
import { monitorInput, workerSupports } from "@ispeachy/contracts";
import { executeDoh } from "./doh";
import { ExecutionError } from "./index";

const input = { name: "DNS", type: "dns", dnsName: "Example.com.", resolver: "cloudflare-doh" };
const config = monitorInput.parse(input);
const packet = (type = 1) => ({ Status: 0, TC: false, Question: [{ name: "example.com", type }] });

it.each([
  ["A", 1, "192.0.2.1", "192.0.2.1"],
  ["AAAA", 28, "2001:db8::1", "2001:db8:0::1"],
  ["CNAME", 5, "Alias.example.com.", "alias.example.com"],
  ["NS", 2, "ns.example.com.", "NS.example.com"],
  ["MX", 15, "10 Mail.example.com.", "10 mail.example.com"],
  ["TXT", 16, '"one\\032" "Two"', "one Two"],
] as const)("matches %s using the fixed DoH endpoint", async (dnsRecord, type, data, expected) => {
  const job = monitorInput.parse({
    ...input,
    dnsRecord,
    expectedAnswers: [expected],
    dnsMatch: "exact",
  });
  const result = await executeDoh(job, async (url, init) => {
    expect(String(url)).toBe(
      `https://cloudflare-dns.com/dns-query?name=example.com&type=${dnsRecord}`,
    );
    expect(init?.redirect).toBe("manual");
    return Response.json({ ...packet(type), Answer: [{ type, data }] });
  });
  expect(result.ok).toBe(true);
});

it("distinguishes missing answers and mismatches from unavailable coverage", async () => {
  for (const body of [
    packet(),
    { ...packet(), Status: 3 },
    { ...packet(), Answer: [{ type: 1, data: "192.0.2.2" }] },
  ]) {
    expect(
      (
        await executeDoh({ ...config, expectedAnswers: ["192.0.2.1"] }, async () =>
          Response.json(body),
        )
      ).ok,
    ).toBe(false);
  }
  for (const body of [
    {},
    packet(5),
    { ...packet(), TC: true },
    { ...packet(), Status: 2 },
    { ...packet(), Answer: [{ type: 1, data: "invalid" }] },
    "x".repeat(65536),
  ]) {
    await expect(executeDoh(config, async () => Response.json(body))).rejects.toThrow(
      ExecutionError,
    );
  }
  await expect(
    executeDoh(config, async () => Response.redirect("https://example.com")),
  ).rejects.toThrow(ExecutionError);
});

it("fails closed for strict, legacy gateway, unknown mode and port-53 jobs", () => {
  expect(workerSupports(config, {})).toBe(true);
  expect(workerSupports(config, { EGRESS_MODE: "gateway" })).toBe(false);
  expect(workerSupports(config, { EGRESS_GATEWAY_URL: "https://example.com" })).toBe(false);
  expect(workerSupports(config, { EGRESS_MODE: "unknown" })).toBe(false);
  expect(workerSupports({ ...config, resolver: "1.1.1.1" }, {})).toBe(false);
});
