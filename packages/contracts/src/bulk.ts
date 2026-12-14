import { z } from "zod";

const monitorIds = z
  .array(z.string().uuid())
  .min(1)
  .max(100)
  .refine((ids) => new Set(ids).size === ids.length, "Choose each monitor only once");

export const bulkPauseInput = z.object({ monitorIds, paused: z.boolean() }).strict();
export const bulkGroupInput = z
  .object({
    monitorIds,
    groupName: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .regex(/^[^\p{Cc}]+$/u)
      .nullable(),
  })
  .strict();
