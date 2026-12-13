import type { ChannelInput } from "@ispeachy/contracts";
import { publicUrl, validateDns, boundedText } from "@ispeachy/probes";
export async function deliver(
  config: ChannelInput,
  payload: unknown,
  id: string,
  fetcher: typeof fetch = fetch,
) {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  let url: string,
    body: string,
    headers: Record<string, string> = { "content-type": "application/json", "idempotency-key": id };
  switch (config.type) {
    case "telegram":
      url = "https://api.telegram.org/bot" + config.token + "/sendMessage";
      body = JSON.stringify({ chat_id: config.chatId, text });
      break;
    case "slack":
      url = config.url!;
      body = JSON.stringify({ text });
      break;
    case "discord":
      url = config.url!;
      body = JSON.stringify({ content: text });
      break;
    case "ntfy":
      url =
        config.url!.replace(/\/$/, "") +
        (config.topic ? "/" + encodeURIComponent(config.topic) : "");
      body = text;
      headers["content-type"] = "text/plain";
      if (config.token) headers.authorization = "Bearer " + config.token;
      break;
    default:
      url = config.url!;
      body = text;
      if (config.secret) {
        const key = await crypto.subtle.importKey(
          "raw",
          new TextEncoder().encode(config.secret),
          { name: "HMAC", hash: "SHA-256" },
          false,
          ["sign"],
        );
        const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
        headers["x-ispeachy-signature"] =
          "sha256=" +
          Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, "0")).join("");
      }
  }
  const target = publicUrl(url);
  // Injected Node/Cloudflare transports enforce their own destination policy.
  // Only the raw default fetcher needs a separate preflight here.
  if (fetcher === fetch) await validateDns(target, fetcher);
  const response = await fetcher(target, {
    method: "POST",
    headers,
    body,
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  await boundedText(response, 16384);
  if (!response.ok) {
    const retryAfter = Number(response.headers.get("retry-after"));
    return {
      ok: false,
      status: response.status,
      retryAfter: Number.isFinite(retryAfter) ? Math.min(3600, Math.max(0, retryAfter)) : 0,
    };
  }
  return { ok: true, retryAfter: 0 };
}
