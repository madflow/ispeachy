import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LookupAddress } from "node:dns";
import { monitorInput } from "@ispeachy/contracts";
import { executeNodeJob } from "./node";
import { executeHttp } from "./index";

const mocks = vi.hoisted(() => ({
  lookup: vi.fn<() => Promise<LookupAddress[]>>(),
  connect: vi.fn(),
  mode: "success",
}));
vi.mock("node:dns/promises", () => ({ lookup: mocks.lookup }));
vi.mock("node:net", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    createConnection: (options: { signal: AbortSignal }) => {
      mocks.connect(options);
      const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
      const abort = () => {
        socket.destroy();
        socket.emit("error", new DOMException("Aborted", "AbortError"));
      };
      options.signal.addEventListener("abort", abort, { once: true });
      queueMicrotask(() => {
        if (mocks.mode === "success") {
          options.signal.removeEventListener("abort", abort);
          socket.emit("connect");
        } else if (mocks.mode !== "hang") {
          options.signal.removeEventListener("abort", abort);
          socket.emit("error", Object.assign(new Error("secret raw error"), { code: mocks.mode }));
        }
      });
      return socket;
    },
  };
});
function job(host = "service.example", port = 12345) {
  return {
    id: crypto.randomUUID(),
    slot: Date.now(),
    expiresAt: Date.now() + 45000,
    config: monitorInput.parse({ name: "TCP", type: "tcp", host, port, timeout: 1 }),
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.mode = "success";
  mocks.lookup.mockResolvedValue([{ address: "1.1.1.1", family: 4 }]);
});
afterEach(() => vi.useRealTimers());

it("pins public DNS to a numeric connection destination and accepts arbitrary valid TCP ports", async () => {
  const observed = await executeNodeJob(job());
  expect(observed.ok).toBe(true);
  expect(observed.message).toBe("TCP connection established");
  expect(observed.latency).toBeGreaterThanOrEqual(0);
  expect(mocks.connect).toHaveBeenCalledWith(
    expect.objectContaining({ host: "1.1.1.1", family: 4, port: 12345 }),
  );
  expect(mocks.lookup).toHaveBeenCalledTimes(1);
});
it("reports refusal as target failure without exposing raw socket errors", async () => {
  mocks.mode = "ECONNREFUSED";
  const observation = await executeNodeJob(job());
  expect(observation.ok).toBe(false);
  expect(observation.message).toBe("TCP connection refused");
  expect(JSON.stringify(observation)).not.toContain("secret");
});
it("reports a connect timeout as target failure and cancels the socket", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  mocks.mode = "hang";
  const pending = executeNodeJob(job());
  await vi.advanceTimersByTimeAsync(1001);
  expect(await pending).toMatchObject({ ok: false, message: "TCP connection timed out" });
});
it("keeps local resource errors and resolver failures separate from target downtime", async () => {
  mocks.mode = "EMFILE";
  await expect(executeNodeJob(job())).rejects.toThrow("execution unavailable");
  mocks.lookup.mockRejectedValue(new Error("raw DNS credentials"));
  await expect(executeNodeJob(job())).rejects.toThrow("DNS lookup unavailable");
});
it.each([
  "127.0.0.1",
  "2130706433",
  "0x7f000001",
  "10.0.0.1",
  "169.254.169.254",
  "[::1]",
  "localhost",
  "service.internal",
])("rejects private/metadata/alternate literals: %s", async (host) => {
  await expect(executeNodeJob(job(host))).rejects.toThrow("not permitted");
  expect(mocks.connect).not.toHaveBeenCalled();
});
it("rejects mixed public/private DNS answers without opening a socket", async () => {
  mocks.lookup.mockResolvedValue([
    { address: "1.1.1.1", family: 4 },
    { address: "10.0.0.1", family: 4 },
  ]);
  await expect(executeNodeJob(job())).rejects.toThrow("reserved");
  expect(mocks.connect).not.toHaveBeenCalled();
});
it("treats caller cancellation as infrastructure failure, not target DOWN", async () => {
  mocks.mode = "hang";
  const controller = new AbortController();
  const pending = executeNodeJob(job(), controller.signal);
  await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalled());
  controller.abort();
  await expect(pending).rejects.toThrow("cancelled");
});
it("rejects expired TCP jobs and the native HTTP execution path", async () => {
  await expect(executeNodeJob({ ...job(), expiresAt: Date.now() })).rejects.toThrow("Expired");
  await expect(executeHttp(job().config)).rejects.toThrow("HTTP executor");
  expect(mocks.connect).not.toHaveBeenCalled();
});
