# HTTP and push monitors

Choose **HTTP / HTTPS** when Ispeachy should request a URL. Choose **Push heartbeat** when a job should report to Ispeachy instead. A push monitor can track a backup job without exposing an inbound port on the backup host.

## HTTP checks

Under **Monitors → Add monitor**, select **HTTP / HTTPS**. Use a public HTTP or HTTPS URL on its standard port. Do not put credentials in the URL. See [outbound checks](operations.md#outbound-checks) for redirect and DNS restrictions.

Example request body for [creating a monitor](api.md) that requires both a 2xx response and the text `ready`:

```json
{
  "name": "Store health",
  "type": "http",
  "url": "https://shop.example.com/health",
  "method": "GET",
  "statusMin": 200,
  "statusMax": 299,
  "keyword": "ready",
  "interval": 60,
  "timeout": 5
}
```

Replace the example URL. A keyword is a text match: even `not ready` contains `ready`. For an exact field value, use [HTTP JSON](http-json.md). Omit the keyword to check status alone.

Intervals are 60–86,400 seconds. Timeouts are 1–10 seconds and include destination screening. If a browser loads the site but the monitor fails, check the response from the executor's network, including redirects and any authentication requirements. [Reported latency](operations.md#response-time-measurements) can be shorter than the total timeout.

## Incident thresholds and retries

For any monitor, set **Failures before DOWN** and **Successes before recovery** to 1–10 consecutive results. Defaults are 2 and 1, including after upgrade. A success clears the failure count. The recovery threshold applies only to an open incident, not the first healthy check. A failure during recovery resets recovery progress.

**Retry interval (seconds)** controls the wait after a failure that has not yet triggered DOWN. Leave it blank for the normal interval, or enter 60 seconds up to the normal interval. Each retry is a separate scheduled observation on the same executor, not another attempt within a check. Scheduling runs on minute ticks and can be delayed by capacity. Shorter waits increase probe traffic. Push checks re-evaluate the latest heartbeat without changing its expiry.

For example, with a 300-second interval, a 60-second retry interval and thresholds of 3 and 2, failures at 12:00, 12:01 and 12:02 open an incident at 12:02. Successful checks at 12:07 and 12:12 close it at 12:12. History records each outcome even before a threshold is reached. Manual tests, maintenance and stale coverage do not advance either count.

## Push heartbeats

1. Choose **Push heartbeat** and set the interval to the expected reporting period. Allow extra time for scheduling delays with the grace period (0–3,600 seconds, default 30).
2. Save the monitor and store its one-time token in the sending job's secret store. Treat the full heartbeat URL as a credential. Redact it from logs.
3. Have the job send an HTTPS request after each run. For example, report success with `POST /api/push/<token>?status=up`, or failure with `POST /api/push/<token>?status=down&msg=Backup%20failed`.

The endpoint accepts GET, POST, PUT or PATCH. Supply parameters in the query string, not a JSON body. The optional `status` defaults to `up`; `msg` is truncated to 250 characters and `ping` accepts a latency of 0–30,000 milliseconds. Never include secrets in messages.

A successful response (`{"ok":true}`) means the heartbeat was stored. Scheduled checks evaluate the latest report. A missing heartbeat, a report older than interval plus grace, or a `down` report counts as a failed check.

- **400:** check the status and latency values.
- **404:** check whether the monitor is paused or the token was replaced.
- **429:** space accepted heartbeats at least 30 seconds apart per monitor.

If the token is lost or exposed, open the monitor and choose **Rotate token**. Update the sender immediately: the previous token stops working and the monitor needs a new heartbeat.
