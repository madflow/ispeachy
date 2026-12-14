import { expect, it } from "vitest";
import type { MonitorView } from "@ispeachy/contracts";
import { filterMonitors, monitorGroups } from "./monitor-filters";
const base: MonitorView = {
  id: "one",
  name: "Frontend",
  type: "http",
  groupName: null,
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
it("summarizes the whole group before filtering and ignores paused failures", () => {
  const members = items.map((m) => ({ ...m, groupName: "Service" }));
  expect(monitorGroups(members).get("Service")).toEqual({ count: 3, status: "down" });
  expect(filterMonitors([...members, base], "Frontend", null, "up", "Service")).toEqual([
    members[0],
  ]);
  expect(filterMonitors([...members, base], "", null, "all", "")).toEqual([base]);
  const paused = members.map((m) => ({ ...m, paused: true }));
  expect(monitorGroups(paused).get("Service")?.status).toBe("paused");
  for (const status of ["up", "maintenance", "pending", "stale"] as const) {
    expect(
      monitorGroups([...paused, members[0]!, { ...members[1]!, status }]).get("Service")?.status,
    ).toBe(status);
  }
});
it("combines case-insensitive name/type/tag search with exact tag and status filters", () => {
  expect(filterMonitors(items, "TCP", null, "all").map((m) => m.id)).toEqual(["two"]);
  expect(filterMonitors(items, " PRODUCTION ", "production", "up").map((m) => m.id)).toEqual([
    "one",
  ]);
  expect(filterMonitors(items, "", "production", "paused").map((m) => m.id)).toEqual(["three"]);
  expect(filterMonitors(items, "", "backend", "up")).toEqual([]);
  expect(filterMonitors(items, "", null, "all")).toHaveLength(3);
});
