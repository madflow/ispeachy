import { z } from "zod";
export const websocketText = z
  .string()
  .max(4096)
  .refine(
    (value) => value.length <= 4096 && new TextEncoder().encode(value).length <= 4096,
    "WebSocket text must be at most 4096 UTF-8 bytes",
  )
  .refine(
    (value) => !/[\uD800-\uDFFF]/u.test(value),
    "Enter valid Unicode text without unpaired surrogates",
  );
export const websocketResultSchema = z
  .object({
    state: z.enum([
      "connected",
      "matched",
      "mismatch",
      "binary",
      "closed",
      "handshake",
      "connection",
      "tls",
      "timeout",
      "protocol",
    ]),
  })
  .strict();
export type WebSocketResult = z.infer<typeof websocketResultSchema>;
export function summarizeWebSocket(
  result: WebSocketResult,
  config: { wsMode: "handshake" | "message" },
) {
  if (
    (result.state === "connected" && config.wsMode !== "handshake") ||
    (["matched", "mismatch", "binary"].includes(result.state) && config.wsMode !== "message")
  )
    return null;
  const messages: Record<WebSocketResult["state"], string> = {
    connected: "WebSocket handshake established",
    matched: "WebSocket message matched",
    mismatch: "WebSocket message assertion failed",
    binary: "WebSocket expected a text message",
    closed: "WebSocket closed before the expected message",
    handshake: "WebSocket handshake rejected",
    connection: "WebSocket connection failed",
    tls: "WebSocket TLS verification or handshake failed",
    timeout: "WebSocket check timed out",
    protocol: "WebSocket protocol failure",
  };
  return {
    ok: result.state === "connected" || result.state === "matched",
    message: messages[result.state],
  };
}
