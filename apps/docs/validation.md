# Form validation

Monitor, notification-channel, status-page, maintenance and incident forms retain their entered values when a submission fails. Correct the fields and submit again; input is never silently rewritten into another target or executor.

## Actionable errors

- **TLS/TCP Host:** use `good.badssl.com` with Port `443`, not `https://good.badssl.com`. Host accepts a hostname or IP address only, without a URL, embedded port or credentials.
- **HTTP URL:** enter the complete `http://` or `https://` URL, including a path when needed.
- **DNS:** enter a DNS question name. Select Cloudflare DoH for native Cloudflare checks or a public resolver IP for Node and agent checks. See [resolver options](dns.md).
- **TLS expiry thresholds:** use whole days from 0–3,650, with warning days at least as large as failure days.
- **HTTP status range:** minimum status must not exceed maximum status.
- **HTTP headers:** enter a JSON object whose values are strings. Malformed JSON, arrays and non-string values produce a safe Headers error rather than a parser excerpt.
- **HTTP JSON assertions:** pointer/operator/expected-value errors identify the relevant assertion row. Expected values must be JSON scalars; non-finite numeric drafts are rejected rather than silently becoming `null` during serialization.
- **Maintenance:** one-off windows must end after they start, at most 31 days later. Recurring schedules validate IANA timezone, weekdays, local time, 1–1,440 wall-clock minutes and first/last start dates. At least one monitor is required. See [maintenance schedules](maintenance.md).

Errors appear beside the relevant field and in a form-level summary with field names. Controls use `aria-invalid` and `aria-describedby` to associate errors and hints. A failed submission focuses the first invalid control in form order; summary buttons support keyboard navigation to other invalid fields. Advanced HTTP settings open automatically when one of their fields needs correction. Non-field failures, such as a configuration conflict, remain in the form-level alert and focus that alert instead of falsely marking a field invalid.

Required-field, native URL/email/number and range checks use the same inline presentation, without native browser pop-up messages. Server validation remains authoritative. The sign-in form uses this presentation for missing/invalidly formatted credentials, but a rejected login remains a form-level error rather than identifying whether the email or password was wrong.

## API errors and privacy

Administrator API validation failures return HTTP 400 with a stable envelope:

```json
{
  "error": {
    "code": "VALIDATION",
    "message": "Please correct the highlighted fields.",
    "details": [
      {
        "path": ["host"],
        "message": "Enter a hostname or IP address without a URL, port or credentials"
      }
    ]
  }
}
```

Use the field path to locate invalid input. Paths retain known field names and bounded array indexes, e.g. `["jsonAssertions", 0, "pointer"]`. Arbitrary record keys collapse to the known field (`["headers"]`), and unknown paths become form-level errors. Unsupported-key diagnostics never list the submitted keys. Details are deduplicated and capped at 20 entries. Neither diagnostics nor JSON parsing errors echo response text, target credentials, header names/values or expected assertion values.
