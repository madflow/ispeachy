import { afterAll, beforeAll, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  convertV4MiniflareOptions,
  Miniflare,
  Response as WorkerResponse,
  WebSocketPair,
} from "miniflare";
import { probeResultSchema } from "../../packages/contracts/src/index";

let mf: Miniflare;
const destinations: string[] = [];
beforeAll(async () => {
  execFileSync("pnpm", ["--filter", "@ispeachy/probe", "build"], { stdio: "pipe" });
  const directory = "apps/probe/.cloudflare/output/v1/workers/default";
  const config = JSON.parse(readFileSync(join(directory, "worker.config.json"), "utf8"));
  expect(config).toMatchObject({
    name: "ispeachy-probe",
    workersDev: false,
    previewUrls: false,
    env: { EGRESS_MODE: { value: "native" } },
  });
  const script = readFileSync(join(directory, "bundle", config.manifest.mainModule), "utf8");
  const options = convertV4MiniflareOptions({
    workers: [
      {
        name: "caller",
        modules: true,
        compatibilityDate: "2026-08-01",
        script: `export default { async fetch(request, env) {
        const probe = new URL(request.url).pathname === '/strict' ? env.STRICT : env.PROBE;
        return Response.json(await probe.execute(await request.json()));
      } }`,
        serviceBindings: { PROBE: "probe", STRICT: "strict" },
      },
      ...["probe", "strict"].map((name) => ({
        name,
        modules: true,
        compatibilityDate: "2026-08-01",
        compatibilityFlags: ["nodejs_compat"],
        script,
        bindings: { EGRESS_MODE: name === "strict" ? "gateway" : "native" },
        outboundService: async (request: Request) => {
          const url = new URL(request.url);
          if (url.searchParams.get("name") === "resolver-failure.example.com")
            return new Response("unavailable", { status: 503 });
          if (url.hostname === "cloudflare-dns.com")
            return Response.json({
              Status: 0,
              TC: false,
              Question: [{ name: url.searchParams.get("name"), type: 1 }],
              Answer:
                url.searchParams.get("type") === "AAAA" ? [] : [{ type: 1, data: "93.184.216.34" }],
            });
          destinations.push(request.url);
          if (
            url.pathname === "/ws-ok" &&
            request.headers.get("Upgrade")?.toLowerCase() === "websocket"
          ) {
            const pair = new WebSocketPair();
            pair[1].accept();
            pair[1].addEventListener("close", () => pair[1].close());
            return new WorkerResponse(null, { status: 101, webSocket: pair[0] });
          }
          if (url.pathname === "/ws-reject") return new Response(null, { status: 403 });
          if (url.pathname === "/ws-redirect")
            return Response.redirect("https://example.com/forbidden");
          if (url.pathname === "/json-ok")
            return Response.json({ status: "ok", rows: [{ healthy: true }] });
          if (url.pathname === "/json-invalid") return new Response("secret target body");
          if (url.pathname === "/json-limit")
            return new Response("[".repeat(33) + "0" + "]".repeat(33));
          return new Response("healthy");
        },
      })),
    ],
  });
  mf = new Miniflare(options);
}, 30000);
afterAll(async () => {
  await mf?.dispose();
});
async function execute(
  url: string,
  options: { strict?: boolean; expiresAt?: number; config?: Record<string, unknown> } = {},
) {
  const response = await mf.dispatchFetch(
    "http://localhost/" + (options.strict ? "strict" : "native"),
    {
      method: "POST",
      body: JSON.stringify({
        id: crypto.randomUUID(),
        slot: Date.now(),
        expiresAt: options.expiresAt ?? Date.now() + 15000,
        config: { name: "Test", url, ...options.config },
      }),
    },
  );
  return probeResultSchema.parse(await response.json());
}
it("returns an actual hostname observation across Worker RPC without a gateway", async () => {
  const result = await execute("https://example.com");
  expect(result).toMatchObject({ success: true, observation: { ok: true, message: "OK" } });
  expect(destinations).toContain("https://example.com/");
});
it("executes bounded JSON assertions across actual native Worker RPC without an external gateway", async () => {
  const config = {
    type: "http-json",
    jsonAssertions: [{ pointer: "/rows/0/healthy", operator: "equals", value: true }],
  };
  expect(await execute("https://example.com/json-ok", { config })).toMatchObject({
    success: true,
    observation: { ok: true },
  });
  expect(
    await execute("https://example.com/json-ok", {
      config: {
        ...config,
        jsonAssertions: [{ pointer: "/status", operator: "equals", value: "down" }],
      },
    }),
  ).toMatchObject({ success: true, observation: { ok: false } });
  const invalid = await execute("https://example.com/json-invalid", { config });
  expect(invalid).toMatchObject({
    success: true,
    observation: { ok: false, message: "HTTP JSON response is invalid" },
  });
  expect(JSON.stringify(invalid)).not.toContain("secret");
  expect(await execute("https://example.com/json-limit", { config })).toMatchObject({
    success: false,
    error: { code: "EXECUTION", message: "JSON response exceeds assertion limits" },
  });
  const count = destinations.length;
  expect(await execute("https://example.com/json-ok", { config, strict: true })).toMatchObject({
    success: false,
    error: { message: "Gateway egress requires EGRESS_GATEWAY_URL and EGRESS_GATEWAY_TOKEN" },
  });
  expect(destinations).toHaveLength(count);
});
it("returns policy errors as plain data across RPC", async () => {
  expect(await execute("http://127.0.0.1")).toMatchObject({
    success: false,
    error: { code: "EXECUTION", message: "Reserved destination is not permitted" },
  });
});
it("returns resolver infrastructure failures across RPC, not DOWN observations", async () => {
  expect(await execute("https://resolver-failure.example.com")).toMatchObject({
    success: false,
    error: { message: "DNS policy lookup unavailable" },
  });
});
it("rejects expired jobs across RPC", async () => {
  expect(await execute("https://example.com", { expiresAt: 1 })).toMatchObject({
    success: false,
    error: { message: "Expired probe job" },
  });
});
it("only dispatches explicit DoH in native mode", async () => {
  const config = {
    type: "dns",
    dnsName: "example.com",
    resolver: "cloudflare-doh",
    expectedAnswers: ["93.184.216.34"],
    url: undefined,
  };
  const result = await execute("", { config });
  expect(result, JSON.stringify(result)).toMatchObject({
    success: true,
    observation: { ok: true },
  });
  expect(await execute("", { config, strict: true })).toMatchObject({ success: false });
});
it.each(["ws", "wss"])("attempts %s upgrades and stops at redirects", async (scheme) => {
  const config = { type: "websocket" };
  const success = await execute(scheme + "://example.com/ws-ok", { config });
  expect(success, JSON.stringify(success)).toMatchObject({
    success: true,
    observation: { ok: true, websocket: { state: "connected" } },
  });
  for (const path of ["ws-reject", "ws-redirect"]) {
    const result = await execute(scheme + "://example.com/" + path, { config });
    expect(result).toMatchObject({
      success: true,
      observation: { ok: false, websocket: { state: "handshake" } },
    });
  }
  expect(destinations).not.toContain("https://example.com/forbidden");
  expect(
    await execute(scheme + "://example.com/socket", { config: { ...config, wsMode: "message" } }),
  ).toMatchObject({ success: false });
});
it.each(["tcp", "dns", "tls", "websocket", "icmp"])(
  "rejects %s jobs across the actual native Worker RPC without network dispatch",
  async (type) => {
    const count = destinations.length;
    const response = await mf.dispatchFetch("http://localhost/native", {
      method: "POST",
      body: JSON.stringify({
        id: crypto.randomUUID(),
        slot: Date.now(),
        expiresAt: Date.now() + 15000,
        config: {
          name: "Native rejection",
          type,
          ...(type === "websocket" ? { url: "wss://example.com:8443/socket" } : {}),
          host: "1.1.1.1",
          ...(type === "icmp" ? {} : { port: type === "tcp" ? 25 : 443 }),
          dnsName: "monitor.example",
        },
      }),
    });
    expect(probeResultSchema.parse(await response.json())).toMatchObject({
      success: false,
      error: {
        code: "EXECUTION",
        message: "Unsupported Worker configuration; select a compatible executor",
      },
    });
    expect(destinations).toHaveLength(count);
  },
);
it.each(["websocket", "icmp"])(
  "rejects %s jobs in the strict Worker profile without dispatching a gateway or native request",
  async (type) => {
    const count = destinations.length;
    expect(
      await execute("wss://example.com/socket", {
        strict: true,
        config: type === "icmp" ? { type, host: "1.1.1.1", url: undefined } : { type },
      }),
    ).toMatchObject({
      success: false,
      error: {
        code: "EXECUTION",
        message: "Unsupported Worker configuration; select a compatible executor",
      },
    });
    expect(destinations).toHaveLength(count);
  },
);
it("never falls back to native fetch in strict mode", async () => {
  const count = destinations.length;
  expect(await execute("https://example.com", { strict: true })).toMatchObject({
    success: false,
    error: { message: "Gateway egress requires EGRESS_GATEWAY_URL and EGRESS_GATEWAY_TOKEN" },
  });
  expect(destinations).toHaveLength(count);
});
