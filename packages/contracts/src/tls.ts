import { z } from "zod";

const certificateTime = z.number().int().min(0).max(8640000000000000);
export const tlsResultSchema = z.discriminatedUnion("state", [
  z
    .object({
      state: z.literal("verified"),
      validFrom: certificateTime,
      validUntil: certificateTime,
    })
    .refine((v) => v.validUntil > v.validFrom, "Invalid certificate validity interval"),
  z.object({
    state: z.enum([
      "invalid",
      "hostname",
      "expired",
      "not-yet-valid",
      "connection",
      "timeout",
      "handshake",
    ]),
  }),
]);
export type TlsResult = z.infer<typeof tlsResultSchema>;

// Shared by native execution and agent ingestion: never trust agent diagnostic text or thresholds.
export function summarizeTls(
  result: TlsResult,
  config: { tlsWarnDays: number; tlsFailDays: number },
  observedAt: number,
) {
  const messages = {
    invalid: "TLS certificate chain is not trusted",
    hostname: "TLS certificate hostname mismatch",
    expired: "TLS certificate expired",
    "not-yet-valid": "TLS certificate is not yet valid",
    connection: "TLS connection failed",
    timeout: "TLS handshake timed out",
    handshake: "TLS handshake failed",
  };
  if (result.state !== "verified") return { ok: false, message: messages[result.state] };
  if (result.validFrom > observedAt) return { ok: false, message: messages["not-yet-valid"] };
  const remaining = result.validUntil - observedAt;
  if (remaining <= 0) return { ok: false, message: messages.expired };
  const days = Math.ceil(remaining / 86400000),
    expires = `certificate expires in ${days} day${days === 1 ? "" : "s"}`;
  if (remaining <= config.tlsFailDays * 86400000)
    return { ok: false, message: `TLS expiry threshold reached: ${expires}` };
  if (remaining <= config.tlsWarnDays * 86400000)
    return { ok: true, message: `TLS expiry warning: ${expires}` };
  return {
    ok: true,
    message: `TLS certificate valid; expires in ${days} day${days === 1 ? "" : "s"}`,
  };
}
