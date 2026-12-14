import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  monitorInput,
  channelInput,
  maintenanceInput,
  pageInput,
  agentCreateInput,
  validationIssues,
} from "./index";

it("bounds incident thresholds and confirmation intervals", () => {
  const input = { name: "Test", url: "https://example.com" };
  expect(monitorInput.parse(input)).toMatchObject({ failureThreshold: 2, recoveryThreshold: 1 });
  for (const invalid of [
    { failureThreshold: 0 },
    { recoveryThreshold: 11 },
    { failureThreshold: 1.5 },
    { retryInterval: 59 },
    { retryInterval: 120 },
  ])
    expect(monitorInput.safeParse({ ...input, ...invalid }).success).toBe(false);
});

function details(schema: z.ZodType, input: unknown) {
  const result = schema.safeParse(input);
  if (result.success) throw new Error("Expected invalid input");
  return validationIssues(result.error);
}
const base = { name: "Example", url: "https://example.com" };
describe("safe actionable validation", () => {
  it.each([
    [
      { type: "tls", host: "https://good.badssl.com", port: 443 },
      "host",
      "Enter a hostname or IP address without a URL, port or credentials",
    ],
    [
      { type: "tls", host: "good.badssl.com", port: 443, tlsWarnDays: 3, tlsFailDays: 7 },
      "tlsWarnDays",
      "Warning threshold must be at least the failure threshold",
    ],
    [{ type: "tcp", host: "example.com", port: 0 }, "port", "Enter 1 or more."],
    [{ type: "tcp", host: "example.com", port: 65536 }, "port", "Enter 65535 or less."],
    [{ timeout: 1.5 }, "timeout", "Enter a whole number."],
    [{ interval: 20 }, "interval", "Enter 60 or more."],
    [
      { statusMin: 500, statusMax: 200 },
      "statusMax",
      "Minimum status must not exceed maximum status",
    ],
    [{ name: "x".repeat(121) }, "name", "Use 120 characters or fewer."],
    [
      { url: "not-a-url-secret" },
      "url",
      "Enter a complete URL beginning with http:// or https://.",
    ],
    [{ url: "ftp://secret.example" }, "url", "Only HTTP(S) is supported"],
    [
      { type: "dns", dnsName: "https://secret.example" },
      "dnsName",
      "Enter an ASCII DNS name (or punycode), not an IP, URL, port or credentials",
    ],
    [
      { type: "dns", dnsName: "example.com", resolver: "https://1.1.1.1/secret" },
      "resolver",
      "Enter a resolver IP address without a URL or port.",
    ],
    [
      { type: "http-json", jsonAssertions: [{ pointer: "not-a-pointer", operator: "exists" }] },
      "jsonAssertions",
      "Use a JSON Pointer such as /status or /items/0/healthy (empty selects the root)",
    ],
    [
      {
        type: "http-json",
        jsonAssertions: [{ pointer: "/secret", operator: "equals", value: {} }],
      },
      "jsonAssertions",
      "Enter a quoted string, number, boolean or null as the expected JSON value.",
    ],
  ])("maps field diagnostics without values (%j)", (input, field, message) => {
    expect(details(monitorInput, { ...base, ...input })).toContainEqual(
      expect.objectContaining({ path: expect.arrayContaining([field]), message }),
    );
  });
  it("retains safe assertion and answer indexes but hides header property names", () => {
    expect(
      details(monitorInput, {
        ...base,
        type: "http-json",
        jsonAssertions: [{ pointer: "bad", operator: "exists" }],
      })[0]?.path,
    ).toEqual(["jsonAssertions", 0, "pointer"]);
    expect(
      details(monitorInput, {
        ...base,
        type: "dns",
        dnsName: "example.com",
        expectedAnswers: ["answer-secret"],
      }),
    ).toContainEqual({
      path: ["expectedAnswers", 0],
      message: "Invalid expected answer for the selected DNS record type",
    });
    const result = details(monitorInput, {
      ...base,
      headers: { ["private-header-key".repeat(12)]: "private-header-value".repeat(300) },
    });
    expect(result.every((issue) => JSON.stringify(issue.path) === '["headers"]')).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/private-header/);
  });
  it("never forwards unknown custom messages, record keys, invalid enums or strict-object keys", () => {
    const error = new z.ZodError([
      { code: "custom", path: ["headers", "path-secret"], message: "custom-secret" },
      { code: "custom", path: ["unknown-secret"], message: "another-secret" },
    ]);
    expect(validationIssues(error)).toEqual([
      { path: ["headers"], message: "Enter a valid value for this field." },
      { path: [], message: "Enter a valid value for this field." },
    ]);
    for (const result of [
      details(agentCreateInput, { name: "Agent", "key-secret": "value-secret" }),
      details(monitorInput, { ...base, method: "enum-secret" }),
    ])
      expect(JSON.stringify(result)).not.toContain("secret");
  });
  it("distinguishes invalid assertion operators from scalar errors", () => {
    expect(
      details(monitorInput, {
        ...base,
        type: "http-json",
        jsonAssertions: [{ pointer: "/status", operator: "operator-secret" }],
      }),
    ).toEqual([
      {
        path: ["jsonAssertions", 0, "operator"],
        message: "Choose one of the available JSON assertion operators.",
      },
    ]);
  });
  it("bounds and deduplicates returned issues", () => {
    const repeated = new z.ZodError(
      Array.from({ length: 100 }, () => ({
        code: "custom" as const,
        path: ["headers", crypto.randomUUID()],
        message: "secret",
      })),
    );
    expect(validationIssues(repeated)).toHaveLength(1);
    const many = new z.ZodError(
      Array.from({ length: 100 }, (_, index) => ({
        code: "custom" as const,
        path: ["monitorIds", index],
        message: "secret",
      })),
    );
    expect(validationIssues(many)).toHaveLength(20);
  });
  it("locates missing provider credentials and endpoint URLs", () => {
    expect(details(channelInput, { name: "Telegram", type: "telegram" })).toEqual([
      { path: ["token"], message: "Enter a Telegram bot token" },
      { path: ["chatId"], message: "Enter a Telegram chat ID" },
    ]);
    expect(details(channelInput, { name: "Webhook", type: "webhook" })).toEqual([
      { path: ["url"], message: "Enter a provider endpoint URL" },
    ]);
    expect(
      details(channelInput, { name: "Webhook", type: "webhook", url: "bad-url-secret" }),
    ).toEqual([
      { path: ["url"], message: "Enter a complete URL beginning with http:// or https://." },
    ]);
  });
  it("locates slug and maintenance ordering errors", () => {
    expect(details(pageInput, { title: "Page", slug: "secret/slash", monitorIds: [] })[0]).toEqual({
      path: ["slug"],
      message: "Use lowercase letters, numbers and single hyphens, e.g. my-services.",
    });
    const input = { title: "Window", startsAt: 10, endsAt: 9, monitorIds: [crypto.randomUUID()] };
    expect(details(maintenanceInput, input)).toEqual([
      {
        path: ["endsAt"],
        message: "End time must be after start time and no more than 31 days later",
      },
    ]);
    expect(details(maintenanceInput, { ...input, startsAt: null })[0]).toEqual({
      path: ["startsAt"],
      message: "Enter a valid date and time.",
    });
  });
});
