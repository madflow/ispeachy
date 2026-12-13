import { beforeEach, expect, it, vi } from "vitest";
import type { LookupAddress } from "node:dns";
import { request } from "node:http";
import { nodeFetch, executeNodeJob } from "./node";
import { executeHttp } from "./index";
import { monitorInput } from "@ispeachy/contracts";

const dns = vi.hoisted(() => ({ lookup: vi.fn<() => Promise<LookupAddress[]>>() }));
vi.mock("node:dns/promises", () => dns);
vi.mock("node:http", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    request: vi.fn((_url, options, callback) => {
      const outgoing = Object.assign(new EventEmitter(), {
        write: vi.fn(),
        destroy: vi.fn(),
        end: () => {
          options.lookup("target.example", { all: true }, (error: unknown, addresses: unknown) => {
            expect(error).toBeNull();
            expect(addresses).toEqual([{ address: "1.1.1.1", family: 4 }]);
          });
          const response = Object.assign(new EventEmitter(), {
            statusCode: 200,
            headers: {},
            destroy: vi.fn(),
          });
          callback(response);
          queueMicrotask(() => {
            response.emit("data", Buffer.from("healthy"));
            response.emit("end");
          });
        },
      });
      return outgoing;
    }),
  };
});
beforeEach(() => vi.clearAllMocks());

it("pins the validated address into the connection while preserving the target hostname", async () => {
  dns.lookup.mockResolvedValue([{ address: "1.1.1.1", family: 4 }]);
  const response = await nodeFetch("http://target.example", {
    headers: { authorization: "target-secret" },
  });
  expect(await response.text()).toBe("healthy");
  expect(request).toHaveBeenCalledTimes(1);
  expect(vi.mocked(request).mock.calls[0][0]).toEqual(new URL("http://target.example"));
});

it("rejects private DNS answers before opening a connection", async () => {
  dns.lookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
  await expect(nodeFetch("http://target.example")).rejects.toThrow("reserved");
  expect(request).not.toHaveBeenCalled();
});

it.each(["http", "http-json"])(
  "keeps %s OS resolver failures infrastructure-only",
  async (type) => {
    dns.lookup.mockRejectedValueOnce(
      Object.assign(new Error("raw DNS credentials"), { code: "ENOTFOUND" }),
    );
    const config = monitorInput.parse({
      name: "DNS policy",
      type,
      url: "http://target.example",
      jsonAssertions: type === "http-json" ? [{ pointer: "", operator: "exists" }] : [],
    });
    await expect(
      executeNodeJob({
        id: crypto.randomUUID(),
        slot: Date.now(),
        expiresAt: Date.now() + 45000,
        config,
      }),
    ).rejects.toThrow("DNS policy lookup unavailable");
    expect(request).not.toHaveBeenCalled();
  },
);
it("aborts a pending OS lookup when an agent deadline/shutdown signal fires", async () => {
  dns.lookup.mockImplementation(() => new Promise(() => {}));
  const config = monitorInput.parse({ name: "Target", url: "http://target.example", timeout: 10 });
  const controller = new AbortController();
  const pending = executeNodeJob(
    { id: crypto.randomUUID(), config, slot: Date.now(), expiresAt: Date.now() + 45000 },
    controller.signal,
  );
  controller.abort();
  await expect(pending).rejects.toThrow("cancelled");
  expect(request).not.toHaveBeenCalled();
});

it("does not classify externally cancelled probes as target downtime", async () => {
  const controller = new AbortController();
  controller.abort();
  const config = monitorInput.parse({ name: "Target", url: "https://example.com" });
  await expect(executeHttp(config, { dns: false, signal: controller.signal })).rejects.toThrow(
    "cancelled",
  );
});
