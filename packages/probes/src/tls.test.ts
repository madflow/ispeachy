import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConnectionOptions, PeerCertificate } from "node:tls";
const cert: PeerCertificate = {
  ca: false,
  raw: Buffer.alloc(0),
  subject: {},
  issuer: {},
  valid_from: "",
  valid_to: "",
  serialNumber: "1",
  fingerprint: "",
  fingerprint256: "",
  fingerprint512: "",
  subjectaltname: "DNS:service.example",
};
import { monitorInput } from "@ispeachy/contracts";
import { executeNodeJob } from "./node";
import { executeHttp } from "./index";
const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  connect: vi.fn(),
  identity: vi.fn(),
  destroyed: vi.fn(),
  mode: "success",
  days: 90,
  authorized: true,
}));
vi.mock("node:dns/promises", () => ({ lookup: mocks.lookup }));
vi.mock("node:tls", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    checkServerIdentity: mocks.identity,
    connect: (options: ConnectionOptions) => {
      mocks.connect(options);
      const socket = Object.assign(new EventEmitter(), {
        authorized: mocks.authorized,
        getPeerCertificate: () => ({
          valid_from: new Date(Date.now() - 86400000).toUTCString(),
          valid_to:
            mocks.days === -999
              ? "invalid"
              : new Date(Date.now() + mocks.days * 86400000).toUTCString(),
        }),
        destroy: () => {
          mocks.destroyed();
          queueMicrotask(() => socket.emit("close"));
        },
      });
      queueMicrotask(() => {
        if (mocks.mode === "success") socket.emit("secureConnect");
        else if (mocks.mode !== "hang")
          socket.emit(
            "error",
            Object.assign(new Error("secret raw certificate contents"), { code: mocks.mode }),
          );
      });
      return socket;
    },
  };
});
const job = (overrides: Record<string, unknown> = {}) => ({
  id: crypto.randomUUID(),
  slot: Date.now(),
  expiresAt: Date.now() + 45000,
  config: monitorInput.parse({
    name: "TLS",
    type: "tls",
    host: "Service.Example.",
    port: 443,
    timeout: 1,
    ...overrides,
  }),
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.mode = "success";
  mocks.days = 90;
  mocks.authorized = true;
  mocks.lookup.mockResolvedValue([{ address: "1.1.1.1", family: 4 }]);
});
afterEach(() => vi.useRealTimers());
it("pins the transport while retaining original SNI and strict original-host identity validation", async () => {
  expect(await executeNodeJob(job())).toMatchObject({
    ok: true,
    message: expect.stringContaining("TLS certificate valid"),
    tls: { state: "verified" },
  });
  const options = mocks.connect.mock.calls[0][0] as ConnectionOptions;
  expect(options).toMatchObject({
    host: "1.1.1.1",
    port: 443,
    servername: "service.example",
    rejectUnauthorized: true,
    minVersion: "TLSv1.2",
  });
  options.checkServerIdentity!("1.1.1.1", cert);
  expect(mocks.identity).toHaveBeenCalledWith("service.example", cert);
  expect(mocks.lookup).toHaveBeenCalledTimes(1);
  expect(mocks.destroyed).toHaveBeenCalled();
});
it("omits SNI for an IP literal but still checks its IP identity", async () => {
  await executeNodeJob(job({ host: "1.1.1.1", port: 8443 }));
  const options = mocks.connect.mock.calls[0][0] as ConnectionOptions;
  expect(options.servername).toBeUndefined();
  options.checkServerIdentity!("ignored", cert);
  expect(mocks.identity).toHaveBeenCalledWith("1.1.1.1", cert);
});
it("reports warning and failure thresholds without rounding away remaining time", async () => {
  mocks.days = 20;
  expect(await executeNodeJob(job())).toMatchObject({
    ok: true,
    message: expect.stringContaining("TLS expiry warning"),
  });
  mocks.days = 7;
  expect(await executeNodeJob(job())).toMatchObject({
    ok: false,
    message: expect.stringContaining("TLS expiry threshold reached"),
  });
});
it.each([
  ["CERT_HAS_EXPIRED", "expired"],
  ["CERT_NOT_YET_VALID", "not yet valid"],
  ["ERR_TLS_CERT_ALTNAME_INVALID", "hostname mismatch"],
  ["DEPTH_ZERO_SELF_SIGNED_CERT", "not trusted"],
  ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "not trusted"],
  ["CERT_SIGNATURE_FAILURE", "not trusted"],
  ["ECONNREFUSED", "connection failed"],
  ["ECONNRESET", "connection failed"],
  ["EPROTO", "handshake failed"],
  ["ERR_SSL_WRONG_VERSION_NUMBER", "handshake failed"],
])("sanitizes target failure %s", async (code, expected) => {
  mocks.mode = code;
  const observation = await executeNodeJob(job());
  expect(observation).toMatchObject({ ok: false, message: expect.stringContaining(expected) });
  expect(JSON.stringify(observation)).not.toContain("secret");
  expect(mocks.destroyed).toHaveBeenCalled();
});
it("defensively rejects unauthorized/malformed peer certificates even on secureConnect", async () => {
  mocks.authorized = false;
  expect((await executeNodeJob(job())).ok).toBe(false);
  mocks.authorized = true;
  mocks.days = -999;
  expect((await executeNodeJob(job())).ok).toBe(false);
});
it.each(["127.0.0.1", "2130706433", "169.254.169.254", "10.0.0.1", "[::1]", "service.internal"])(
  "rejects private/metadata destination %s before connecting",
  async (host) => {
    await expect(executeNodeJob(job({ host }))).rejects.toThrow("not permitted");
    expect(mocks.connect).not.toHaveBeenCalled();
  },
);
it("rejects mixed public/private DNS and keeps resolver/resource errors infrastructure-only", async () => {
  mocks.lookup.mockResolvedValueOnce([
    { address: "1.1.1.1", family: 4 },
    { address: "10.0.0.1", family: 4 },
  ]);
  await expect(executeNodeJob(job())).rejects.toThrow("reserved");
  expect(mocks.connect).not.toHaveBeenCalled();
  mocks.lookup.mockRejectedValueOnce(new Error("raw credentials"));
  await expect(executeNodeJob(job())).rejects.toThrow("DNS lookup unavailable");
  for (const code of [
    "EMFILE",
    "ENOMEM",
    "ENOBUFS",
    "ERR_SSL_MALLOC_FAILURE",
    "UNKNOWN_LOCAL_ERROR",
  ]) {
    mocks.mode = code;
    await expect(executeNodeJob(job())).rejects.toThrow("execution unavailable");
  }
});
it("times out and destroys hanging TLS sockets, without treating DNS timeouts as target DOWN", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  mocks.mode = "hang";
  const pending = executeNodeJob(job());
  await vi.advanceTimersByTimeAsync(1001);
  expect(await pending).toMatchObject({ ok: false, tls: { state: "timeout" } });
  expect(mocks.destroyed).toHaveBeenCalled();
  mocks.lookup.mockImplementationOnce(() => new Promise(() => {}));
  const dns = expect(executeNodeJob(job())).rejects.toThrow("DNS lookup timed out");
  await vi.advanceTimersByTimeAsync(1001);
  await dns;
});
it("cancels in-flight handshakes without fabricating observations and rejects native/expired jobs", async () => {
  mocks.mode = "hang";
  const controller = new AbortController(),
    pending = executeNodeJob(job(), controller.signal);
  await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalled());
  controller.abort();
  await expect(pending).rejects.toThrow("cancelled");
  await expect(executeNodeJob({ ...job(), expiresAt: Date.now() })).rejects.toThrow("Expired");
  await expect(executeHttp(job().config)).rejects.toThrow("HTTP executor");
});
