# Monitor organization and bulk controls

Enter comma-separated **Tags** when creating or editing a monitor. In **Monitors**, use the following controls:

- Case-insensitive search across names, protocol types and tags.
- Exact tag filtering and operational-status filtering, combined with search.
- A separate **Paused** filter; ordinary status filters exclude paused monitors.
- Accessible per-monitor selection and **Select visible monitors**.
- **Pause selected** and **Resume selected**, with selected/shown counts.

Changing search/tag/status or navigating clears selection. Only currently visible, existing IDs are sent in the action snapshot; hidden monitors are never implicitly included. Filters do not change checks. Pausing/resuming is reversible and uses existing pause semantics, preserving target configuration, assignments, tags, incident/history data and alert dependencies. A changed monitor's old lease is invalidated; resumed checks run on a subsequent schedule.

Select up to 100 distinct monitors per action. The list shows at most 100 records. **Select visible monitors** applies only to the filtered list.

## API

`POST /api/v1/monitors/bulk-pause`:

```json
{ "monitorIds": ["00000000-0000-4000-8000-000000000001"], "paused": true }
```

Set `paused:false` to resume. Administrator session and mutation Origin checks apply. Success returns `{ "ok":true,"updated":1 }`. Empty/duplicate/over-100/malformed selections return 400. If any selected monitor no longer exists, 409 is returned and **none** are updated.

Actions are not automatically retried. A lost response can mean the change committed; refresh monitors before explicitly retrying. UI controls are bounded to a ten-second request and are disabled during a pending bulk action; failures preserve selection and show refresh-first guidance.
