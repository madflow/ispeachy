import { expect, it, vi } from "vitest";
import { monitorInput, type JsonAssertion } from "@ispeachy/contracts";
import { checkJsonAssertions } from "./http-json";
import { executeHttp } from "./index";
const match = (
  text: string,
  pointer: string,
  operator: JsonAssertion["operator"] = "exists",
  value: string | number | boolean | null = "ok",
) =>
  checkJsonAssertions(text, [
    {
      pointer,
      operator,
      ...(["equals", "notEquals"].includes(operator) ? { value } : {}),
    } as JsonAssertion,
  ]);
it("selects nested objects, canonical array indexes, escaped keys, empty keys and the root", () => {
  const text = JSON.stringify({
    rows: [{ healthy: true }],
    "a/b": { "~key": null },
    "": { "": 42 },
    "a.b": "ok",
    "~1": "literal",
  });
  for (const [pointer, value] of [
    ["/rows/0/healthy", true],
    ["/a~1b/~0key", null],
    ["//", 42],
    ["/a.b", "ok"],
    ["/~01", "literal"],
  ] as const)
    expect(match(text, pointer, "equals", value)).toBe("match");
  expect(match("null", "", "equals", null)).toBe("match");
  expect(match('"ok"', "", "equals", "ok")).toBe("match");
  for (const pointer of [
    "/rows/01",
    "/rows/-",
    "/rows/length",
    "/rows/1",
    "/rows/0/healthy/x",
    "/a~1b/~0key/x",
  ])
    expect(match(text, pointer)).toBe("mismatch");
});
it("distinguishes null, false, zero, empty string and missing; comparison never coerces types", () => {
  const text = '{"empty":"","nil":null,"no":false,"zero":0,"number":42,"string":"42"}';
  for (const pointer of ["/empty", "/nil", "/no", "/zero"])
    expect(match(text, pointer)).toBe("match");
  expect(match(text, "/missing", "notExists")).toBe("match");
  expect(match(text, "/missing", "notEquals", null)).toBe("mismatch");
  expect(match(text, "/nil", "notExists")).toBe("mismatch");
  expect(match(text, "/number", "equals", "42")).toBe("mismatch");
  expect(match(text, "/string", "notEquals", 42)).toBe("match");
});
it("never traverses prototypes or evaluates expressions; own prototype-like JSON keys are data", () => {
  for (const pointer of ["/toString", "/constructor", "/__proto__/polluted"])
    expect(match("{}", pointer)).toBe("mismatch");
  expect(
    match(
      '{"__proto__":{"polluted":true},"constructor":"ok"}',
      "/__proto__/polluted",
      "equals",
      true,
    ),
  ).toBe("match");
  expect(match('{"constructor":"ok"}', "/constructor", "equals", "ok")).toBe("match");
  expect(match("{}", "/process.exit()")).toBe("mismatch");
  expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
});
it.each([
  "",
  "<html>secret target body</html>",
  '{"secret":',
  "undefined",
  "NaN",
  "1e400",
  '{"other":1e400}',
])("fails malformed/nonfinite JSON without echoing content: %s", (text) => {
  expect(match(text, "")).toBe("invalid");
});
it("bounds bytes, depth and total values before evaluating assertions", () => {
  expect(match(JSON.stringify("x".repeat(65534)), "")).toBe("match");
  expect(match(JSON.stringify("x".repeat(65535)), "")).toBe("limit");
  expect(match(JSON.stringify("☃".repeat(22000)), "")).toBe("limit");
  expect(match("[".repeat(32) + "0" + "]".repeat(32), "")).toBe("match");
  expect(match("[".repeat(33) + "0" + "]".repeat(33), "")).toBe("limit");
  expect(match(JSON.stringify(Array(4095).fill(null)), "")).toBe("match");
  expect(match(JSON.stringify(Array(4096).fill(null)), "")).toBe("limit");
  expect(match(JSON.stringify({ text: '["quoted \\" text" {'.repeat(100) }), "/text")).toBe(
    "match",
  );
});
const config = (extra = {}) =>
  monitorInput.parse({
    name: "JSON",
    type: "http-json",
    url: "https://example.com",
    jsonAssertions: [{ pointer: "/status", operator: "equals", value: "ok" }],
    ...extra,
  });
