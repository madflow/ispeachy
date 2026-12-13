import { describe, expect, it } from "vitest";
import type { MaintenanceRecurrence } from "@ispeachy/contracts";
import { recurringMaintenanceActive } from "./maintenance";
const rule: MaintenanceRecurrence = {
  timeZone: "UTC",
  weekdays: [0, 1, 2, 3, 4, 5, 6],
  startTime: "02:00",
  durationMinutes: 60,
  startDate: "2026-01-01",
  endDate: null,
};
const active = (at: string, changes: Partial<MaintenanceRecurrence> = {}) =>
  recurringMaintenanceActive({ ...rule, ...changes }, Date.parse(at));

describe("recurring wall-clock maintenance", () => {
  it("uses inclusive starts and exclusive ends at minute boundaries", () => {
    expect(active("2026-11-07T01:59:59Z")).toBe(false);
    expect(active("2026-11-07T02:00:00Z")).toBe(true);
    expect(active("2026-11-07T02:59:59Z")).toBe(true);
    expect(active("2026-11-07T03:00:00Z")).toBe(false);
  });
  it("restricts weekdays and inclusive first/last start dates", () => {
    const changes = { weekdays: [6], startDate: "2026-11-07", endDate: "2026-11-07" };
    expect(active("2026-10-31T02:30:00Z", changes)).toBe(false);
    expect(active("2026-11-07T02:30:00Z", changes)).toBe(true);
    expect(active("2026-11-08T02:30:00Z", changes)).toBe(false);
    expect(active("2026-11-14T02:30:00Z", changes)).toBe(false);
  });
  it("attributes overnight coverage to the starting weekday/date", () => {
    const changes = {
      startTime: "23:30",
      durationMinutes: 120,
      weekdays: [5],
      startDate: "2026-11-06",
      endDate: "2026-11-06",
    };
    expect(active("2026-11-06T23:29:59Z", changes)).toBe(false);
    expect(active("2026-11-07T00:30:00Z", changes)).toBe(true);
    expect(active("2026-11-07T01:30:00Z", changes)).toBe(false);
    expect(active("2026-11-08T00:30:00Z", changes)).toBe(false);
  });
  it("handles midnight, year boundaries and full-day schedules", () => {
    expect(
      active("2027-01-01T00:30:00Z", {
        startTime: "23:00",
        durationMinutes: 120,
        startDate: "2026-12-31",
        endDate: "2026-12-31",
      }),
    ).toBe(true);
    expect(active("2026-11-07T01:59:59Z", { durationMinutes: 1440 })).toBe(true);
    expect(active("2026-01-01T01:59:59Z", { durationMinutes: 1440 })).toBe(false);
    expect(active("2026-01-01T02:00:00Z", { durationMinutes: 1440 })).toBe(true);
  });
  it("uses the selected timezone instead of the executor's timezone", () => {
    expect(active("2026-07-07T00:30:00Z", { timeZone: "Europe/Berlin" })).toBe(true);
    expect(active("2026-12-07T00:30:00Z", { timeZone: "Europe/Berlin" })).toBe(false);
    expect(active("2026-12-07T01:30:00Z", { timeZone: "Europe/Berlin" })).toBe(true);
  });
  it("supports non-hour offsets and a different local calendar date", () => {
    const changes = {
      timeZone: "Asia/Kathmandu",
      startTime: "00:15",
      durationMinutes: 30,
      weekdays: [6],
      startDate: "2026-11-07",
      endDate: "2026-11-07",
    };
    expect(active("2026-11-06T18:30:00Z", changes)).toBe(true);
    expect(active("2026-11-06T19:00:00Z", changes)).toBe(false);
  });
  it("matches both occurrences of repeated DST minutes", () => {
    const changes = { timeZone: "Europe/Berlin", durationMinutes: 30, weekdays: [0] };
    expect(active("2026-10-25T00:15:00Z", changes)).toBe(true);
    expect(active("2026-10-25T00:45:00Z", changes)).toBe(false);
    expect(active("2026-10-25T01:15:00Z", changes)).toBe(true);
    expect(active("2026-10-25T01:30:00Z", changes)).toBe(false);
  });
  it("does not invent spring-forward minutes; surviving window minutes still match", () => {
    const changes = { timeZone: "Europe/Berlin", durationMinutes: 30, weekdays: [0] };
    expect(active("2026-03-29T00:45:00Z", changes)).toBe(false);
    expect(active("2026-03-29T01:15:00Z", changes)).toBe(false);
    expect(
      active("2026-03-29T01:00:00Z", { ...changes, startTime: "02:30", durationMinutes: 60 }),
    ).toBe(true);
    expect(
      active("2026-03-29T01:30:00Z", { ...changes, startTime: "02:30", durationMinutes: 60 }),
    ).toBe(false);
  });
  it("handles a US DST change and full-day windows over 23/25-hour days", () => {
    expect(
      active("2026-11-01T05:15:00Z", {
        timeZone: "America/New_York",
        startTime: "01:00",
        durationMinutes: 30,
      }),
    ).toBe(true);
    expect(
      active("2026-11-01T06:15:00Z", {
        timeZone: "America/New_York",
        startTime: "01:00",
        durationMinutes: 30,
      }),
    ).toBe(true);
    for (const at of [
      "2026-03-29T00:00:00Z",
      "2026-03-29T01:30:00Z",
      "2026-10-25T00:30:00Z",
      "2026-10-25T01:30:00Z",
    ])
      expect(
        active(at, { timeZone: "Europe/Berlin", startTime: "00:00", durationMinutes: 1440 }),
      ).toBe(true);
  });
  it("fails safely for invalid times/zones and bounds the formatter cache", () => {
    expect(recurringMaintenanceActive(rule, NaN)).toBe(false);
    expect(active("2026-11-07T02:00:00Z", { timeZone: "invalid" })).toBe(false);
    for (const timeZone of Intl.supportedValuesOf("timeZone").slice(0, 40))
      expect(typeof active("2026-11-07T02:00:00Z", { timeZone })).toBe("boolean");
    expect(active("2026-11-07T02:00:00Z")).toBe(true);
  });
});
