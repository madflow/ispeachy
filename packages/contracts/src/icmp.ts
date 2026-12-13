import { z } from "zod";
export const icmpResultSchema = z
  .object({
    state: z.enum(["reply", "no-reply"]),
    roundTripMs: z.number().min(0).max(10000).nullable(),
  })
  .strict()
  .refine((result) => (result.state === "reply") === (result.roundTripMs !== null), {
    message: "ICMP reply timing does not match the result state",
  });
export type IcmpResult = z.infer<typeof icmpResultSchema>;
export function summarizeIcmp(result: IcmpResult) {
  return {
    ok: result.state === "reply",
    latency: result.roundTripMs,
    message: result.state === "reply" ? "ICMP echo reply received" : "ICMP echo reply not received",
  };
}
