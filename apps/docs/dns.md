# DNS record monitoring

DNS checks query one explicitly configured resolver for **A, AAAA, CNAME, MX, TXT or NS** records. They assert record presence or compare the returned answer set. They do not connect to addresses returned in DNS answers.

## Execution and configuration

- Node/Docker: choose **Application (Node/Docker)** in the monitor form.
- Cloudflare native mode: choose **Application (Cloudflare DoH)**. All six record types use Cloudflare DNS over HTTPS.
- Cloudflare strict gateway mode or a custom resolver IP: select an enrolled DNS-capable agent. The HTTP gateway does not forward these queries.
- Manage enrollment under [Agents](agents.md). Wait for a heartbeat advertising `dns` before assignment.

Select **DNS record** in Add monitor. Configure the DNS question name, record type, resolver IP (Node or agent only), optional expected answers (one per line), matching mode, timeout, interval and notification channels.

### Cloudflare DNS over HTTPS

To check whether `example.com` has an A record, send this administrator request to `POST /api/v1/monitors`:

```json
{
  "name": "Public A record",
  "type": "dns",
  "dnsName": "example.com",
  "dnsRecord": "A",
  "resolver": "cloudflare-doh",
  "agentId": null
}
```

A nonempty A answer passes. Cloudflare receives the question name and type, **not** your expected answers. Latency includes the HTTPS request to the fixed resolver. Redirects, malformed or truncated replies, resolver errors and replies over 64 KiB mean unavailable coverage, not DOWN. If the application option is absent, check the deployed Worker versions and egress mode.

To switch between DoH and an agent, edit **both** executor and resolver together in the form or full monitor update. Changing only the assignment is rejected. Before enabling strict gateway mode, move these monitors to an agent with a public resolver IP or pause them.

### Traditional DNS on Node and agents

Node/Docker administrator API example (`POST /api/v1/monitors`):

```json
{
  "name": "Public DNS records",
  "type": "dns",
  "dnsName": "service.example.com",
  "dnsRecord": "A",
  "resolver": "1.1.1.1",
  "expectedAnswers": ["192.0.2.10", "192.0.2.11"],
  "dnsMatch": "contains",
  "timeout": 5,
  "interval": 60,
  "agentId": null
}
```

For traditional DNS on Cloudflare, replace `agentId: null` with a compatible enrolled agent UUID. Existing monitor updates preserve assignment when `agentId` is omitted. Changing the executor invalidates prior leases; there is no fallback to another agent or application executor. Unavailable/offline/revoked agents produce stale coverage.

Question names use ASCII DNS labels or punycode, with underscores supported for names such as `_acme-challenge.example.com`. A trailing dot is optional; queries are lowercased and made absolute, never expanded through a local search suffix. IP literals, URLs, ports, credentials, empty labels, oversized labels and private namespaces such as `localhost`, `.local`, `.internal` and `.test` are not supported question names. Root (`.`) queries and record types outside the six listed above are not implemented.

For Node and agents the resolver must be **one public IPv4/IPv6 literal**, without brackets, URL, hostname or custom port. The default is `1.1.1.1`; port 53 is fixed. Private/reserved/loopback/link-local/metadata resolver addresses are rejected before any query. There is no resolver-hostname rebinding window or fallback to the system/another resolver. Each job uses its own Node Resolver; it does not change application-wide DNS configuration. DNS queries use ordinary unencrypted DNS (UDP, with the platform resolver's same-server TCP fallback where necessary), not DoH/DoT. No account or paid DNS binding is required.

## Assertion semantics

- Empty `expectedAnswers` means **at least one record must exist**, even with exact matching selected.
- `contains`: every expected answer must appear; additional answers are permitted.
- `exact`: normalized answer sets must be equal. Order and duplicate answers are ignored; TTL is not compared.
- A/AAAA: IP addresses are compared canonically, including equivalent expanded/compressed IPv6 forms.
- CNAME/NS: names are case-insensitive and a final dot is ignored.
- MX: use `priority hostname`, such as `10 mail.example.com`. Priority is numeric; hostname comparison follows CNAME rules. Null MX is `0 .`.
- TXT: concatenate chunks **within each record**, never across records. Case and whitespace are significant. The API can assert an empty TXT value with `expectedAnswers: [""]`; an empty UI textarea instead means presence-only.

Up to 20 expected values (1,024 characters each) are supported. Results are bounded to 64 records / 16 KiB of decoded answer text. Actual records are not persisted in observations, incidents or logs; messages remain generic. Expected values remain encrypted in the monitor configuration and are disclosed only to the explicitly assigned trusted executor.

**Private addresses returned as record data are allowed.** Checking that a public name resolves to `10.0.0.5`, for example, does not open a connection to `10.0.0.5`. This does not weaken the separate HTTP/TCP destination policy or permit private resolvers/private question namespaces.

## Timing, coverage and limitations

Timeouts are 1–10 seconds, intervals remain at least 60 seconds. Latency measures the DNS query round trip to the selected resolver. Queries do not use the OS `lookup` cache, but the selected recursive resolver may return cached answers; cache bypass, authoritative-only checks and DNSSEC validation are not promised.

A missing record (NXDOMAIN/NODATA/empty answer) or expected-answer mismatch is a failed target observation: by default, DOWN after two failed scheduled observations, recovery after one success. Resolver timeouts, SERVFAIL/REFUSED, connectivity/resource errors, policy failures, caller cancellation and missed jobs are infrastructure failures/stale coverage, not evidence that the target's DNS records disappeared. These failures do not create target DOWN alerts.

History, latency charts, incidents, maintenance suppression and signed/provider notification routing reuse the existing state pipeline. Native Node manual tests share the ten-tests/hour limiter. Assigned-agent manual tests still return explicit HTTP 409 without substituting a native check.
