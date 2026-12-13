import { expect, it } from "vitest";
import { statusMetrics, type PublicMonitorState } from "./metrics";
const up: PublicMonitorState = {
  id: "one",
  status: "up",
  paused: false,
  lastChecked: 1000,
  latency: 123,
};
it("emits Prometheus one-hot gauges and seconds, without pretending unknown is DOWN", () => {
  const text = statusMetrics(
    [up, { ...up, id: "stale", status: "stale" }, { ...up, id: "paused", paused: true }],
    2,
    2000,
  );
  expect(text).toContain('ispeachy_monitor_state{monitor_id="one",state="up"} 1\n');
  expect(text).toContain('ispeachy_monitor_state{monitor_id="stale",state="stale"} 1\n');
  expect(text).toContain('ispeachy_monitor_state{monitor_id="paused",state="paused"} 1\n');
  expect(text).toContain('ispeachy_monitor_latency_seconds{monitor_id="one"} 0.123\n');
  expect(text).not.toContain('ispeachy_monitor_latency_seconds{monitor_id="stale"}');
  expect(text).not.toContain('ispeachy_monitor_latency_seconds{monitor_id="paused"}');
  expect(text).toContain("ispeachy_page_missing_monitors 2\n");
  expect(text).toContain('ispeachy_monitor_last_check_timestamp_seconds{monitor_id="one"} 1\n');
  expect(text.endsWith("\n")).toBe(true);
});
it("escapes label quotes/backslashes/newlines and does not emit invalid timing values", () => {
  const text = statusMetrics(
    [
      { ...up, id: 'bad"\\\nINJECTED 1', latency: Infinity },
      { ...up, id: "never", lastChecked: null },
      { ...up, id: "future", lastChecked: 3000 },
    ],
    0,
    2000,
  );
  expect(text.split("\n").some((line) => line.startsWith("INJECTED"))).toBe(false);
  expect(text).not.toContain("Infinity");
  expect(text).not.toContain("NaN");
  expect(text).not.toContain('ispeachy_monitor_latency_seconds{monitor_id="never"}');
  expect(text).not.toContain('ispeachy_monitor_last_check_timestamp_seconds{monitor_id="future"}');
  expect(text).toContain('monitor_id="future",state="stale"} 1');
});
it("emits bounded empty-page gauges and preserves pending and maintenance states", () => {
  expect(statusMetrics([], 0, 2000)).toContain("ispeachy_page_monitors 0\n");
  const text = statusMetrics(
    [
      { ...up, id: "pending", status: "pending", lastChecked: null },
      { ...up, id: "work", status: "maintenance" },
    ],
    0,
    2000,
  );
  expect(text).toContain('monitor_id="pending",state="pending"} 1');
  expect(text).toContain('monitor_id="work",state="maintenance"} 1');
});

it("keeps metric families contiguous with bounded per-monitor cardinality", () => {
  const text = statusMetrics(
    Array.from({ length: 100 }, (_, i) => ({ ...up, id: String(i) })),
    0,
    2000,
  );
  const samples = text.split("\n").filter((line) => line && !line.startsWith("#"));
  expect(samples).toHaveLength(802);
  const groups = samples
    .map((line) => line.split(/[ {]/)[0]!)
    .filter((name, i, names) => i === 0 || name !== names[i - 1]);
  expect(groups).toEqual([
    "ispeachy_page_missing_monitors",
    "ispeachy_page_monitors",
    "ispeachy_monitor_state",
    "ispeachy_monitor_latency_seconds",
    "ispeachy_monitor_last_check_timestamp_seconds",
  ]);
});
