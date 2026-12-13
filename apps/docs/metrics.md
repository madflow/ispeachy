# Published status-page metrics

Published pages expose **Prometheus text format 0.0.4** at:

```text
https://your-app.example/api/public/status/services/metrics
```

Replace `services` with the page slug. **Status pages → Metrics** opens the endpoint. Only monitors explicitly selected on that published page are included. This is not a global authenticated installation metrics/API-token feature, a Kuma metrics drop-in or a CPU/D1/quota telemetry endpoint.

## Gauges

| Metric                                                      | Meaning                                                                                 |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `ispeachy_page_monitors`                                    | Present selected records (duplicate IDs count once).                                    |
| `ispeachy_page_missing_monitors`                            | Selected records that no longer exist; not silently counted UP.                         |
| `ispeachy_monitor_state{monitor_id,state}`                  | Six one-hot states: up, down, pending, stale, maintenance, paused.                      |
| `ispeachy_monitor_latency_seconds{monitor_id}`              | Latest fresh UP/DOWN target measurement in **seconds**, omitted if unavailable/invalid. |
| `ispeachy_monitor_last_check_timestamp_seconds{monitor_id}` | Last usable observation's Unix timestamp in seconds, including old/paused observations. |

For each present monitor, all six state series are emitted and exactly one is 1. Stale/pending/paused coverage is **not** represented as target DOWN. Freshness and one-off/recurring maintenance match badge policy. Missing/invalid/future timestamps do not produce a false UP measurement. Paused and maintenance monitors do not expose an old latency as current. No counters, histograms, historical uptime or percentile calculations are provided.

IDs correspond to the existing public status JSON's monitor IDs; names, target URLs/credentials, agent metadata, dependency graph and private monitors are not exported. Monitor IDs create bounded series cardinality: at most 802 samples per response for 100 selected records.

## Example scrape configuration

```yaml
scrape_configs:
  - job_name: ispeachy_public_services
    scheme: https
    metrics_path: /api/public/status/services/metrics
    scrape_interval: 60s
    static_configs:
      - targets: [your-app.example]
```

A sample PromQL query for confirmed DOWN monitors is:

```text
ispeachy_monitor_state{job="ispeachy_public_services", state="down"} == 1
```

Use separate alerts for stale coverage and missing records; do not equate the absence of a latency series with zero latency or target failure. Prometheus receives scrape-time samples; the last-check gauge supplies observation age.

Draft/nonexistent pages return identical non-cacheable 404s. Responses are text/plain with version/UTF-8 parameters, nosniff, safe label escaping and a 30-second public cache lifetime. Already published responses may remain cached briefly after unpublishing; this is not immediate revocation. Public scrape traffic consumes existing deployment request/database allowances.
