import { expect, it, vi } from "vitest";
import { monitorInput, workerSupports } from "@ispeachy/contracts";
import { workerTcp } from "./worker-tcp";
import { ExecutionError } from "./index";

const config = monitorInput.parse({
  name: "TCP",
  type: "tcp",
  host: "service.example.com",
  port: 443,
  timeout: 1,
});
function transport(open: () => Promise<unknown>) {
  const close = vi.fn(async () => {});
  return { close, connect: vi.fn(() => ({ opened: open(), closed: Promise.resolve(), close })) };
}
const dns: typeof fetch = async (url) =>
  Response.json({
    Status: 0,
    Answer: String(url).endsWith("=A") ? [{ type: 1, data: "93.184.216.34" }] : [],
  });

it("connects to one screened address, sends nothing and closes", async () => {
  const { connect, close } = transport(async () => ({}));
  expect(await workerTcp(config, connect, dns)).toMatchObject({ ok: true });
  expect(connect).toHaveBeenCalledWith({ hostname: "93.184.216.34", port: 443 });
  expect(close).toHaveBeenCalledOnce();
});
it("never connects for policy failures or port 25", async () => {
  const { connect } = transport(async () => ({}));
  expect(workerSupports(config, {})).toBe(true);
  expect(workerSupports(config, { EGRESS_MODE: "gateway" })).toBe(false);
  expect(workerSupports({ ...config, port: 25 }, {})).toBe(false);
  for (const host of ["127.0.0.1", "[::1]", "service.internal", "service.example.com"]) {
    await expect(
      workerTcp({ ...config, host }, connect, async () =>
        Response.json({ Status: 0, Answer: [{ type: 1, data: "10.0.0.1" }] }),
      ),
    ).rejects.toThrow(ExecutionError);
  }
  expect(connect).not.toHaveBeenCalled();
});
it("does not report platform denial as downtime", async () => {
  const { connect, close } = transport(async () => {
    throw new Error("proxy request failed, cannot connect to the specified address");
  });
  await expect(workerTcp(config, connect, dns)).rejects.toThrow(ExecutionError);
  expect(close).toHaveBeenCalledOnce();
});
it("reports refusal and timeout and tears down both sockets", async () => {
  const refused = transport(async () => {
    throw Object.assign(new Error(), { code: "ECONNREFUSED" });
  });
  expect(await workerTcp(config, refused.connect, dns)).toMatchObject({
    ok: false,
    message: "TCP connection refused",
  });
  expect(refused.close).toHaveBeenCalledOnce();
  const pending = transport(() => new Promise(() => {}));
  expect(await workerTcp(config, pending.connect, dns)).toMatchObject({
    ok: false,
    message: "TCP connection timed out",
  });
  expect(pending.close).toHaveBeenCalledOnce();
});
