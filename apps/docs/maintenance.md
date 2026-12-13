# Maintenance schedules

Checks continue during maintenance. Matching observations are stored as maintenance coverage, excluded from the uptime denominator, and do not open or recover incidents. Queued notifications are also suppressed by the existing maintenance rules.

## One-off or recurring

Under **Maintenance**, choose **Schedule maintenance**:

- **One-off:** enter start/end times in your browser's timezone; these are stored as UTC timestamps. The maximum window is 31 days.
- **Recurring:** select an IANA timezone (for example, `Europe/Berlin`, `America/New_York`, or `UTC`), weekdays, local start time, and duration of 1–1,440 **wall-clock minutes**. Select all seven weekdays for daily maintenance.
- Choose a first start date and optionally a last start date. These are calendar dates in the selected timezone, not UTC dates.
- Select the monitors to maintain.

Use **Edit** to change a window, including converting between one-off and recurring. **Pause/Resume** affects only the maintenance schedule, never the monitors. **Delete** requires confirmation and removes the schedule, not its monitors or history. Changes affect subsequent maintenance evaluations; they do not rewrite historical observations or resurrect cancelled notifications.

Overlapping enabled schedules are combined: any matching window keeps a selected monitor in maintenance. Disabling one overlapping schedule does not end another.

There is a 100-record installation limit, including paused and expired schedules. Delete unused records to free capacity.

## Overnight windows and daylight saving

Weekdays and date bounds refer to the day on which a window **starts**. A Friday 23:30 window lasting 120 wall-clock minutes also covers Saturday until 01:30. A last start date of Friday still permits that overnight coverage.

Recurring schedules match local calendar time:

- The start is inclusive; the end is exclusive.
- Missing spring-forward minutes do not occur. A 02:00–02:30 window is absent if that interval is skipped. If only part of a window is skipped, its remaining local minutes still match.
- Repeated fall-back minutes match **both** occurrences. If the clock rolls outside the configured local interval and later enters it again, maintenance follows those local-time boundaries.
- Consequently, elapsed UTC duration can differ from the configured wall-clock duration, and a repeated-hour window can have separate matching spans. Use `UTC` if you require fixed elapsed-time behavior without daylight-saving changes.

Use UTC for recurring windows that must not shift with daylight saving time.

## API

Authenticated `POST /api/v1/maintenance` creates a window; `PUT /api/v1/maintenance/:id` replaces its configuration. Example recurring body:

```json
{
  "title": "Weekly deployments",
  "monitorIds": ["00000000-0000-4000-8000-000000000001"],
  "enabled": true,
  "recurrence": {
    "timeZone": "Europe/Berlin",
    "weekdays": [1, 3, 5],
    "startTime": "23:30",
    "durationMinutes": 120,
    "startDate": "2026-11-07",
    "endDate": null
  }
}
```

Weekdays are 0 = Sunday through 6 = Saturday. Send actual monitor IDs. For one-off windows, omit `recurrence` (or set it to `null`) and supply `startsAt` and `endsAt` as integer Unix milliseconds. Recurring windows must not also contain non-null UTC start/end timestamps.

- `GET /api/v1/maintenance` returns records with `enabled`, `recurrence`, and nullable `startsAt`/`endsAt`. Recurring records have null UTC timestamps.
- `PATCH /api/v1/maintenance/:id` with `{"enabled": false}` pauses a schedule; `true` resumes it.
- `DELETE /api/v1/maintenance/:id` removes it.
- Unknown schedule fields are rejected. Invalid recurring fields receive bounded, sanitized inline validation errors.
