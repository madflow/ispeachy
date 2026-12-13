import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LookupAddress } from "node:dns";
import { monitorInput } from "@ispeachy/contracts";
import { executeIcmp, verifyIcmpSupport } from "./icmp";
import { executeNodeJob } from "./node";
const mocks = vi.hoisted(() => ({
  lookup: vi.fn<() => Promise<LookupAddress[]>>(),
  spawn: vi.fn(),
  stat: vi.fn(),
  mode: "reply",
}));
vi.mock("node:dns/promises", () => ({ lookup: mocks.lookup }));
vi.mock("node:fs/promises", () => ({ stat: mocks.stat }));
vi.mock("node:child_process", async () => {
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  return {
    spawn: (path: string, args: string[], options: unknown) => {
      mocks.spawn(path, args, options);
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: vi.fn(),
      });
      child.kill.mockImplementation(() => {
        queueMicrotask(() => child.emit("close", null, "SIGKILL"));
        return true;
      });
      queueMicrotask(() => {
        if (args[0] === "-V") {
          child.stdout.write(mocks.mode === "bsd" ? "BSD ping" : "ping from iputils 20240905");
          child.emit("close", 0, null);
          return;
        }
        if (mocks.mode === "hang") return;
        if (mocks.mode === "spawn-error") {
          child.emit("error", new Error("raw private spawn failure"));
          child.emit("close", null, null);
          return;
        }
        if (mocks.mode === "overflow") {
          child.stdout.write("x".repeat(4097));
          return;
        }
        if (mocks.mode === "permission") {
          child.stderr.write("raw private permission details");
          child.emit("close", 2, null);
          return;
        }
        if (mocks.mode === "malformed") {
          child.stdout.write("private target output");
          child.emit("close", 0, null);
          return;
        }
        if (mocks.mode === "multipacket") {
          child.stdout.write(
            "3 packets transmitted, 0 received, +3 errors, 100% packet loss, time 2050ms\\n",
          );
          child.emit("close", 1, null);
          return;
        }
        if (mocks.mode === "no-reply") {
          child.stdout.write("1 packets transmitted, 0 received, 100% packet loss, time 0ms\n");
          child.emit("close", 1, null);
          return;
        }
        child.stdout.write(
          "1 packets transmitted, 1 received, 0% packet loss, time 0ms\nrtt min/avg/max/mdev = 2.500/2.500/2.500/0.000 ms\n",
        );
        child.emit("close", 0, null);
      });
      return child;
    },
  };
});
const config = (host = "target.example") =>
  monitorInput.parse({ name: "ICMP", type: "icmp", host, timeout: 1 });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.mode = "reply";
  mocks.lookup.mockResolvedValue([{ address: "1.1.1.1", family: 4 }]);
  mocks.stat.mockResolvedValue({ uid: 0, mode: 0o755, isFile: () => true });
});
afterEach(() => vi.unstubAllGlobals());
it("pins one packet to a screened numeric address without shell or inherited secrets", async () => {
  const observed = await executeIcmp(config());
  expect(observed).toMatchObject({
    ok: true,
    latency: 2.5,
    icmp: { state: "reply", roundTripMs: 2.5 },
  });
  expect(mocks.spawn).toHaveBeenCalledWith(
    "/usr/bin/ping",
    expect.arrayContaining(["-n", "-q", "-4", "-c", "1", "--", "1.1.1.1"]),
    expect.objectContaining({
      shell: false,
      env: { PATH: "/usr/bin:/bin", LC_ALL: "C", IPUTILS_PING_PTR_LOOKUP: "0" },
    }),
  );
  expect(mocks.lookup).toHaveBeenCalledTimes(1);
  expect(mocks.spawn.mock.calls[0]![1]).not.toContain("target.example");
  expect(mocks.spawn.mock.calls[0]![1]).not.toContain("-w");
});
it("selects IPv6 explicitly without interface/scope or hostname arguments", async () => {
  mocks.lookup.mockResolvedValue([{ address: "2606:4700:4700::1111", family: 6 }]);
  expect((await executeIcmp(config())).ok).toBe(true);
  expect(mocks.spawn.mock.calls[0]![1]).toEqual(
    expect.arrayContaining(["-6", "--", "2606:4700:4700::1111"]),
  );
});
it("reports clean no-reply as target failure with null RTT", async () => {
  mocks.mode = "no-reply";
  expect(await executeIcmp(config())).toMatchObject({
    ok: false,
    latency: null,
    icmp: { state: "no-reply", roundTripMs: null },
  });
});
it.each(["spawn-error", "permission", "malformed", "overflow", "multipacket"])(
  "keeps %s separate from target DOWN and redacts process output",
  async (mode) => {
    mocks.mode = mode;
    await expect(executeIcmp(config())).rejects.toThrow(
      /ICMP (execution unavailable|output budget)/,
    );
    await executeIcmp(config()).catch((error) => expect(error.message).not.toContain("private"));
  },
);
it.each([
  "127.0.0.1",
  "2130706433",
  "0x7f000001",
  "10.0.0.1",
  "169.254.169.254",
  "[::1]",
  "localhost",
  "target.internal",
])("rejects private/reserved/alternate destinations: %s", async (host) => {
  await expect(executeIcmp(config(host))).rejects.toThrow("not permitted");
  expect(mocks.spawn).not.toHaveBeenCalled();
});
it("rejects mixed DNS answers and resolver failures before spawning", async () => {
  mocks.lookup.mockResolvedValue([
    { address: "1.1.1.1", family: 4 },
    { address: "10.0.0.1", family: 4 },
  ]);
  await expect(executeIcmp(config())).rejects.toThrow("reserved");
  expect(mocks.spawn).not.toHaveBeenCalled();
  mocks.lookup.mockRejectedValue(new Error("private resolver details"));
  await expect(executeIcmp(config())).rejects.toThrow("DNS lookup unavailable");
});
it("kills and reaps an aborted child before returning", async () => {
  mocks.mode = "hang";
  const controller = new AbortController();
  const pending = executeIcmp(config(), controller.signal);
  const assertion = expect(pending).rejects.toThrow("cancelled");
  await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(1));
  controller.abort();
  await assertion;
});
it("treats a hung subprocess deadline as infrastructure, not fabricated downtime", async () => {
  mocks.mode = "hang";
  await expect(executeIcmp(config())).rejects.toThrow("deadline");
});
it("bounds concurrent child processes and releases capacity after cancellation", async () => {
  mocks.mode = "hang";
  const controller = new AbortController();
  const pending = Array.from({ length: 5 }, () =>
    executeIcmp(config(), controller.signal).catch((error) => error),
  );
  await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(5));
  await expect(executeIcmp(config())).rejects.toThrow("busy");
  controller.abort();
  await Promise.all(pending);
  mocks.mode = "reply";
  expect((await executeIcmp(config())).ok).toBe(true);
});
it("never enables application-local Node ICMP execution", async () => {
  await expect(
    executeNodeJob({
      id: crypto.randomUUID(),
      slot: Date.now(),
      expiresAt: Date.now() + 10000,
      config: config(),
    }),
  ).rejects.toThrow("Unsupported Node probe type");
  expect(mocks.spawn).not.toHaveBeenCalled();
});
it("checks Linux, trusted ownership, iputils identity and local ping permission before opting in", async () => {
  vi.stubGlobal("process", Object.create(process, { platform: { value: "darwin" } }));
  await expect(verifyIcmpSupport()).rejects.toThrow("Linux");
  vi.stubGlobal("process", Object.create(process, { platform: { value: "linux" } }));
  mocks.stat.mockResolvedValueOnce({ uid: 0, mode: 0o777, isFile: () => true });
  await expect(verifyIcmpSupport()).rejects.toThrow("root-owned");
  mocks.mode = "bsd";
  await expect(verifyIcmpSupport()).rejects.toThrow("iputils");
  mocks.mode = "permission";
  await expect(verifyIcmpSupport()).rejects.toThrow("execution unavailable");
  mocks.mode = "reply";
  await expect(verifyIcmpSupport()).resolves.toBeUndefined();
});
