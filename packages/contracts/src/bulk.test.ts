import { expect, it } from "vitest";
import { bulkPauseInput } from "./bulk";
it("accepts a bounded distinct snapshot and explicit pause/resume", () => {
  const monitorIds = Array.from({ length: 100 }, () => crypto.randomUUID());
  expect(bulkPauseInput.parse({ monitorIds, paused: true }).monitorIds).toHaveLength(100);
  expect(bulkPauseInput.parse({ monitorIds: [monitorIds[0]], paused: false }).paused).toBe(false);
});
it.each([
  { monitorIds: [], paused: true },
  { monitorIds: ["bad"], paused: false },
  { monitorIds: Array.from({ length: 101 }, () => crypto.randomUUID()), paused: true },
  { monitorIds: [crypto.randomUUID()] },
  { monitorIds: [crypto.randomUUID()], paused: true, agentId: null },
])("rejects invalid bulk action %j", (input) =>
  expect(bulkPauseInput.safeParse(input).success).toBe(false),
);
it("rejects duplicate IDs", () => {
  const id = crypto.randomUUID();
  expect(bulkPauseInput.safeParse({ monitorIds: [id, id], paused: true }).success).toBe(false);
});
