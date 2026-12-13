import type { MaintenanceRecurrence } from "@ispeachy/contracts";

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string) {
  let result = formatters.get(zone);
  if (!result) {
    result = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      calendar: "gregory",
      numberingSystem: "latn",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    // Bounded cache of immutable formatters, never request or monitor data.
    if (formatters.size === 32) formatters.delete(formatters.keys().next().value!);
    formatters.set(zone, result);
  }
  return result;
}

/** Membership in a local wall-clock interval, including overnight windows.
 * Missing DST minutes never occur; repeated minutes match both occurrences.
 * Date bounds and weekdays apply to the date on which the interval starts.
 */
export function recurringMaintenanceActive(rule: MaintenanceRecurrence, now: number): boolean {
  if (!Number.isFinite(now)) return false;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = formatter(rule.timeZone).formatToParts(now);
  } catch {
    return false;
  }
  const value = (name: string) => Number(parts.find((part) => part.type === name)?.value);
  const localDay = Date.UTC(value("year"), value("month") - 1, value("day"));
  const minute = value("hour") * 60 + value("minute");
  const [hour, minutes] = rule.startTime.split(":").map(Number);
  const start = hour! * 60 + minutes!;
  // At most 24 hours: only today's and yesterday's starts can cover now.
  for (const offset of [0, 1]) {
    const elapsed = minute - start + offset * 1440;
    if (elapsed < 0 || elapsed >= rule.durationMinutes) continue;
    const day = new Date(localDay - offset * 86400000);
    const date = day.toISOString().slice(0, 10);
    if (
      date >= rule.startDate &&
      (rule.endDate === null || date <= rule.endDate) &&
      rule.weekdays.includes(day.getUTCDay())
    )
      return true;
  }
  return false;
}
