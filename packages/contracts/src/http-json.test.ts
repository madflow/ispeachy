import { expect, it } from "vitest";
import { monitorInput, agentEnrollmentInput } from "./index";
const input = {
  name: "JSON",
  type: "http-json",
  url: "https://example.com",
  jsonAssertions: [{ pointer: "/status", operator: "equals", value: "ok" }],
};
it("requires a dedicated HTTP JSON type, URL and nonempty bounded assertion list", () => {
  expect(monitorInput.parse(input).jsonAssertions).toEqual(input.jsonAssertions);
  for (const overrides of [
    { url: undefined },
    { jsonAssertions: [] },
    { jsonAssertions: Array(11).fill(input.jsonAssertions[0]) },
    { invert: true },
    { type: "http" },
    { type: "tcp", host: "1.1.1.1", port: 443 },
  ])
    expect(monitorInput.safeParse({ ...input, ...overrides }).success).toBe(false);
  expect(monitorInput.parse({ name: "Plain", url: "https://example.com" }).jsonAssertions).toEqual(
    [],
  );
});
it.each(["", "/", "/a~1b/~0c/0", "/__proto__/constructor", "/a.b", "/☃", "/~01"])(
  "accepts literal RFC 6901 pointer %s",
  (pointer) => {
    expect(
      monitorInput.safeParse({ ...input, jsonAssertions: [{ pointer, operator: "exists" }] })
        .success,
    ).toBe(true);
  },
);
it.each([
  "$.status",
  "#/status",
  "status",
  "/bad~2",
  "/bad~",
  "/a".repeat(33),
  "/" + "x".repeat(512),
])("rejects invalid/oversized pointer %s", (pointer) => {
  expect(
    monitorInput.safeParse({ ...input, jsonAssertions: [{ pointer, operator: "exists" }] }).success,
  ).toBe(false);
});
it.each([
  { operator: "equals" },
  { operator: "notEquals", value: {} },
  { operator: "equals", value: [] },
  { operator: "equals", value: Infinity },
  { operator: "equals", value: "x".repeat(1025) },
  { operator: "exists", value: "unexpected" },
  { operator: "notExists", extra: true },
  { operator: "eval", value: "process.exit()" },
])("rejects malformed assertion $operator", (assertion) => {
  expect(
    monitorInput.safeParse({ ...input, jsonAssertions: [{ pointer: "", ...assertion }] }).success,
  ).toBe(false);
});
it("requires explicit http-json advertisement, while old HTTP capabilities remain valid", () => {
  const metadata = { token: "ae1_" + "a".repeat(64), protocolVersion: 1, version: "test" };
  expect(
    agentEnrollmentInput.parse({ ...metadata, capabilities: ["http"] }).capabilities,
  ).not.toContain("http-json");
  expect(
    agentEnrollmentInput.parse({ ...metadata, capabilities: ["http", "http-json"] }).capabilities,
  ).toContain("http-json");
});
