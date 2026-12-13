import { expect, it } from "vitest";
import { AgentClient, AgentError, serverOrigin } from "./client";

it("accepts only configured HTTPS origins or explicitly opted-in HTTP loopback", () => {
  expect(serverOrigin("https://app.example/")).toBe("https://app.example");
  expect(serverOrigin("http://127.0.0.1:3000", true)).toBe("http://127.0.0.1:3000");
  for (const value of [
    "http://app.example",
    "http://127.0.0.1:3000",
    "https://user:secret@app.example",
    "https://app.example/path",
    "https://app.example/?token=secret",
    "https://app.example/#secret",
  ])
    expect(() => serverOrigin(value)).toThrow();
  expect(() => serverOrigin("http://10.0.0.1", true)).toThrow();
});

it("never follows authenticated redirects or exposes response bodies in errors", async () => {
  const credential = "ac1_" + "a".repeat(64);
  let calls = 0;
  const client = new AgentClient("https://app.example", async (_url, init) => {
    calls++;
    expect(init?.redirect).toBe("error");
    expect(init?.cache).toBe("no-store");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${credential}`);
    return new Response("secret provider body", {
      status: 302,
      headers: { location: "https://evil.example" },
    });
  });
  try {
    await client.heartbeat(credential, new AbortController().signal);
    throw new Error("Expected failure");
  } catch (error) {
    expect(error).toBeInstanceOf(AgentError);
    expect(String(error)).not.toContain("secret");
  }
  expect(calls).toBe(1);
});

it("validates and bounds protocol responses and Retry-After", async () => {
  const signal = new AbortController().signal;
  const excessive = new AgentClient(
    "https://app.example",
    async () => new Response("x".repeat(393217)),
  );
  await expect(excessive.poll("credential", signal)).rejects.toMatchObject({
    kind: "protocol",
    fatal: true,
  });
  const malformed = new AgentClient("https://app.example", async () =>
    Response.json({ items: [], pollIntervalSeconds: 1, serverTime: Date.now() }),
  );
  await expect(malformed.poll("credential", signal)).rejects.toMatchObject({ kind: "protocol" });
  const rateLimited = new AgentClient(
    "https://app.example",
    async () => new Response("do not log", { status: 429, headers: { "retry-after": "999999" } }),
  );
  await expect(rateLimited.heartbeat("credential", signal)).rejects.toMatchObject({
    status: 429,
    retryAfterMs: 60000,
    fatal: false,
  });
  const revoked = new AgentClient(
    "https://app.example",
    async () => new Response(null, { status: 401 }),
  );
  await expect(revoked.heartbeat("credential", signal)).rejects.toMatchObject({
    status: 401,
    fatal: true,
  });
});
