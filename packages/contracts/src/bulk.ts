import { z } from "zod";
export const bulkPauseInput = z
  .object({
    monitorIds: z
      .array(z.string().uuid())
      .min(1)
      .max(100)
      .refine((ids) => new Set(ids).size === ids.length, "Choose each monitor only once"),
    paused: z.boolean(),
  })
  .strict();
