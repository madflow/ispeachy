import { z } from "zod";

const calendarDate = z
  .string()
  .regex(/^[1-9]\d{3}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(value + "T00:00:00Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, "Enter a valid calendar date");

export const maintenanceRecurrence = z
  .object({
    timeZone: z
      .string()
      .min(1)
      .max(100)
      .refine((zone) => {
        try {
          if (zone.startsWith("+") || zone.startsWith("-")) return false;
          new Intl.DateTimeFormat("en-US", { timeZone: zone });
          return true;
        } catch {
          return false;
        }
      }, "Enter a valid IANA timezone, such as Europe/Berlin or UTC"),
    weekdays: z
      .array(z.number().int().min(0).max(6))
      .min(1)
      .max(7)
      .refine((days) => new Set(days).size === days.length, "Select each weekday only once"),
    startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    durationMinutes: z.number().int().min(1).max(1440),
    startDate: calendarDate,
    endDate: calendarDate.nullable().default(null),
  })
  .strict()
  .refine((rule) => rule.endDate === null || rule.endDate >= rule.startDate, {
    message: "Last start date must be on or after first start date",
    path: ["endDate"],
  });
export type MaintenanceRecurrence = z.infer<typeof maintenanceRecurrence>;

export const maintenanceInput = z
  .object({
    title: z.string().trim().min(1).max(120),
    startsAt: z.number().int().min(0).max(8640000000000000).nullable().optional(),
    endsAt: z.number().int().min(0).max(8640000000000000).nullable().optional(),
    monitorIds: z.array(z.string().uuid()).min(1).max(100),
    recurrence: maintenanceRecurrence.nullable().optional(),
    enabled: z.boolean().default(true),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.recurrence) {
      if (value.startsAt != null || value.endsAt != null)
        context.addIssue({
          code: "custom",
          path: ["recurrence"],
          message: "Recurring schedules use local time, not UTC start/end timestamps",
        });
      return;
    }
    if (value.startsAt == null)
      context.addIssue({
        code: "custom",
        path: ["startsAt"],
        message: "Enter a valid date and time.",
      });
    if (value.endsAt == null)
      context.addIssue({
        code: "custom",
        path: ["endsAt"],
        message: "Enter a valid date and time.",
      });
    if (
      value.startsAt != null &&
      value.endsAt != null &&
      (value.endsAt <= value.startsAt || value.endsAt - value.startsAt > 31 * 86400000)
    )
      context.addIssue({
        code: "custom",
        path: ["endsAt"],
        message: "End time must be after start time and no more than 31 days later",
      });
  });
export type MaintenanceInput = z.infer<typeof maintenanceInput>;
export type MaintenanceView = {
  id: string;
  title: string;
  startsAt: number | null;
  endsAt: number | null;
  monitorIds: string[];
  recurrence: MaintenanceRecurrence | null;
  enabled: boolean;
};
