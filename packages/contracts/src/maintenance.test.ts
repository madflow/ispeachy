import { describe, expect, it } from "vitest";
import { maintenanceInput, maintenanceRecurrence } from "./maintenance";
import { validationIssues } from "./validation";
const recurrence = {
  timeZone: "Europe/Berlin",
  weekdays: [1, 3, 5],
  startTime: "23:30",
  durationMinutes: 120,
  startDate: "2026-11-07",
  endDate: null,
};
const input = { title: "Deployments", monitorIds: [crypto.randomUUID()], recurrence };
describe("maintenance contracts", () => {
  it("accepts legacy windows and daily/weekly recurring schedules", () => {
    expect(
      maintenanceInput.parse({
        title: "Legacy",
        monitorIds: input.monitorIds,
        startsAt: 1,
        endsAt: 2,
      }).enabled,
    ).toBe(true);
    expect(maintenanceInput.parse(input).recurrence).toEqual(recurrence);
    expect(
      maintenanceRecurrence.parse({
        ...recurrence,
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        durationMinutes: 1440,
      }),
    ).toBeTruthy();
  });
  it.each([
    { timeZone: "not-a-zone" },
    { timeZone: "+01:00" },
    { weekdays: [] },
    { weekdays: [1, 1] },
    { weekdays: [7] },
    { weekdays: [1.5] },
    { startTime: "24:00" },
    { startTime: "2:00" },
    { durationMinutes: 0 },
    { durationMinutes: 1441 },
    { durationMinutes: 1.5 },
    { startDate: "2026-02-30" },
    { startDate: "0001-01-01" },
    { endDate: "2026-11-06" },
    { endDate: "2026-13-01" },
  ])("rejects invalid rule %j", (changes) => {
    expect(
      maintenanceInput.safeParse({ ...input, recurrence: { ...recurrence, ...changes } }).success,
    ).toBe(false);
  });
  it("requires one-off timestamps and rejects mixed timing models", () => {
    expect(
      maintenanceInput.safeParse({ title: "Missing", monitorIds: input.monitorIds }).success,
    ).toBe(false);
    expect(maintenanceInput.safeParse({ ...input, startsAt: 1, endsAt: 2 }).success).toBe(false);
    expect(maintenanceInput.safeParse({ ...input, startsAt: null, endsAt: null }).success).toBe(
      true,
    );
    expect(
      maintenanceInput.safeParse({
        ...input,
        recurrence: null,
        startsAt: 1,
        endsAt: 1 + 32 * 86400000,
      }).success,
    ).toBe(false);
  });
  it("preserves reviewed nested field paths without echoing submitted secrets/unknown keys", () => {
    const result = maintenanceInput.safeParse({
      ...input,
      recurrence: { ...recurrence, timeZone: "private-secret", weekdays: [] },
    });
    if (result.success) throw new Error("Expected validation error");
    const details = validationIssues(result.error);
    expect(details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: ["recurrence", "timeZone"] }),
        expect.objectContaining({ path: ["recurrence", "weekdays"] }),
      ]),
    );
    expect(JSON.stringify(details)).not.toContain("private-secret");
    const strict = maintenanceInput.safeParse({
      ...input,
      recurrence: { ...recurrence, "private-secret": "private-value" },
    });
    if (strict.success) throw new Error("Expected validation error");
    expect(JSON.stringify(validationIssues(strict.error))).not.toContain("private");
  });
});
