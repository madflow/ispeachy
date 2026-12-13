import { expect, it } from "vitest";
import { monitorInput, observationSchema } from "./index";
import { icmpResultSchema, summarizeIcmp } from "./icmp";
it("accepts host-only ICMP without a port", () => {
  expect(monitorInput.parse({ name: "Ping", type: "icmp", host: "example.com" }).type).toBe("icmp");
  expect(
    monitorInput.parse({ name: "Ping", type: "icmp", host: "2606:4700:4700::1111" }).host,
  ).toBeTruthy();
});
it.each([
  { host: undefined },
  { host: "https://secret@example.com" },
  { port: 53 },
  { invert: true },
  { headers: { Authorization: "secret" } },
  { url: "https://example.com" },
  { statusMin: 201 },
  { jsonAssertions: [{ pointer: "", operator: "exists" }] },
])("rejects unsupported ICMP settings: %j", (changes) => {
  expect(
    monitorInput.safeParse({ name: "Ping", type: "icmp", host: "example.com", ...changes }).success,
  ).toBe(false);
});
it("validates structured states and recomputes safe outcomes", () => {
  expect(
    summarizeIcmp(icmpResultSchema.parse({ state: "reply", roundTripMs: 0.001 })),
  ).toMatchObject({ ok: true, latency: 0.001 });
  expect(summarizeIcmp({ state: "no-reply", roundTripMs: null })).toMatchObject({
    ok: false,
    latency: null,
  });
  for (const result of [
    { state: "reply", roundTripMs: null },
    { state: "no-reply", roundTripMs: 1 },
    { state: "reply", roundTripMs: Infinity },
    { state: "reply", roundTripMs: 10001 },
    { state: "reply", roundTripMs: 1, raw: "secret" },
  ])
    expect(icmpResultSchema.safeParse(result).success).toBe(false);
  expect(
    observationSchema.safeParse({
      ok: true,
      latency: 1,
      message: "OK",
      observedAt: 1,
      icmp: { state: "reply", roundTripMs: 1 },
    }).success,
  ).toBe(true);
});
