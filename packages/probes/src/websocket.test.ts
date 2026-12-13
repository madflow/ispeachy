import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { type Socket } from "node:net";
import { WebSocketServer } from "ws";
import type { LookupAddress } from "node:dns";
import { monitorInput } from "@ispeachy/contracts";
import { executeNodeJob } from "./node";
import { executeHttp } from "./index";
const mocks = vi.hoisted(() => ({
  lookup: vi.fn<() => Promise<LookupAddress[]>>(),
  connect: vi.fn(),
  tls: vi.fn(),
}));
vi.mock("node:dns/promises", () => ({ lookup: mocks.lookup }));
vi.mock("node:net", async (original) => {
  const actual = await original<typeof import("node:net")>();
  return {
    ...actual,
    createConnection: (options: import("node:net").NetConnectOpts) => {
      mocks.connect(options);
      return actual.createConnection({ ...options, host: "127.0.0.1", family: 4 });
    },
  };
});
vi.mock("node:tls", async (original) => {
  const actual = await original<typeof import("node:tls")>();
  const net = await vi.importActual<typeof import("node:net")>("node:net");
  // Unit-only plaintext transport verifies TLS option construction. Actual chain/hostname
  // verification is exercised against WSS in the Docker acceptance harness.
  return {
    ...actual,
    connect: (options: import("node:tls").ConnectionOptions) => {
      mocks.tls(options);
      return net.createConnection({ port: Number(options.port), host: "127.0.0.1", family: 4 });
    },
  };
});
let server: Server, wss: WebSocketServer, port: number;
const sockets = new Set<Socket>();
let requests: { url: string; host: string; extensions: unknown; subprotocol: unknown }[] = [],
  sent: string[] = [],
  controls = 0;
