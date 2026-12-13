# TCP connection monitoring

TCP is a connection-establishment check, not an HTTP request, TLS/certificate check or application-protocol handshake. A successful TCP connection means UP even if the service would subsequently reject an application request. The socket is closed immediately; the probe sends no application payload.

## Execution profiles

- **Node/Docker application:** select **Application (Node/Docker)** in the monitor form. No agent is required.
- **Cloudflare native mode:** choose **Application (Cloudflare)** for a public destination outside Cloudflare IP ranges. Workers [restrict TCP destinations](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/); port 25 is disabled here. Use an agent for restricted targets or strict gateway mode.
- **Outbound agent:** select an enrolled agent advertising `tcp`. If the capability is missing, upgrade the agent and wait for a successful heartbeat.

Manage enrollment and revocation under [Agents](agents.md). Offline but enrolled compatible agents can be assigned; their monitors show stale coverage until the executor becomes available. Assigning/detaching changes the configuration version and invalidates previous leases; no automatic fallback occurs.

## Configuration

In **Add monitor**, select **TCP connection**, enter a hostname/IP and a separate port, select the executor, timeout, interval, tags and notification channels. Existing TCP monitors can be edited without changing their type. Host must not contain a URL scheme, credentials, path, port, query, fragment or IPv6 zone identifier. IPv4 and IPv6 literals are supported subject to destination policy.

Administrator API example on Node/Docker or native Cloudflare (`POST /api/v1/monitors`):

```json
{
  "name": "Public TCP service",
  "type": "tcp",
  "host": "service.example.com",
  "port": 443,
  "timeout": 5,
  "interval": 60,
  "agentId": null
}
```

Replace the example hostname with your own reachable public TCP service. A connection on port 443 passes even if the service does not speak HTTPS. For agent execution, replace `agentId: null` with a compatible enrolled agent UUID. The same optional field is supported on ordinary monitor updates; omitting it on update preserves the existing assignment. Assignment is stored separately from encrypted probe configuration. `PUT /api/v1/monitors/:id/agent` remains available; detaching TCP from an agent is rejected unless the application runtime supports TCP.

Valid ports are integers from 1–65535, timeouts are 1–10 seconds and intervals remain at least 60 seconds. HTTP status/keyword/inversion settings do not apply; TCP inversion is rejected. Manual test checks work for application-executed TCP monitors under the shared ten-tests/hour limiter. Assigned agent monitors return an explicit HTTP 409 for manual tests; no native check is substituted.

## Policy, timing and results

Only administrator-trusted **public destinations** are supported. The existing public-address policy rejects loopback, private/reserved/link-local/metadata addresses, mapped/alternate private IP encodings and private hostnames. Resolve all hostname addresses before connecting; any reserved answer rejects the job. The connection uses one validated numeric address directly, avoiding a second DNS lookup or rebinding window. Unlike HTTP, TCP permits nonstandard ports.

The Worker checks public A and AAAA answers and connects to the first screened IPv4 address. A hostname must have an A record. Public IP literals skip resolution. The Worker treats explicit refusals and connection timeouts as failed observations. Ambiguous proxy errors, including platform restrictions, mean stale coverage. If a target is proxied through Cloudflare, use an agent rather than assuming a failed probe means an outage.

The configured timeout includes resolver/security work. Reported latency measures connection establishment after DNS validation; timing diagnostics retain total/policy durations. A timeout during connection or connection refusal is a failed target observation. Resolver/policy failures, local resource exhaustion, caller cancellation, missed agent jobs or unavailable executors mean infrastructure failure/stale coverage—not target DOWN. Messages are generic and do not include raw socket errors or credentials.

Checks use the existing two-failure DOWN / one-success recovery rules, maintenance suppression, history/latency buckets, incidents and channel routing.
