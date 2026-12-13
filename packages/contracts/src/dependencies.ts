import { z } from "zod";
export const monitorDependenciesInput = z
  .object({
    parentIds: z
      .array(z.string().uuid())
      .max(10)
      .refine((ids) => new Set(ids).size === ids.length, "Choose each parent only once"),
  })
  .strict();
export type MonitorDependenciesView = { parentIds: string[]; blockingIds: string[] };
