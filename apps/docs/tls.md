# TLS / certificate monitoring

TLS monitors perform a direct TLS handshake, validate the certificate chain and hostname, and compare **leaf certificate expiry** with configured warning/failure thresholds. They send no application payload. They do not perform an HTTP request or STARTTLS upgrade.

## Explicit execution

- Node/Docker: select **Application (Node/Docker)**.
- Cloudflare: select an enrolled TLS-capable agent. Neither native Workers nor the HTTP gateway provides the certificate information needed for expiry checks. A successful HTTPS or WSS handshake does not verify your expiry thresholds.
- If an agent is missing from the list, confirm it reports `tls` in [Agents](agents.md). After upgrading, wait for the next heartbeat.

Use **TLS certificate** in Add monitor. Configure host, port (the UI starts at 443), expiry warning/failure days, timeout, interval and notification channels. Existing monitor updates preserve executor assignment when `agentId` is omitted. [Field-specific validation](validation.md) explains URL-versus-host mistakes and threshold ordering next to the relevant control, preserving the draft and focusing the first invalid field.

Example for the Node/Docker administrator API (`POST /api/v1/monitors`):

```json
{
  "name": "Website certificate",
  "type": "tls",
  "host": "service.example.com",
  "port": 443,
  "tlsWarnDays": 30,
  "tlsFailDays": 7,
  "timeout": 5,
  "interval": 60,
  "agentId": null
}
```

On Cloudflare, replace `agentId: null` with a compatible agent UUID. Native Node manual tests use the existing rate limit; assigned-agent manual tests still return HTTP 409 without falling back to a native check.

## Certificate policy and destination safety

Host and port are required; ports 1–65535 are supported. Enter a bare hostname or IPv4/IPv6 address, not a URL, credentials or embedded port. International names are canonicalized through the existing URL/punycode rules. A hostname's trailing dot is removed for SNI and identity validation. IP-literal checks require an IP SAN certificate and do not send SNI. A different/custom SNI name is not configurable.

Checks enforce TLS 1.2 or newer and `rejectUnauthorized: true`. The transport connects only to a screened **numeric public address**, retaining the original hostname for SNI and certificate identity verification. All DNS answers are screened; any private/reserved answer rejects execution, even in a mixed answer set. Private/loopback/link-local/metadata literals and private namespaces remain blocked. DNS/policy/resource errors and caller cancellation mean stale coverage, not target DOWN. There is no retry against another address, silent resolver/executor substitution, or application-level certificate-check bypass.

Trust uses the selected executor's Node trust configuration. Keep executor clocks synchronized: the TLS stack uses its own clock for certificate validity, while server-side expiry assertions use the accepted observation timestamp. There is no per-monitor custom CA, client certificate, insecure/ignore-errors switch. Operators who intentionally configure process-level `NODE_EXTRA_CA_CERTS` are extending the trust of that entire executor, not just this monitor. Never use `NODE_TLS_REJECT_UNAUTHORIZED=0`.

Certificate expiry/not-yet-valid, an untrusted chain, hostname mismatch, unsupported TLS/handshake errors, connection refusal/reset and handshake timeouts are failed target observations. Unrecognized/local execution errors remain infrastructure failures. No raw certificates, subjects, SANs, issuer strings, server errors or TLS session data are stored in monitor messages or notification payloads.

## Expiry and alert semantics

Both thresholds are integer days from 0–3650. Defaults: **warning 30**, **failure 7**. Warning must be greater than or equal to failure; thresholds may be equal. Zero disables advance notice at that level, but never permits an expired certificate.

The comparison uses exact remaining milliseconds, not rounded display days:

- Expired/not-yet-valid or invalid certificate: failed observation, regardless of thresholds.
- Remaining lifetime **at or below failure days**: failed observation.
- Remaining lifetime **at or below warning days**, but above failure days: successful observation with an expiry-warning message.
- Remaining lifetime above warning days: successful observation.

Display days round up; e.g. 6.5 days remaining displays 7 days but still fails a 7-day threshold. Chain validation includes intermediary validity, but advance expiry thresholds inspect only the leaf certificate. Revocation/OCSP, certificate transparency, protocol/cipher grading, intermediate-expiry alerts, STARTTLS and mutual TLS are not implemented.

**Warnings are dashboard advisories, not a new status or notification event.** They remain UP, are visible in the monitor list/detail and manual-test output, and do not open incidents or send warning webhooks. Public status pages keep the normal UP/DOWN coverage semantics and do not expose certificate details. Configure the failure threshold to the lead time at which you want normal DOWN alerts.

By default, two failed scheduled observations trigger DOWN; one success recovers. Maintenance suppression, history, latency and signed/provider notification routing reuse the shared pipeline. Offline/revoked agents and missed leases mean stale coverage, never fabricated certificate failures or executor fallback. Latency measures TCP connection plus TLS handshake; separate DNS security-preflight time is excluded, but the entire operation is bounded by the configured 1–10 second timeout.

Agent observations carry bounded structured results: a fixed validation outcome or verified certificate validity timestamps. The server derives the diagnostic and success/failure outcome from those fields and the stored monitor thresholds; arbitrary agent diagnostic text and claimed `ok` cannot override expiry policy. Agents are still explicitly trusted executors, not remote certificate attestation services.
