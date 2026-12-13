import { expect, it } from "vitest";
import { monitorInput, monitorMutationInput } from "./index";
const input = {
  name: "DNS",
  type: "dns",
  dnsName: "_acme-challenge.example.com.",
  dnsRecord: "TXT",
  resolver: "1.1.1.1",
};
it("validates DNS questions/resolver literals and separates executor metadata", () => {
  expect(monitorInput.parse(input)).toMatchObject({
    ...input,
    expectedAnswers: [],
    dnsMatch: "contains",
  });
  expect(monitorInput.safeParse({ ...input, dnsName: undefined }).success).toBe(false);
  for (const dnsName of [
    "https://example.com",
    "example.com:53",
    "127.0.0.1",
    "example..com",
    "x".repeat(64) + ".example",
    "user@example.com",
    "bücher.example",
  ])
    expect(monitorInput.safeParse({ ...input, dnsName }).success).toBe(false);
  for (const resolver of ["dns.example", "https://1.1.1.1", "1.1.1.1:53", "[::1]:53", "garbage"])
    expect(monitorInput.safeParse({ ...input, resolver }).success).toBe(false);
  const mutation = monitorMutationInput.parse({ ...input, agentId: crypto.randomUUID() });
  expect(monitorInput.parse(mutation)).not.toHaveProperty("agentId");
});
it.each([
  { dnsRecord: "A", expectedAnswers: ["not-an-ip"] },
  { dnsRecord: "AAAA", expectedAnswers: ["1.1.1.1"] },
  { dnsRecord: "MX", expectedAnswers: ["mail.example"] },
  { dnsRecord: "MX", expectedAnswers: ["65536 mail.example"] },
  { dnsRecord: "NS", expectedAnswers: ["https://ns.example"] },
  { dnsRecord: "TXT", expectedAnswers: ["x".repeat(1025)] },
])("rejects invalid expected answers for $dnsRecord", (overrides) => {
  expect(monitorInput.safeParse({ ...input, ...overrides }).success).toBe(false);
});
it("bounds answer assertions and rejects unsupported record types/HTTP inversion", () => {
  expect(monitorInput.safeParse({ ...input, expectedAnswers: Array(21).fill("x") }).success).toBe(
    false,
  );
  expect(monitorInput.safeParse({ ...input, dnsRecord: "ANY" }).success).toBe(false);
  expect(monitorInput.safeParse({ ...input, invert: true }).success).toBe(false);
  expect(
    monitorInput.parse({ ...input, expectedAnswers: [" mixed Case ", ""] }).expectedAnswers,
  ).toEqual([" mixed Case ", ""]);
});
