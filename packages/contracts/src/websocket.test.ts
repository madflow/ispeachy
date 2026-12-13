import { expect, it } from "vitest";
import { monitorInput, observationSchema, summarizeWebSocket } from "./index";
import { validationIssues } from "./validation";
const base = { name: "Socket", type: "websocket", url: "wss://service.example/socket" };
it("defaults to handshake-only with optional explicitly enabled sending and arbitrary valid ports", () => {
  expect(monitorInput.parse(base)).toMatchObject({
    wsMode: "handshake",
    wsMatch: "equals",
    wsExpected: "",
  });
  expect(monitorInput.parse(base)).not.toHaveProperty("wsSend");
  for (const url of [
    "ws://service.example:12345/path?key=value",
    "wss://[2606:4700:4700::1111]:65535/",
    "ws://1.1.1.1:1/",
  ])
    expect(monitorInput.safeParse({ ...base, url }).success).toBe(true);
  expect(
    monitorInput.parse({ ...base, wsMode: "message", wsSend: "", wsExpected: "" }),
  ).toMatchObject({ wsSend: "", wsExpected: "" });
});
it.each([
  "https://service.example",
  "ftp://service.example",
  "wss://user:secret@service.example",
  "ws://service.example/#fragment",
  "ws://service.example/#",
  "ws://service.example:0",
  "ws://service.example:65536",
  "not a url",
])("rejects invalid WebSocket URLs without HTTP-only diagnostics: %s", (url) => {
  const parsed = monitorInput.safeParse({ ...base, url });
  expect(parsed.success).toBe(false);
  if (!parsed.success) {
    const issues = validationIssues(parsed.error);
    expect(issues).toEqual([
      { path: ["url"], message: "Enter a ws:// or wss:// URL without credentials or a fragment" },
    ]);
  }
});
it("bounds UTF-8 send/expected text without trimming, coercion or vacuous contains matches", () => {
  for (const field of ["wsSend", "wsExpected"]) {
    expect(
      monitorInput.safeParse({ ...base, wsMode: "message", [field]: "é".repeat(2048) }).success,
    ).toBe(true);
    const parsed = monitorInput.safeParse({
      ...base,
      wsMode: "message",
      [field]: "é".repeat(2049),
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success)
      expect(validationIssues(parsed.error)).toContainEqual({
        path: [field],
        message: "WebSocket text must be at most 4096 UTF-8 bytes",
      });
    expect(
      monitorInput.safeParse({ ...base, wsMode: "message", [field]: "x".repeat(4097) }).success,
    ).toBe(false);
  }
  expect(monitorInput.safeParse({ ...base, wsMode: "message", wsMatch: "contains" }).success).toBe(
    false,
  );
  expect(
    monitorInput.parse({ ...base, wsMode: "message", wsMatch: "contains", wsExpected: " \n" })
      .wsExpected,
  ).toBe(" \n");
});
it("rejects malformed Unicode rather than silently replacing sent/asserted text", () => {
  for (const text of ["\ud800", "\udc00", "prefix\ud800suffix"])
    expect(monitorInput.safeParse({ ...base, wsMode: "message", wsSend: text }).success).toBe(
      false,
    );
  expect(
    monitorInput.safeParse({ ...base, wsMode: "message", wsSend: "😀".repeat(1024) }).success,
  ).toBe(true);
  expect(
    monitorInput.safeParse({ ...base, wsMode: "message", wsExpected: "😀".repeat(1025) }).success,
  ).toBe(false);
});
it("rejects ignored HTTP/JSON settings and message configuration in handshake/other monitor types", () => {
  for (const extra of [
    { headers: { authorization: "secret" } },
    { body: "secret" },
    { keyword: "secret" },
    { method: "POST" },
    { invert: true },
    { statusMin: 101 },
    { statusMax: 599 },
    { wsMatch: "contains" },
    { jsonAssertions: [{ pointer: "", operator: "exists" }] },
    { wsSend: "" },
    { wsExpected: "secret" },
  ])
    expect(monitorInput.safeParse({ ...base, ...extra }).success).toBe(false);
  expect(
    monitorInput.safeParse({ name: "HTTP", url: "https://service.example", wsMode: "message" })
      .success,
  ).toBe(false);
  expect(
    monitorInput.safeParse({ name: "HTTP", url: "https://service.example", wsSend: "" }).success,
  ).toBe(false);
});
it("validates bounded structured outcomes and derives policy independently of executor messages", () => {
  expect(
    observationSchema.parse({
      ok: true,
      latency: 1,
      message: "ignored",
      observedAt: Date.now(),
      websocket: { state: "matched" },
    }).websocket,
  ).toEqual({ state: "matched" });
  expect(
    observationSchema.safeParse({
      ok: true,
      latency: 1,
      message: "ignored",
      observedAt: Date.now(),
      websocket: { state: "matched", text: "secret" },
    }).success,
  ).toBe(false);
  expect(summarizeWebSocket({ state: "matched" }, { wsMode: "message" })).toEqual({
    ok: true,
    message: "WebSocket message matched",
  });
  expect(summarizeWebSocket({ state: "mismatch" }, { wsMode: "message" })?.ok).toBe(false);
  expect(summarizeWebSocket({ state: "connected" }, { wsMode: "message" })).toBeNull();
  expect(summarizeWebSocket({ state: "matched" }, { wsMode: "handshake" })).toBeNull();
});
