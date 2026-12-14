import type { MonitorView, Status } from "@ispeachy/contracts";
export function filterMonitors(
  items: MonitorView[],
  search: string,
  tag: string | null,
  status: Status | "paused" | "all",
  group: string | null = null,
) {
  const term = search.trim().toLowerCase();
  return items.filter(
    (m) =>
      (!term || [m.name, m.type, ...m.tags].some((value) => value.toLowerCase().includes(term))) &&
      (group === null || (m.groupName ?? "") === group) &&
      (tag === null || m.tags.includes(tag)) &&
      (status === "all" || (status === "paused" ? m.paused : !m.paused && m.status === status)),
  );
}

const priority = ["down", "stale", "pending", "maintenance", "up", "paused"] as const;

export function monitorGroups(items: MonitorView[]) {
  const groups = new Map<string, { count: number; status: Status | "paused" }>();
  for (const m of items) {
    if (!m.groupName) continue;
    const group = groups.get(m.groupName) ?? { count: 0, status: "paused" };
    group.count++;
    const status = m.paused ? "paused" : m.status === "up" && !m.lastChecked ? "pending" : m.status;
    if (priority.indexOf(status) < priority.indexOf(group.status)) group.status = status;
    groups.set(m.groupName, group);
  }
  return groups;
}
