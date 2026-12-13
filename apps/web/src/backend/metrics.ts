import type { MonitorView } from "@ispeachy/contracts";
export type PublicMonitorState = Pick<
  MonitorView,
  "id" | "status" | "paused" | "lastChecked" | "latency"
>;
function label(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "");
}
export function statusMetrics(rows: PublicMonitorState[], missing: number, now: number) {
  const stateLines: string[] = [],
    latencyLines: string[] = [],
    timestampLines: string[] = [];
  const states = ["up", "down", "pending", "stale", "maintenance", "paused"] as const;
  for (const row of rows) {
    const id = label(row.id);
    const validTime =
      row.lastChecked !== null &&
      Number.isFinite(row.lastChecked) &&
      row.lastChecked >= 0 &&
      row.lastChecked <= now;
    const state = row.paused
      ? "paused"
      : row.status === "maintenance"
        ? "maintenance"
        : row.status === "pending"
          ? "pending"
          : !validTime
            ? "stale"
            : row.status === "up" || row.status === "down"
              ? row.status
              : "stale";
    for (const value of states)
      stateLines.push(
        `ispeachy_monitor_state{monitor_id="${id}",state="${value}"} ${state === value ? 1 : 0}`,
      );
    if (validTime) {
      timestampLines.push(
        `ispeachy_monitor_last_check_timestamp_seconds{monitor_id="${id}"} ${row.lastChecked! / 1000}`,
      );
      if (
        (state === "up" || state === "down") &&
        row.latency !== null &&
        Number.isFinite(row.latency) &&
        row.latency >= 0 &&
        row.latency <= 30000
      )
        latencyLines.push(
          `ispeachy_monitor_latency_seconds{monitor_id="${id}"} ${row.latency / 1000}`,
        );
    }
  }
  // Keep each metric family contiguous, with HELP/TYPE before its samples.
  return [
    "# HELP ispeachy_page_missing_monitors Selected monitor records that are missing.",
    "# TYPE ispeachy_page_missing_monitors gauge",
    "ispeachy_page_missing_monitors " + Math.max(0, missing),
    "# HELP ispeachy_page_monitors Selected monitor records currently present.",
    "# TYPE ispeachy_page_monitors gauge",
    "ispeachy_page_monitors " + rows.length,
    "# HELP ispeachy_monitor_state One-hot current observed state, including paused and unknown coverage.",
    "# TYPE ispeachy_monitor_state gauge",
    ...stateLines,
    "# HELP ispeachy_monitor_latency_seconds Latest fresh target latency in seconds; omitted without a valid measurement.",
    "# TYPE ispeachy_monitor_latency_seconds gauge",
    ...latencyLines,
    "# HELP ispeachy_monitor_last_check_timestamp_seconds Last observation time as Unix seconds.",
    "# TYPE ispeachy_monitor_last_check_timestamp_seconds gauge",
    ...timestampLines,
    "",
  ].join("\n");
}
