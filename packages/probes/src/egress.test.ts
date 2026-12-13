import { afterEach, expect, it, vi } from "vitest";
import { cloudflareFetch } from "./egress";
import { executeHttp } from "./index";
import { monitorInput } from "../../contracts/src/index";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function nativeNetwork(
  target: (url: string, init?: RequestInit) => Response | Promise<Response> = () =>
    new Response("healthy"),
) {
  const mocked = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://cloudflare-dns.com/dns-query"))
      return Response.json({
        Status: 0,
        Answer: url.includes("type=AAAA") ? [] : [{ type: 1, data: "93.184.216.34" }],
      });
    return target(url, init);
  });
  vi.stubGlobal("fetch", mocked);
  return mocked;
}
it("applies JSON assertions after strict gateway transport without forwarding assertion values", async () => {
  const mocked = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    Response.json({ status: 200, headers: {}, body: '{"status":"ok"}' }),
  );
  vi.stubGlobal("fetch", mocked);
  const config = monitorInput.parse({
    name: "JSON",
    type: "http-json",
    url: "https://example.com",
    jsonAssertions: [{ pointer: "/status", operator: "equals", value: "ok" }],
  });
  const fetcher = cloudflareFetch({
    mode: "gateway",
    url: "https://gateway.example",
    token: "secret",
  });
  expect((await executeHttp(config, { dns: false, fetcher })).ok).toBe(true);
  expect(
    (
      await executeHttp(
        { ...config, jsonAssertions: [{ pointer: "/status", operator: "equals", value: "bad" }] },
        { dns: false, fetcher },
      )
    ).ok,
  ).toBe(false);
  expect(mocked).toHaveBeenCalledTimes(2);
  for (const call of mocked.mock.calls)
    expect(JSON.parse(String(call[1]?.body))).not.toHaveProperty("jsonAssertions");
});
it("checks public hostnames natively by default, with screening and no cache", async () => {
  const mocked = nativeNetwork();
  const config = monitorInput.parse({ name: "Test", url: "https://example.com" });
  const result = await executeHttp(config, { dns: false, fetcher: cloudflareFetch({}) });
  expect(result.ok).toBe(true);
  expect(mocked).toHaveBeenCalledTimes(3);
  expect(mocked.mock.calls[2][1]).toMatchObject({ redirect: "manual", cache: "no-store" });
});
it("excludes DNS screening on every redirect, but includes target and body time", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  let policyMs = 0,
    requests = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("dns-query")) {
      vi.setSystemTime(Date.now() + 500);
      return Response.json({
        Status: 0,
        Answer: url.includes("type=AAAA") ? [] : [{ type: 1, data: "93.184.216.34" }],
      });
    }
    vi.setSystemTime(Date.now() + 35);
    if (++requests === 1)
      return new Response(null, {
        status: 302,
        headers: { location: "https://other.example.com" },
      });
    return new Response(
      new ReadableStream({
        pull(controller) {
          vi.setSystemTime(Date.now() + 20);
          controller.enqueue(new TextEncoder().encode("healthy"));
          controller.close();
        },
      }),
    );
  });
  const config = monitorInput.parse({ name: "Test", url: "https://example.com" });
  const result = await executeHttp(config, {
    dns: false,
    fetcher: cloudflareFetch({
      onPolicyDuration: (ms) => {
        policyMs += ms;
      },
    }),
    policyDurationMs: () => policyMs,
  });
  expect(result).toMatchObject({
    ok: true,
    latency: 90,
    timing: { totalMs: 2090, policyMs: 2000 },
  });
});
it("excludes screening from failed target connection latency too", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  let policyMs = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("dns-query")) {
      vi.setSystemTime(Date.now() + 500);
      return Response.json({
        Status: 0,
        Answer: url.includes("type=AAAA") ? [] : [{ type: 1, data: "93.184.216.34" }],
      });
    }
    vi.setSystemTime(Date.now() + 50);
    throw new Error("connection failed");
  });
  const result = await executeHttp(
    monitorInput.parse({ name: "Test", url: "https://example.com" }),
    {
      dns: false,
      fetcher: cloudflareFetch({
        onPolicyDuration: (ms) => {
          policyMs += ms;
        },
      }),
      policyDurationMs: () => policyMs,
    },
  );
  expect(result).toMatchObject({
    ok: false,
    latency: 50,
    timing: { totalMs: 1050, policyMs: 1000 },
  });
});
it("also excludes explicit executor DNS preflight without a native wrapper", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("dns-query")) {
      vi.setSystemTime(Date.now() + 500);
      return Response.json({
        Status: 0,
        Answer: url.includes("type=AAAA") ? [] : [{ type: 1, data: "93.184.216.34" }],
      });
    }
    vi.setSystemTime(Date.now() + 40);
    return new Response("healthy");
  });
  const result = await executeHttp(
    monitorInput.parse({ name: "Test", url: "https://example.com" }),
  );
  expect(result).toMatchObject({
    ok: true,
    latency: 40,
    timing: { totalMs: 1040, policyMs: 1000 },
  });
});
it("fails closed in explicit gateway mode without a gateway", async () => {
  const mocked = nativeNetwork();
  await expect(cloudflareFetch({ mode: "gateway" })("https://example.com")).rejects.toThrow(
    "Gateway egress requires",
  );
  expect(mocked).not.toHaveBeenCalled();
});
it("rejects invalid modes and conflicting native gateway settings", async () => {
  await expect(cloudflareFetch({ mode: "typo" })("https://example.com")).rejects.toThrow();
  await expect(
    cloudflareFetch({ mode: "native", url: "https://gateway.example.com/fetch" })(
      "https://example.com",
    ),
  ).rejects.toThrow("Native egress");
});
it("blocks private literals without making any network request", async () => {
  const mocked = nativeNetwork();
  for (const url of ["http://127.1", "http://169.254.169.254", "http://[::1]"])
    await expect(cloudflareFetch({})(url)).rejects.toThrow();
  expect(mocked).not.toHaveBeenCalled();
});
it("blocks private DNS answers including IPv6 before target fetch", async () => {
  for (const ipv6 of [false, true]) {
    const mocked = vi.fn(async (input: RequestInfo | URL) =>
      Response.json({
        Status: 0,
        Answer: String(input).includes("type=AAAA")
          ? [{ type: 28, data: "::1" }]
          : [{ type: 1, data: ipv6 ? "93.184.216.34" : "10.0.0.1" }],
      }),
    );
    vi.stubGlobal("fetch", mocked);
    await expect(cloudflareFetch({})("https://example.com")).rejects.toThrow("Reserved");
    expect(mocked.mock.calls.every(([url]) => String(url).includes("dns-query"))).toBe(true);
  }
});
it("screens each redirect and strips credentials across origins", async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  const mocked = nativeNetwork((url, init) => {
    requests.push({ url, init });
    return requests.length === 1
      ? new Response(null, { status: 302, headers: { location: "https://other.example.com" } })
      : new Response("healthy");
  });
  const config = monitorInput.parse({
    name: "Test",
    url: "https://example.com",
    headers: { authorization: "secret" },
  });
  expect((await executeHttp(config, { dns: false, fetcher: cloudflareFetch({}) })).ok).toBe(true);
  expect(mocked).toHaveBeenCalledTimes(6);
  expect(new Headers(requests[1].init?.headers).has("authorization")).toBe(false);
});
it("does not follow a native redirect to a private address", async () => {
  const mocked = nativeNetwork(
    () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1" } }),
  );
  const config = monitorInput.parse({ name: "Test", url: "https://example.com" });
  await expect(executeHttp(config, { dns: false, fetcher: cloudflareFetch({}) })).rejects.toThrow();
  expect(mocked).toHaveBeenCalledTimes(3);
});
it("reports resolver outages as execution failures, not target downtime", async () => {
  vi.stubGlobal("fetch", async () => {
    throw new Error("secret-bearing resolver error");
  });
  const config = monitorInput.parse({ name: "Test", url: "https://example.com" });
  await expect(executeHttp(config, { dns: false, fetcher: cloudflareFetch({}) })).rejects.toThrow(
    "DNS policy lookup unavailable",
  );
});
it("keeps target connection failures as failed observations", async () => {
  nativeNetwork(() => {
    throw new Error("connection refused");
  });
  const config = monitorInput.parse({ name: "Test", url: "https://example.com" });
  expect((await executeHttp(config, { dns: false, fetcher: cloudflareFetch({}) })).message).toBe(
    "Connection failed",
  );
});
it("bounds native response consumption", async () => {
  nativeNetwork(() => new Response("x".repeat(262145)));
  const config = monitorInput.parse({ name: "Test", url: "https://example.com" });
  await expect(executeHttp(config, { dns: false, fetcher: cloudflareFetch({}) })).rejects.toThrow(
    "Response exceeds size limit",
  );
});
it("aborts native target requests at the monitor timeout", async () => {
  vi.useFakeTimers();
  nativeNetwork(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
  );
  const config = monitorInput.parse({ name: "Test", url: "https://example.com", timeout: 1 });
  const result = executeHttp(config, { dns: false, fetcher: cloudflareFetch({}) });
  await vi.advanceTimersByTimeAsync(1000);
  expect(await result).toMatchObject({ ok: false, message: "Request timed out" });
});
it("treats gateway network failure as stale execution, not target downtime", async () => {
  vi.stubGlobal("fetch", async () => {
    throw new Error("Gateway offline");
  });
  const config = monitorInput.parse({ name: "Test", url: "https://example.com" });
  await expect(
    executeHttp(config, {
      dns: false,
      fetcher: cloudflareFetch({ url: "https://gateway.example.com/fetch", token: "secret" }),
    }),
  ).rejects.toThrow("gateway unavailable");
});
it("treats an explicit target connection error as a failed observation", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ error: "connection" }));
  const config = monitorInput.parse({ name: "Test", url: "https://example.com" });
  const result = await executeHttp(config, {
    dns: false,
    fetcher: cloudflareFetch({ url: "https://gateway.example.com/fetch", token: "secret" }),
  });
  expect(result.ok).toBe(false);
});
it("authenticates forwarding and returns the target response", async () => {
  const mocked = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    Response.json({ status: 200, headers: { "content-type": "text/plain" }, body: "healthy" }),
  );
  vi.stubGlobal("fetch", mocked);
  const result = await cloudflareFetch({
    url: "https://gateway.example.com/fetch",
    token: "test-secret",
  })("https://example.com");
  expect(await result.text()).toBe("healthy");
  expect(new Headers(mocked.mock.calls[0]?.[1]?.headers).get("authorization")).toBe(
    "Bearer test-secret",
  );
});
