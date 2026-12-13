import { expect, it } from "vitest";
import { monitorDependenciesInput } from "./dependencies";
it("accepts empty or bounded distinct parent IDs", () => {
  expect(monitorDependenciesInput.parse({ parentIds: [] })).toEqual({ parentIds: [] });
  const parentIds = Array.from({ length: 10 }, () => crypto.randomUUID());
  expect(monitorDependenciesInput.parse({ parentIds }).parentIds).toHaveLength(10);
});
it.each([
  {},
  { parentIds: ["not-an-id"] },
  { parentIds: Array.from({ length: 11 }, () => crypto.randomUUID()) },
  { parentIds: [], agentId: crypto.randomUUID() },
  { parentIds: null },
])("rejects malformed dependency mutations: %j", (input) => {
  expect(monitorDependenciesInput.safeParse(input).success).toBe(false);
});
it("rejects duplicate parent IDs", () => {
  const id = crypto.randomUUID();
  expect(monitorDependenciesInput.safeParse({ parentIds: [id, id] }).success).toBe(false);
});
