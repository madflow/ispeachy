import { z } from "zod";

const pointer = z
  .string()
  .max(512)
  .refine(
    (value) =>
      value === "" ||
      (value.startsWith("/") && !/~(?:[^01]|$)/.test(value) && value.split("/").length <= 33),
    "Use a JSON Pointer such as /status or /items/0/healthy (empty selects the root)",
  );
export const jsonAssertionInput = z.discriminatedUnion("operator", [
  z.object({ pointer, operator: z.enum(["exists", "notExists"]) }).strict(),
  z
    .object({
      pointer,
      operator: z.enum(["equals", "notEquals"]),
      value: z.union([z.string().max(1024), z.number(), z.boolean(), z.null()]),
    })
    .strict(),
]);
export type JsonAssertion = z.infer<typeof jsonAssertionInput>;
