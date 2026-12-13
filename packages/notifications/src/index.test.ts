import { expect, it } from "vitest";
import { deliver } from "./index";
function provider(response: Response, requests: { url: string; init?: RequestInit }[]) {
  const fetcher: typeof fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    if (String(url).includes("dns-query"))
      return Response.json({
        Status: 0,
        Answer: String(url).includes("type=AAAA") ? [] : [{ type: 1, data: "93.184.216.34" }],
      });
    return response;
  };
  return fetcher;
}
it("signs webhook payloads and forwards a deduplication key", async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  expect(
    (
      await deliver(
        { name: "Webhook", type: "webhook", url: "https://example.com", secret: "signing-secret" },
        { status: "down" },
        "event-id",
        provider(new Response("ok"), requests),
      )
    ).ok,
  ).toBe(true);
  const sent = requests.at(-1)!;
  expect(new Headers(sent.init?.headers).get("x-ispeachy-signature")).toMatch(
    /^sha256=[a-f0-9]{64}$/,
  );
  expect(new Headers(sent.init?.headers).get("idempotency-key")).toBe("event-id");
});
it.each([
  { url: "https://ntfy.sh/topic", topic: undefined },
  { url: "https://ntfy.sh/", topic: "topic" },
])("publishes ntfy to the final topic URL: %j", async (endpoint) => {
  const requests: { url: string; init?: RequestInit }[] = [];
  const result = await deliver(
    { name: "Ntfy", type: "ntfy", ...endpoint },
    { message: "Hi" },
    "event",
    provider(new Response("ok"), requests),
  );
  expect(result.ok).toBe(true);
  expect(requests[0].url).toBe("https://ntfy.sh/topic");
  expect(requests[0].init?.body).toBe('{"message":"Hi"}');
  expect(new Headers(requests[0].init?.headers).get("content-type")).toBe("text/plain");
});
it("honors bounded Retry-After values", async () => {
  const result = await deliver(
    { name: "Chat", type: "discord", url: "https://example.com" },
    { status: "down" },
    "event",
    provider(new Response("limited", { status: 429, headers: { "retry-after": "120" } }), []),
  );
  expect(result).toEqual({ ok: false, status: 429, retryAfter: 120 });
});
