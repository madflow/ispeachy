# English and German UI

Use **Language / Sprache** on login, in the dashboard header, on public status pages, or inside editing/enrollment dialogs. Choose **English** (`en`) or **Deutsch** (`de`). English is the default; browser/OS language does not automatically change it.

The choice is local to this browser and application origin. Only the validated two-letter preference is saved under `ispeachy.locale` in localStorage—no monitor data, credentials, enrollment tokens or query-cache payloads. Other tabs receive preference changes; clearing/invalidating the preference returns to English. If storage is unavailable, switching still works for the current page.

## Theme

Open the theme dropdown beside the language selector. Choose **Light** (sun), **Dark** (moon), or **System** (monitor). System follows your device, including changes while the page is open. Switching themes keeps unsaved edits.

The dashboard and public status pages share this browser's choice on the same origin. It syncs across tabs through `ispeachy.theme` in localStorage. Clearing the preference restores **System**. If storage is blocked, the choice lasts until you reload. Visitors choose independently; publishing a status page does not set its theme for others.

## Coverage

Application-owned navigation, login, dashboard controls, monitor/provider forms, dialogs, agents, maintenance, dependencies, validation summaries/field labels and public status-page chrome have English/German translations. Accessible sidebar/dialog labels and document `lang` follow the selected language. Selected option labels update too; their underlying protocol/status values never change.

- Latency, uptime percentages, date/time displays and chart time labels use explicit en-US or de-DE formatters.
- Date/time displays retain the browser's local timezone. Recurring maintenance keeps its configured IANA timezone and wall-clock values. Calendar-only dates are formatted without shifting the day through the browser timezone.
- Switching does not navigate, reload, resubmit forms or clear drafts/validation. Error associations and focus continue to use stable internal field paths.
- Owner-entered names, descriptions, tags, incident/push text, URLs, expected values and credentials are **not translated**. A monitor named “Settings” remains “Settings” in German.
- API contracts, stored configuration, status/protocol codes, notification payloads, agent setup commands, metrics and SVG badge state words remain unchanged. The CLI and documentation remain English.
- Reviewed UI/validation/API diagnostics are translated at display time. Unknown transport/provider/server diagnostic text safely falls back to its original English; this is not a guarantee that every external diagnostic has a German translation.

The page may appear in English briefly while your browser loads a saved German preference.
