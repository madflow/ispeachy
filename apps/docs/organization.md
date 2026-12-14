# Monitor organization and bulk controls

Enter comma-separated **Tags** when creating or editing a monitor. In **Monitors**, use the following controls:

- Case-insensitive search across names, protocol types and tags.
- Exact tag filtering and operational-status filtering, combined with search.
- A separate **Paused** filter; ordinary status filters exclude paused monitors.
- Accessible per-monitor selection and **Select visible monitors**.
- **Pause selected** and **Resume selected**, with selected/shown counts.

Changing search, tag, group or status or navigating clears selection. Only currently visible, existing IDs are sent in the action snapshot; hidden monitors are never implicitly included. Filters do not change checks. Pausing/resuming is reversible and uses existing pause semantics, preserving target configuration, assignments, tags, incident/history data and alert dependencies. A changed monitor's old lease is invalidated; resumed checks run on a subsequent schedule.

Select up to 100 distinct monitors per action. The list shows at most 100 records. **Select visible monitors** applies only to the filtered list.

## Monitor groups

In **Monitors**, select one or more monitors. Enter a new or existing **Group name** and choose **Move to group**. Names are case-sensitive and limited to 60 characters. Each monitor belongs to at most one group. Choose **Remove from group** to clear membership without deleting the monitor. Empty groups disappear. Existing monitors start ungrouped after upgrade.

Use **Filter by group** to see member counts and health or show only ungrouped monitors. Search and filters never change the group’s health. For example, a failing database keeps the group down even when you search for the healthy frontend.

- Paused members count toward group size but not health. If all are paused, the group is paused.
- Otherwise the first matching state wins: down, stale, pending, maintenance, up.
- If the inventory exceeds 100 monitors, group health is hidden rather than calculated from an incomplete list.

Groups are flat and private. They do not run checks, generate incidents, change alert routing or appear on public status pages.

## API

Administrator monitor summaries and details include `groupName` (a string or `null`). The list reports `truncated: true` when more than 100 monitors exist. To move monitors, use `POST /api/v1/monitors/bulk-group`:

```json
{ "monitorIds": ["00000000-0000-4000-8000-000000000001"], "groupName": "Production" }
```

Set `groupName` to `null` to ungroup. The same selection limits, authorization, responses and conflict handling apply as for bulk pause below.

`POST /api/v1/monitors/bulk-pause`:

```json
{ "monitorIds": ["00000000-0000-4000-8000-000000000001"], "paused": true }
```

Set `paused:false` to resume. Administrator session and mutation Origin checks apply. Success returns `{ "ok":true,"updated":1 }`. Empty/duplicate/over-100/malformed selections return 400. If any selected monitor no longer exists, 409 is returned and **none** are updated.

Actions are not automatically retried. A lost response can mean the change committed; refresh monitors before explicitly retrying. UI controls are bounded to a ten-second request and are disabled during a pending bulk action; failures preserve selection and show refresh-first guidance.
