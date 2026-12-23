# Operations and security

## DNS monitoring on Workers

[Native DNS monitors](dns.md) send the question name and type to Cloudflare over HTTPS. Budget one resolver subrequest per check. Resolver failures indicate missing coverage; a valid negative answer is a failed observation. These queries are separate from HTTP destination screening and never connect to the addresses in the answer.

## Credentials

Use environment secrets, not committed passwords. Bootstrap only creates a missing account; deployment does not reset an existing password. For Node/SQLite, reset explicitly with `node --env-file=.env --import tsx scripts/admin.ts --reset`; this revokes sessions. For Cloudflare, set `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `ADMIN_EMAIL` and `ADMIN_PASSWORD` in the environment. Confirm the account and D1 UUID, then run `pnpm bootstrap:cloudflare --account <account-id> --database-id <database-uuid> --reset`. The account must match `CLOUDFLARE_ACCOUNT_ID`. This replaces the former Wrangler configuration file and binding arguments. The helper does not load `.env.cloudflare` itself. It resets the matching administrator's password and revokes sessions in one remote D1 batch. Normal Cloudflare bootstrap runs through `pnpm deploy:cf`, not a separate setup step. No password-reset email, public signup, organizations, invitations, or mailing is implemented.

### Two-factor login

After applying the database migrations, existing accounts still use password login. In **Settings → Two-factor authentication**, enter your password, then add the displayed setup key to an authenticator app as a time-based code. Store the recovery codes separately from the device. Confirm with a six-digit code to activate protection. Keep `BETTER_AUTH_SECRET` with your protected backup: it encrypts the authenticator secret and recovery codes.

If the device is lost, enter a saved recovery code instead of the authenticator code after password login. Each recovery code works once. Disable two-factor authentication with your password in Settings and set it up again with a new device and new recovery codes. A password reset does not disable two-factor authentication or revoke [automation keys](api.md#read-only-automation). Without a device, remaining code or signed-in session there is no self-service recovery.

### Configuration encryption

Monitor and provider configurations use AES-GCM with a versioned ciphertext envelope. Back up ENCRYPTION_KEY independently with the database. Losing it loses access to encrypted configurations. Automatic key rotation is not implemented.

## Outbound checks

HTTP monitors accept public HTTP(S) URLs only by default; private/reserved addresses, credentials embedded in URLs, nonstandard ports, and private redirects are rejected. Response bytes, redirects, timeouts, concurrency, and job lifetime are bounded. Cross-origin redirects do not forward configured credentials.

Native [TCP checks](tcp.md) pin one screened address. Worker restrictions can make a target unavailable from Cloudflare; use an agent for these targets. [TLS certificate monitors](tls.md) require Node/Docker or explicitly assigned compatible agents. On Node and agents, DNS uses an explicit public literal resolver; answer records are assertion data, never connection destinations. Resolver failures mean stale coverage, not target DOWN. TLS checks pin the screened address while validating the original hostname and certificate chain; expiry warnings are advisory, while the failure threshold uses normal DOWN handling. No executor automatically substitutes another.

### Cloudflare-native egress: accepted security tradeoff

The default `EGRESS_MODE=native` uses Workers sockets for TCP and `fetch` for HTTP, WebSocket upgrades, DoH and provider delivery without an external gateway. This is a **single-administrator, trusted-destination profile**, not an open URL-checking service. Only configure public websites and provider URLs you trust; do not accept arbitrary URLs from untrusted users or expose execution as a public proxy. Private-network and Docker-socket access remain disabled.

Every native HTTP destination is URL-validated and screened using public DNS A/AAAA answers before connecting; each monitor redirect is screened again. Private/reserved literals and DNS answers are rejected, cross-origin redirects strip configured headers/body, provider redirects are not followed, and response sizes/timeouts remain bounded. Native requests use `cache: "no-store"`; this is not a guarantee of bypassing a target website's own CDN/application cache.

**DNS screening is not DNS pinning.** Workers `fetch` resolves the hostname independently after validation. A malicious or compromised hostname could change answers between validation and connection (DNS rebinding). HTTPS certificate validation remains enabled, but is not a substitute for address pinning. Use the strict gateway if you need connection-level address pinning.

### Strict pinned-DNS profile (optional)

Set `EGRESS_MODE=gateway` with `EGRESS_GATEWAY_URL` and `EGRESS_GATEWAY_TOKEN` on both Workers (the deployment command does this). The supplied Node gateway validates all resolved addresses and pins the selected connection while preserving Host/TLS SNI. Docker/Node already uses that transport directly. Gateway mode **never automatically falls back to native fetching**: missing settings, policy rejections and gateway outages fail execution. To return to native mode, explicitly select `native` and remove gateway URL/token settings from the deployment environment; then redeploy.

For backward compatibility, gateway credentials without an explicit mode select gateway mode. With no gateway URL and no explicit mode, native mode is selected. The deploy command rejects conflicting/incomplete settings. Wrangler sets gateway values only in gateway mode. Switching to native mode removes the gateway URL and makes any stored token inactive; omitted secrets are preserved remotely. Explicitly delete an old token through Wrangler if credential removal is required; secret deletion is itself a deployment.

Application manual tests return actionable `EXECUTION` errors (HTTP 503); scheduled execution failures produce stale coverage rather than fabricated target downtime. Target connection failures, unlike resolver/gateway/policy failures, remain failed observations.

[HTTP JSON assertions](http-json.md) use the same HTTP execution profiles and destination policy, with a dedicated monitor type and agent capability so older executors cannot ignore the assertions. Parsing is bounded; size/depth/value-budget failures and local resource/resolver errors yield stale coverage, while malformed JSON and assertion mismatches yield failed target observations. Responses and expected values are not copied into diagnostics.

[WebSocket monitoring](websocket.md) on native Workers supports standard-port upgrades with the same DNS screening limitation as HTTP. Node/Docker and agents support message checks and pin public destinations, verify WSS identity/trust and bound handshake/message execution. Text/connection failures use the shared target-state pipeline; policy, cancellation, resource budgets and lost agent coverage are infrastructure/stale, not invented DOWN. Monitor configuration is encrypted at rest. Keep secrets out of URLs, including WebSocket query strings.

[ICMP echo monitoring](icmp.md) runs only on explicitly opted-in Linux iputils agents. One pinned-numeric packet, bounded subprocesses/output and cancellation/reaping avoid shell execution or arbitrary flags. The optional Docker override permits namespaced unprivileged ICMP datagram sockets while retaining dropped capabilities/no-new-privileges; it grants no raw socket or host/Docker privileges. Permission/local execution errors are stale coverage; clean no-reply results use normal DOWN debounce. ICMP latency is packet RTT, not HTTP/process elapsed time.

## Response-time measurements

HTTP latency is elapsed target-request time through bounded response-body consumption, including redirects, the target fetch's own DNS/connect/TLS work, and network latency from the probe location. It is **not** server-only processing time, ping, or time to first byte. A request from your browser or local machine may follow a different network path.

Separate public-DNS security preflight lookups are excluded from reported latency, but still count against the overall monitor timeout. Application manual test responses include `timing.totalMs` (whole execution) and `timing.policyMs` (excluded security preflight) for diagnosis. Native Cloudflare mode reports target latency; strict gateway mode still includes the gateway round trip/transport overhead, and Docker/Node includes its actual pinned DNS lookup.

## Backups

Stop the application before copying its SQLite database and WAL/SHM files, or use SQLite's online backup API. Keep the schema migrations, configuration, and master encryption key with the backup. Restore into the same application version, verify health/login/decryption, then migrate. Never restore with an active scheduler. For versioned SQLite backups, run `node --env-file=.env --import tsx scripts/backup.ts export <new-directory>`. Restore with the restore subcommand into a nonexistent DATABASE_PATH while the server is stopped. The manifest records migration names and a key fingerprint, never the encryption key. D1 uses Cloudflare's export/restore tooling; keep credentials protected. In-flight probe leases and ambiguous external deliveries are not losslessly portable.

For Cloudflare, back up D1 and stable auth/encryption keys, and record the account, physical resource names and database UUID. No infrastructure state backend is needed by the Wrangler deployer. Use `--existing --dry-run` to verify the target before deploying from another machine. Stop any competing infrastructure deployer and transfer ownership without deleting remote resources before Wrangler takes over.

Detailed observations retain seven days, hourly/daily aggregates 90 days, and resolved incidents one year. Dashboard history defaults to 24 hourly buckets; the history API accepts hours=1..168 and optional aggregate=hourly. Public pages read daily rollups (seven UTC calendar days) plus the current hour and only two recent raw buckets, rather than scanning 90 days on every poll. Cleanup is bounded per run. Push ingestion accepts Kuma-style status, msg, and ping parameters and is limited to one accepted heartbeat per monitor per 30 seconds (429 on excess). Manual test checks are limited to ten per hour installation-wide and do not change scheduled state. Failed deliveries retry at most five times; after ambiguous network outcomes a provider can receive duplicates.

## Notification configuration and troubleshooting

In Notifications, use **Edit** on an existing channel to change its endpoint, provider or credentials without changing the channel ID or monitor routing. Configuration is encrypted at rest; authenticated channel detail requests return it for editing and are marked `Cache-Control: no-store`.

For ntfy, enter either the full topic URL with **Topic** empty, or the server URL and a separate topic. Entering the topic in both places appends it twice.

**Test** queues a notification for the next dispatcher run, normally within one minute. It does not confirm delivery. Recent deliveries shows pending, sent or dead-letter status, attempts and sanitized failures. Provider HTTP status, known DNS/policy failures and timeouts are retained; response bodies and credentials are not. A successful curl from your own machine does not establish connectivity from Cloudflare. After correcting a channel, queue a new test; editing does not replay dead-letter messages.
