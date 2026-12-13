import { describe, expect, it } from "vitest";
import { publicUrl, executeHttp, boundedText } from "./index";
import { monitorInput } from "../../contracts/src/index";
describe("probe safety", () => {
  for (const target of [
    "http://localhost",
    "http://127.1",
    "http://2130706433",
    "http://0x7f000001",
    "http://10.0.0.1",
    "http://169.254.169.254",
    "http://192.168.1.1",
    "http://[::1]",
    "file:///etc/passwd",
    "https://user:pass@example.com",
    "https://example.com:8443",
  ])
    it("rejects " + target, () => expect(() => publicUrl(target)).toThrow());
  it("accepts public HTTPS", () =>
    expect(publicUrl("https://example.com/health").hostname).toBe("example.com"));
  it("checks status and keyword", async () => {
    const config = monitorInput.parse({
      name: "Test",
      url: "https://example.com",
      keyword: "healthy",
    });
    const result = await executeHttp(config, {
      dns: false,
      fetcher: async () => new Response("healthy"),
    });
    expect(result.ok).toBe(true);
  });
  it("blocks redirects into private networks", async () => {
    const config = monitorInput.parse({ name: "Test", url: "https://example.com" });
    await expect(
      executeHttp(config, {
        dns: false,
        fetcher: async () =>
          new Response(null, { status: 302, headers: { location: "http://127.0.0.1" } }),
      }),
    ).rejects.toThrow();
  });
  it("does not forward credentials across origins", async () => {
    const config = monitorInput.parse({
      name: "Test",
      url: "https://example.com",
      headers: { authorization: "secret" },
    });
    const calls: RequestInit[] = [];
    const result = await executeHttp(config, {
      dns: false,
      fetcher: async (_url, init) => {
        calls.push(init!);
        return calls.length === 1
          ? new Response(null, { status: 302, headers: { location: "https://other.example.com" } })
          : new Response("ok");
      },
    });
    expect(result.ok).toBe(true);
    expect(new Headers(calls[1].headers).has("authorization")).toBe(false);
  });
  it("bounds response consumption", async () => {
    await expect(boundedText(new Response("123456"), 3)).rejects.toThrow();
  });
});
