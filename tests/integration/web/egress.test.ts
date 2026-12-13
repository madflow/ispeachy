import { afterEach, expect, it, vi } from "vitest";
import { deliver } from "../../../packages/notifications/src/index";
import { cloudflareFetch } from "../../../packages/probes/src/egress";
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
it("delivers notifications natively without duplicate DNS screening", async () => {
  const mocked = nativeNetwork();
  expect(
    await deliver(
      { name: "Webhook", type: "webhook", url: "https://example.com" },
      { status: "down" },
      "event",
      cloudflareFetch({}),
    ),
  ).toMatchObject({ ok: true });
  expect(mocked).toHaveBeenCalledTimes(3);
  expect(mocked.mock.calls[2][1]).toMatchObject({ method: "POST", redirect: "manual" });
});