beforeAll(async () => {
  server = createServer((_request, response) => {
    response.end("private response body");
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  server.on("upgrade", (request, socket, head) => {
    socket.resume();
    socket.on("end", () => socket.destroy());
    const path = request.url!;
    requests.push({
      url: path,
      host: request.headers.host!,
      extensions: request.headers["sec-websocket-extensions"],
      subprotocol: request.headers["sec-websocket-protocol"],
    });
    if (path === "/hang") return;
    if (path === "/redirect") {
      socket.end(
        "HTTP/1.1 302 Found\r\nLocation: ws://127.0.0.1/secret\r\nContent-Length: 0\r\n\r\n",
      );
      return;
    }
    if (path === "/headers") {
      socket.end("HTTP/1.1 101 Switching Protocols\r\nX-Huge: " + "x".repeat(9000) + "\r\n\r\n");
      return;
    }
    if (path === "/accept") {
      socket.end(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: private-error\r\n\r\n",
      );
      return;
    }
    wss.handleUpgrade(request, socket, head, (client) => {
      client.on("error", () => {});
      client.on("message", (data) => {
        sent.push(data.toString());
        if (path === "/echo") client.send(data, { binary: false });
      });
      client.on("pong", () => {
        controls++;
      });
      if (path === "/greeting") client.send("  HeLLo\nworld ");
      if (path === "/empty") client.send("");
      if (path === "/binary") client.send(Buffer.from("private payload"));
      if (path === "/mismatch") {
        client.send("private payload");
        client.send("expected");
      }
      if (path === "/closed") client.close(1000, "private close reason");
      if (path === "/large") client.send("x".repeat(65537));
      if (path === "/limit") client.send("x".repeat(65536));
      if (path === "/fragments")
        for (let i = 0; i < 34; i++) client.send("x", { binary: false, fin: i === 33 });
      if (path === "/control") for (let i = 0; i < 17; i++) client.ping("bounded");
      if (path === "/ping") {
        client.ping("ping");
        client.on("pong", () => client.send("expected"));
      }
      if (path === "/protocol") socket.write(Buffer.from([0x83, 0x00]));
      if (path === "/utf8") socket.write(Buffer.from([0x81, 0x02, 0xc0, 0xaf]));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as import("node:net").AddressInfo).port;
});
afterAll(async () => {
  for (const client of wss.clients) client.terminate();
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => wss.close(() => resolve()));
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  requests = [];
  sent = [];
  controls = 0;
});
afterEach(() => vi.useRealTimers());
it("keeps DNS timeout/cancellation as infrastructure and never opens a socket", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  let release!: (addresses: LookupAddress[]) => void;
  mocks.lookup.mockImplementation(
    () =>
      new Promise<LookupAddress[]>((resolve) => {
        release = resolve;
      }),
  );
  const pending = expect(executeNodeJob(job())).rejects.toThrow("WebSocket DNS lookup timed out");
  await vi.advanceTimersByTimeAsync(1001);
  await pending;
  release([{ address: "93.184.216.34", family: 4 }]);
  await Promise.resolve();
  const controller = new AbortController();
  const cancelled = expect(executeNodeJob(job(), controller.signal)).rejects.toThrow(
    "execution cancelled",
  );
  controller.abort();
  await cancelled;
  release([{ address: "93.184.216.34", family: 4 }]);
  expect(mocks.connect).not.toHaveBeenCalled();
});
function job(path = "/wait", extra: Record<string, unknown> = {}) {
  return {
    id: crypto.randomUUID(),
    slot: Date.now(),
    expiresAt: Date.now() + 45000,
    config: monitorInput.parse({
      name: "Socket",
      type: "websocket",
      url: `ws://target.example:${port}${path}`,
      timeout: 1,
      ...extra,
    }),
  };
}
const message = { wsMode: "message", wsExpected: "expected" };
it("pins the numeric public address while preserving the original Host/path and sends no application data in handshake mode", async () => {
  const result = await executeNodeJob(job("/socket?opaque=query"));
  expect(result).toMatchObject({
    ok: true,
    message: "WebSocket handshake established",
    websocket: { state: "connected" },
  });
  expect(mocks.connect).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ host: "93.184.216.34", family: 4, port }),
  );
  expect(mocks.lookup).toHaveBeenCalledTimes(1);
  expect(requests).toEqual([
    {
      url: "/socket?opaque=query",
      host: `target.example:${port}`,
      extensions: undefined,
      subprotocol: undefined,
    },
  ]);
  expect(sent).toEqual([]);
});
it("constructs verified TLS with original-host SNI/identity and omits SNI for public IP literals", async () => {
  const result = await executeNodeJob(job("/wait", { url: `wss://target.example:${port}/socket` }));
  expect(result.ok).toBe(true);
  const options = mocks.tls.mock.calls[0][0] as import("node:tls").ConnectionOptions;
  expect(options).toMatchObject({
    host: "93.184.216.34",
    family: 4,
    port,
    servername: "target.example",
    rejectUnauthorized: true,
    minVersion: "TLSv1.2",
  });
  expect(
    options.checkServerIdentity!("93.184.216.34", {
      subjectaltname: "DNS:target.example",
    } as import("node:tls").PeerCertificate),
  ).toBeUndefined();
  await executeNodeJob(job("/wait", { url: `wss://1.1.1.1:${port}/socket` }));
  expect(mocks.tls.mock.calls[1][0].servername).toBeUndefined();
});
it("matches literal case/whitespace on the first text message and sends at most one optional message including empty text", async () => {
  expect(
    await executeNodeJob(
      job("/greeting", { ...message, wsMatch: "contains", wsExpected: "HeLLo\n" }),
    ),
  ).toMatchObject({ ok: true, websocket: { state: "matched" } });
  expect(await executeNodeJob(job("/greeting", { ...message, wsExpected: "hello" }))).toMatchObject(
    { ok: false, websocket: { state: "mismatch" } },
  );
  expect(await executeNodeJob(job("/echo", { ...message, wsSend: "expected" }))).toMatchObject({
    ok: true,
  });
  expect(sent).toEqual(["expected"]);
  expect(
    await executeNodeJob(job("/echo", { ...message, wsSend: "", wsExpected: "" })),
  ).toMatchObject({ ok: true });
  expect(sent).toEqual(["expected", ""]);
  expect(await executeNodeJob(job("/empty", { ...message, wsExpected: "" }))).toMatchObject({
    ok: true,
  });
});
it.each([
  ["/mismatch", "mismatch"],
  ["/binary", "binary"],
  ["/closed", "closed"],
  ["/protocol", "protocol"],
  ["/utf8", "protocol"],
  ["/accept", "handshake"],
  ["/redirect", "handshake"],
])("reports bounded safe target failures for %s", async (path, state) => {
  const result = await executeNodeJob(job(path, message));
  expect(result).toMatchObject({ ok: false, websocket: { state } });
  expect(JSON.stringify(result)).not.toMatch(/private|payload|127\.0\.0\.1|secret/);
  expect(mocks.connect).toHaveBeenCalledTimes(1);
});
it.each(["/large", "/fragments", "/control", "/headers"])(
  "keeps response limit violations as infrastructure rather than target DOWN: %s",
  async (path) => {
    await expect(executeNodeJob(job(path, message))).rejects.toThrow("exceeds execution limits");
  },
);
it("accepts the exact 64 KiB message budget and handles bounded ping/pong without compression", async () => {
  expect(
    await executeNodeJob(job("/limit", { ...message, wsMatch: "contains", wsExpected: "x" })),
  ).toMatchObject({ ok: true });
  expect(await executeNodeJob(job("/ping", message))).toMatchObject({ ok: true });
  expect(controls).toBe(1);
});
it.each(["/hang", "/wait"])(
  "bounds handshake/message waiting and destroys the connection: %s",
  async (path) => {
    expect(await executeNodeJob(job(path, message))).toMatchObject({
      ok: false,
      message: "WebSocket check timed out",
      websocket: { state: "timeout" },
    });
    await vi.waitFor(() => expect(sockets.size).toBe(0));
  },
);
it("cancels in-flight work without fabricating a target failure", async () => {
  const controller = new AbortController(),
    pending = executeNodeJob(job("/wait", message), controller.signal);
  await vi.waitFor(() => expect(requests.length).toBe(1));
  controller.abort();
  await expect(pending).rejects.toThrow("execution cancelled");
  await vi.waitFor(() => expect(sockets.size).toBe(0));
});
it("keeps local resource and resolver errors as infrastructure with static diagnostics", async () => {
  mocks.connect.mockImplementationOnce(() => {
    throw Object.assign(new Error("private error"), { code: "EMFILE" });
  });
  await expect(executeNodeJob(job())).rejects.toThrow("WebSocket execution unavailable");
  mocks.lookup.mockRejectedValueOnce(new Error("private resolver error"));
  await expect(executeNodeJob(job())).rejects.toThrow("DNS lookup unavailable");
});
it.each([
  "127.0.0.1",
  "2130706433",
  "0x7f000001",
  "[::1]",
  "169.254.169.254",
  "10.0.0.1",
  "localhost",
  "service.internal",
  "service.test",
])("rejects private/metadata/alternate destinations without a connection: %s", async (host) => {
  await expect(executeNodeJob(job("/", { url: `ws://${host}:${port}/` }))).rejects.toThrow(
    "not permitted",
  );
  expect(mocks.connect).not.toHaveBeenCalled();
});
it("rejects mixed public/private answers and expired jobs, and never falls back to HTTP", async () => {
  mocks.lookup.mockResolvedValue([
    { address: "93.184.216.34", family: 4 },
    { address: "127.0.0.1", family: 4 },
  ]);
  await expect(executeNodeJob(job())).rejects.toThrow("reserved destination");
  expect(mocks.connect).not.toHaveBeenCalled();
  await expect(executeNodeJob({ ...job(), expiresAt: Date.now() - 1 })).rejects.toThrow(
    "Expired probe job",
  );
  const fetcher = vi.fn();
  await expect(executeHttp(job().config, { fetcher })).rejects.toThrow(
    "HTTP executor does not support",
  );
  expect(fetcher).not.toHaveBeenCalled();
});