it("ANDs status, keyword and every JSON assertion, accepting JSON independent of Content-Type", async () => {
  const fetcher = async () =>
    new Response('{"status":"ok","ready":true}', { headers: { "content-type": "text/plain" } });
  expect(
    (
      await executeHttp(
        config({
          keyword: "ready",
          jsonAssertions: [
            { pointer: "/status", operator: "equals", value: "ok" },
            { pointer: "/ready", operator: "equals", value: true },
          ],
        }),
        { dns: false, fetcher },
      )
    ).ok,
  ).toBe(true);
  for (const extra of [
    { keyword: "absent" },
    { statusMin: 201 },
    { jsonAssertions: [{ pointer: "/ready", operator: "equals", value: "true" }] },
  ])
    expect((await executeHttp(config(extra), { dns: false, fetcher })).ok).toBe(false);
});
it("makes invalid/mismatched JSON a target observation, while budget violations remain infrastructure-only", async () => {
  for (const text of ['{"status":"secret"}', "<secret>"]) {
    const result = await executeHttp(config(), {
      dns: false,
      fetcher: async () => new Response(text),
    });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("secret");
  }
  for (const text of [
    JSON.stringify("x".repeat(65536)),
    "[".repeat(33) + "0" + "]".repeat(33),
    JSON.stringify(Array(4096).fill(0)),
  ])
    await expect(
      executeHttp(config(), { dns: false, fetcher: async () => new Response(text) }),
    ).rejects.toThrow(/limit/);
  // Even a caller bypassing the config contract cannot turn an invalid document into UP.
  expect(
    (
      await executeHttp(
        { ...config(), invert: true },
        { dns: false, fetcher: async () => new Response("not JSON") },
      )
    ).ok,
  ).toBe(false);
});
it("cancels oversized streams and preserves ordinary HTTP behavior without JSON parsing", async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(65537));
    },
    cancel,
  });
  await expect(
    executeHttp(config(), { dns: false, fetcher: async () => new Response(stream) }),
  ).rejects.toThrow("size limit");
  expect(cancel).toHaveBeenCalled();
  const plain = monitorInput.parse({
    name: "Plain",
    url: "https://example.com",
    keyword: "healthy",
  });
  expect(
    (
      await executeHttp(plain, {
        dns: false,
        fetcher: async () => new Response("healthy non-JSON"),
      })
    ).ok,
  ).toBe(true);
});
it.each(["EMFILE", "ENFILE", "ENOMEM", "ENOBUFS", "EADDRNOTAVAIL"])(
  "keeps local resource error %s infrastructure-only",
  async (code) => {
    await expect(
      executeHttp(config(), {
        dns: false,
        fetcher: async () => {
          throw Object.assign(new Error("raw local error"), { code });
        },
      }),
    ).rejects.toThrow("HTTP execution unavailable");
  },
);
it("keeps redirect screening, credential stripping and caller cancellation for JSON monitors", async () => {
  const calls: RequestInit[] = [];
  expect(
    (
      await executeHttp(config({ headers: { authorization: "secret" } }), {
        dns: false,
        fetcher: async (_url, init) => {
          calls.push(init!);
          return calls.length === 1
            ? new Response(null, { status: 302, headers: { location: "https://other.example" } })
            : new Response('{"status":"ok"}');
        },
      })
    ).ok,
  ).toBe(true);
  expect(new Headers(calls[1].headers).has("authorization")).toBe(false);
  await expect(
    executeHttp(config(), {
      dns: false,
      fetcher: async () =>
        new Response(null, { status: 302, headers: { location: "http://127.0.0.1" } }),
    }),
  ).rejects.toThrow("Reserved");
  await expect(executeHttp(config(), { dns: false, signal: AbortSignal.abort() })).rejects.toThrow(
    "cancelled",
  );
});
