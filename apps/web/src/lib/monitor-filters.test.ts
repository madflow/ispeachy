import { expect, it } from "vitest";
import type { MonitorView } from "@ispeachy/contracts";
import { filterMonitors } from "./monitor-filters";
const base: MonitorView = {
  id: "one",
  name: "Frontend",
  type: "http",
  tags: ["production"],
  paused: false,
  status: "up",
  latency: 1,
  lastChecked: 1,
  message: "OK",
  interval: 60,
  agentId: null,
};
const items = [
  base,
  {
    ...base,
    id: "two",
    name: "Database",
    type: "tcp" as const,
    tags: ["backend"],
    status: "down" as const,
  },
  { ...base, id: "three", name: "Old frontend", paused: true },
];
it("combines case-insensitive name/type/tag search with exact tag and status filters", () => {
  expect(filterMonitors(items, "TCP", null, "all").map((m) => m.id)).toEqual(["two"]);
  expect(filterMonitors(items, " PRODUCTION ", "production", "up").map((m) => m.id)).toEqual([
    "one",
  ]);
  expect(filterMonitors(items, "", "production", "paused").map((m) => m.id)).toEqual(["three"]);
  expect(filterMonitors(items, "", "backend", "up")).toEqual([]);
  expect(filterMonitors(items, "", null, "all")).toHaveLength(3);
});
