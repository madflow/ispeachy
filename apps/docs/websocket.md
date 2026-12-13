# WebSocket monitoring

Cloudflare native mode supports **handshake only** on the default WS (80) and WSS (443) ports. Node/Docker and compatible agents also support message assertions and custom ports. Strict gateway mode requires an agent.

## Cloudflare handshake

Choose **Application (Cloudflare)** or send this administrator request to `POST /api/v1/monitors`, replacing the URL with a trusted public WebSocket endpoint:

```json
{
  "name": "Socket upgrade",
  "type": "websocket",
  "url": "wss://service.example.com/socket",
  "wsMode": "handshake",
  "agentId": null
}
```

The Worker screens DNS, then requests an HTTP upgrade without following redirects. Workers fetch resolves the name again: **no connection-level pinning**. An accepted upgrade passes and the Worker immediately initiates close. Non-upgrade responses such as redirects fail. Fetch errors, HTTP 429 and server errors are treated as unavailable coverage because the platform can produce them. This is not a certificate expiry check. Latency excludes DNS screening.

Use Node/Docker or an agent for the message and frame limits described below. Workers deliver assembled messages and do not expose the same fragment and control-frame budgets. Unsupported configurations are rejected rather than reduced to handshakes.

## Configure a Node or agent check

Choose **WebSocket** in the monitor form, then explicitly choose the Node/Docker application or an enrolled compatible agent.

- **WebSocket URL:** `ws://service.example/socket` or `wss://service.example:8443/socket`. Ports 1–65535 are permitted. No URL credentials or fragments, including an empty `#`. Redirects are never followed. Do not put secrets in URLs or query strings.
- **Handshake only** (default): validate the HTTP upgrade and, for WSS, the TLS certificate/hostname. Send no application message and terminate immediately after a successful upgrade.
- **First text message:** optionally send one text message, then assert the first application message received. Without sending, this can check a server greeting. It does not skip mismatching messages to wait for a later match.
- **Send a text message:** disabling it sends nothing. Enabling it with an empty input sends an empty text message. No application-level retries, scripts or multi-message conversations run.
- **Text matching:** literal, case-sensitive **Equals** or **Contains**. Whitespace/newlines are significant. Empty expected text is permitted for Equals only. Binary messages fail the text assertion; they are not decoded as text or coerced.
- **Timeout:** the 1–10-second monitor timeout bounds the entire DNS policy check, connection, TLS/HTTP handshake, optional send and message wait. DNS/security preflight is excluded from displayed latency, not from this deadline. Latency is elapsed connection/upgrade/message-check time, not a WebSocket ping round trip.

Example administrator API input (replace `agentId` with your enrolled agent’s UUID):

```json
{
  "name": "Service socket",
  "type": "websocket",
  "url": "wss://service.example:8443/health",
  "wsMode": "message",
  "wsSend": "health",
  "wsMatch": "equals",
  "wsExpected": "ready",
  "timeout": 5,
  "agentId": "00000000-0000-4000-8000-000000000001"
}
```

Omit `wsSend` to send nothing; `"wsSend": ""` sends empty text in message mode. For handshake-only mode, omit message text. Omit `agentId` on an update to preserve the existing assignment; use `null` only when deliberately selecting a compatible application executor. Assigned **Test check** requests return HTTP 409 without executing a fallback. Node-local manual tests do not change scheduled history or monitor state.

## Bounds and destination security

The pinned `ws` client disables redirects and per-message compression, validates received UTF-8, and applies these limits:

| Resource                     | Bound                                                    |
| ---------------------------- | -------------------------------------------------------- |
| Each sent/expected string    | 4,096 UTF-8 bytes; valid Unicode, no unpaired surrogates |
| Received application message | 64 KiB                                                   |
| Message fragments            | 32, including empty fragments                            |
| Buffered receiver chunks     | 64                                                       |
| Ping/pong control frames     | 16 combined; bounded ping replies only                   |
| HTTP response headers        | 8 KiB                                                    |
| Post-upgrade socket data     | 88 KiB; combined with headers at most 96 KiB             |
| Concurrent agent checks      | Existing maximum five; must fit their 45-second leases   |

Node and agent connections validate every resolved address and reject the entire resolution if any answer is private/reserved. Transport connects to a validated numeric address, without a second hostname lookup; the original Host/path/query are retained. Loopback, metadata, private DNS answers, local/internal/test names and alternate private-IP spellings are rejected. An enrolled agent is not permission to access private networks.

On Node and agents, WSS uses TLS 1.2 or later, certificate-chain verification, original-host identity verification, and original-host SNI (no SNI for IP literals). It uses the executor's Node trust store, including an explicitly configured `NODE_EXTRA_CA_CERTS`; there is no insecure bypass, per-monitor CA, custom SNI, client certificate or revocation/OCSP setting. Use a separate [TLS monitor](tls.md) for expiry warning/failure thresholds. These WebSocket checks do not add expiry advisories.

No custom HTTP headers, methods, bodies, keywords, status assertions, inversion, Origin, subprotocols or authentication configuration are supported. In particular, configuring an HTTP header does not silently turn into WebSocket authentication: unsupported HTTP/JSON assertions are rejected. There is no HTTP polling, native Worker, other-agent or paid-service fallback.

Execution always tears down promptly rather than waiting for a remote close handshake. Remote response bodies, application messages, close reasons, certificate details and expected/sent values are never copied into diagnostics or public history. Configuration remains encrypted at rest; assignment gives the selected trusted agent the private configuration needed for execution. If a save times out, refresh the monitor before retrying. The server may have saved your changes.

## State and agent compatibility

Select an agent advertising `websocket`. An HTTP-only agent cannot run these checks. Changing configuration or assignment invalidates outstanding jobs.

A bounded structured `websocket.state` result is required. The server derives the safe message and success/failure instead of trusting arbitrary agent text or its claimed `ok`. A handshake-only success is not accepted as a message-mode success. Enrolled agents remain trusted executors, not cryptographic proof that a target was contacted.

Reviewed handshake/connection/TLS/protocol failures, a post-DNS timeout, binary responses, premature close and text mismatches are failed target observations. Resource-budget violations, destination policy/resolver/local-resource errors, cancellation, unknown execution errors, offline agents and missing leases mean **stale coverage**, never fabricated target DOWN. Scheduled observations use the common two-failure DOWN / one-success recovery, incident, maintenance and notification pipeline.
