import { expect, it } from "vitest";
import { monitorInput, observationSchema, summarizeTls } from "./index";
const day = 86400000,
  now = Date.now();
const config = { name: "TLS", type: "tls", host: "service.example", port: 443 };
it("requires host/port and validates bounded, ordered integer expiry thresholds", () => {
  expect(monitorInput.parse(config)).toMatchObject({ tlsWarnDays: 30, tlsFailDays: 7 });
  for (const overrides of [
    { host: undefined },
    { port: undefined },
    { host: "https://service.example" },
    { port: 0 },
    { port: 65536 },
    { tlsWarnDays: 6, tlsFailDays: 7 },
    { tlsWarnDays: 3651 },
    { tlsFailDays: -1 },
    { tlsWarnDays: 7.5 },
    { invert: true },
  ])
    expect(monitorInput.safeParse({ ...config, ...overrides }).success).toBe(false);
  expect(monitorInput.safeParse({ ...config, tlsWarnDays: 0, tlsFailDays: 0 }).success).toBe(true);
});
it.each([
  [31 * day, true, "TLS certificate valid"],
  [30 * day, true, "TLS expiry warning"],
  [7 * day + 1, true, "TLS expiry warning"],
  [7 * day, false, "TLS expiry threshold reached"],
  [day, false, "TLS expiry threshold reached"],
  [0, false, "TLS certificate expired"],
  [-day, false, "TLS certificate expired"],
] as const)(
  "classifies %s remaining milliseconds at exact thresholds",
  (remaining, ok, message) => {
    expect(
      summarizeTls(
        { state: "verified", validFrom: now - 100 * day, validUntil: now + remaining },
        monitorInput.parse(config),
        now,
      ),
    ).toMatchObject({ ok, message: expect.stringContaining(message) });
  },
);
it("rejects future validity and invalid/unbounded agent certificate metadata", () => {
  expect(
    summarizeTls(
      { state: "verified", validFrom: now + day, validUntil: now + 40 * day },
      monitorInput.parse(config),
      now,
    ).ok,
  ).toBe(false);
  for (const tls of [
    { state: "unknown" },
    { state: "verified" },
    { state: "verified", validFrom: 1000, validUntil: 999 },
    { state: "verified", validFrom: now, validUntil: Infinity },
  ])
    expect(
      observationSchema.safeParse({ ok: true, latency: 1, observedAt: now, message: "OK", tls })
        .success,
    ).toBe(false);
});
