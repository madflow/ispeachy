import type { MonitorView, Status } from "@ispeachy/contracts";
export function filterMonitors(
  items: MonitorView[],
  search: string,
  tag: string | null,
  status: Status | "paused" | "all",
) {
  const term = search.trim().toLowerCase();
  return items.filter(
    (m) =>
      (!term || [m.name, m.type, ...m.tags].some((value) => value.toLowerCase().includes(term))) &&
      (tag === null || m.tags.includes(tag)) &&
      (status === "all" || (status === "paused" ? m.paused : !m.paused && m.status === status)),
  );
}
