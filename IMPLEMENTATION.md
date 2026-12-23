# Engineering reference

Ispeachy runs a single-administrator monitoring service on Cloudflare or Node. The application owns configuration, scheduling, history and alert decisions. Executors return observations; they do not own monitor state. See [feature inventory](PARITY.md) for supported combinations, [roadmap](PLAN.md) for priorities and [operator documentation](apps/docs/index.md) for configuration.

## Repository map

| Location                                             | Responsibility                                                                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| [apps/web](apps/web)                                 | TanStack Start/React routes and UI, Hono API, runtime composition, Node server, Worker handlers and optional HTTP gateway |
| [apps/probe](apps/probe)                             | Internal Cloudflare execution RPC; no public probe API                                                                    |
| [apps/agent](apps/agent)                             | Outbound Node CLI, credentials, polling, execution and shutdown                                                           |
| [apps/docs](apps/docs)                               | VitePress guides served under `/docs/`                                                                                    |
| [packages/contracts](packages/contracts/src)         | Zod inputs, capability selection, validation metadata and wire types                                                      |
| [packages/domain](packages/domain/src)               | Scheduling, guarded observation commits, history, agent jobs, maintenance, dependencies and encryption                    |
| [packages/db](packages/db/src)                       | Drizzle schema and adapters for D1 and SQLite                                                                             |
| [packages/auth](packages/auth/src)                   | Better Auth configuration and administrator provisioning                                                                  |
| [packages/probes](packages/probes/src)               | Protocol assertions, destination policy and runtime-specific transports                                                   |
| [packages/notifications](packages/notifications/src) | Provider requests, signatures and response classification                                                                 |
| [packages/ui](packages/ui)                           | Shared UI primitives; application-specific forms live in the web app                                                      |
| [scripts](scripts)                                   | Development supervisor, deployment, migrations, backup, benchmarks and Docker test harnesses                              |

## Runtime architecture

### Cloudflare

Exactly two Workers. The [application configuration](apps/web/cloudflare.config.ts) owns static assets, D1, a service binding to the probe and three Cron expressions: scheduling and delivery each run every minute, retention hourly. The two minute expressions are intentionally distinct. [Probe configuration](apps/probe/cloudflare.config.ts) is separate. Its public fetch handler returns 404; the application invokes the bound service with a bounded job. Keep database access, administrator credentials and delivery state on the application side. Do not introduce a public execution endpoint.

[First-time setup](scripts/setup-cf.ts) runs separately from deployment. It creates `.env.cloudflare` exclusively with mode `0600`; dry runs, upgrades and CI never prompt or generate keys.

[Deployment](scripts/deploy-cf.ts) resolves the account and auth origin before publishing. An explicit API token takes precedence. Otherwise the deployer quietly reads the current token from `wrangler auth token --json` and passes it to `cf` via the environment, excluding builds. Without an explicit account it requests two results from `cf accounts list` and requires exactly one. It looks up D1 by exact name and builds the application with the resolved database ID and non-secret settings. `cf d1 create --name` returns the ID for a new database. `cf d1 migrations apply` takes that ID and the migrations directory directly. Administrator bootstrap uses `cf d1 raw` with the same database ID and one parameterized batch in a private `--body:file` request. The helper checks every statement result and removes the file even on failure. No temporary Wrangler configuration is needed. `cf build --mode production` delegates probe bundling to Wrangler. `cf deploy --prebuilt` publishes the probe first and then the application from their respective `.cloudflare/output/v1/` directories. Only the application includes the copied `/docs` assets. Source placeholders are not production IDs. `--existing` refuses replacement; `--dry-run` reads metadata and validates packaging without migrating or publishing. Neither is rollback protection. A successful migration survives a failed Worker release. Serialize releases and preserve D1, account/resource identifiers and stable secrets. There is no separate infrastructure state backend.

### Node and Docker

The Node runtime uses SQLite in WAL mode and local transports. Run **one** scheduler per database. The production server runs minute jobs and hourly retention; the [development supervisor](scripts/dev.ts) starts Vite, proxied documentation and a separate watched jobs process after validation, migration and bootstrap. Starting Vite alone is not equivalent to running the scheduler.

Compose uses a non-root Debian Trixie application image. Development Watch and production Caddy use separate configurations and volumes. Production publishes Caddy, not the application port. The optional agent container is a separate outbound client, not a second application replica. See [deployment and upgrades](apps/docs/deployment.md).

### Execution selection and network boundaries

[Contracts](packages/contracts/src/index.ts) describe the application protocols and configuration restrictions. The UI uses authenticated settings and agent inventory; the API validates the complete combination. Revalidate at execution as configurations and capabilities can change between requests. A missing agent, revoked credential or gateway outage never selects another executor.

- **Native Cloudflare:** public DNS screening before HTTP(S) or WebSocket upgrade is not address pinning. Workers fetch resolves again, so this mode is for administrator-trusted public destinations only. Revalidate redirects, strip cross-origin credentials and reject provider redirects. Do not treat `cache: no-store` as control over a remote CDN.
- **Strict gateway:** the external [Node gateway](apps/web/egress.ts) authenticates HTTP forwarding and pins a screened address while preserving Host and TLS identity. Both Workers need matching mode, URL and token. Missing credentials or an unavailable gateway fail closed. It does not forward arbitrary sockets or DNS monitors. Switching back to native can leave an inactive remote secret because Wrangler preserves omitted secrets.
- **Node and agents:** screen all resolved addresses and connect to a validated numeric address for pinned transports. A single reserved answer rejects a mixed set. Enrollment does not enable private targets. The agent's management origin is separate from target policy.

Workers [TCP sockets](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/) restrict Cloudflare destinations; port 25 is disabled. Neither a handwritten HTTP client on these sockets nor zone-scoped `cf.resolveOverride` provides general-purpose pinned website monitoring. Native TCP requires a screened IPv4 answer for a hostname. Treat ambiguous platform/proxy errors as missing coverage, not a refusal.

### Protocol-specific decisions

- HTTP status, keyword and inversion are distinct from `http-json`. JSON assertions use bounded parsing, typed scalar comparisons and JSON Pointer; missing and explicitly null values differ. Malformed JSON or mismatches fail the target, but a resource-budget violation does not. Use a distinct agent capability so an older HTTP executor cannot ignore assertions.
- Native DNS sends the question to Cloudflare DoH. Node/agent DNS uses a public literal resolver on port 53. Returned records are data, not connection destinations. Switch resolver and executor together. A valid negative answer differs from an unavailable resolver.
- Native WebSocket supports standard-port upgrades only. Workers deliver assembled messages and cannot enforce the Node frame/fragment budgets. On Node, an optional send and first-text-message comparison share the overall timeout. Do not silently downgrade a message assertion to a handshake.
- A valid HTTPS or WSS handshake does not expose leaf expiry. In the tested local Worker runtime `TLSSocket.getPeerCertificate()` threw “not implemented”. Cloudflare TLS expiry therefore requires an agent. Node validates chain and original identity. Warning thresholds are advisory; the failure threshold participates in normal incident handling. Compare timestamps, not rounded display days.
- ICMP requires explicit Linux iputils opt-in, a trusted binary and unprivileged ping sockets. Use a pinned numeric target and bounded output, cancellation and reaping. Combining iputils `-c` with `-w` can send extra packets after errors; use a single request, fractional `-W` and the parent deadline. Unexpected output is an execution error. The optional Compose override configures a namespaced ping group, not raw socket privileges.

## Persistence and monitoring lifecycle

[Schema](packages/db/src/schema.ts) and [ordered migrations](packages/db/migrations) are shared by SQLite and D1. Initial tables are followed by push fields (0001), daily rollups (0002), agent enrollment and dispatch (0003–0004), recurring maintenance (0005) and dependency edges (0006). Apply migrations before new code relies on them. Migration 0005 preserves one-off windows and selections; 0006 enforces graph constraints in the database, not just in the editor.

Monitor and channel configuration use versioned AES-GCM envelopes. Routing, leases, state, tags and graph relationships are separate from encrypted target configuration. Keep `ENCRYPTION_KEY` independent of `BETTER_AUTH_SECRET`; losing the encryption key makes restored configurations unreadable. [SQLite backup tooling](scripts/backup.ts) records migration names and a key fingerprint, not the key. Restore offline to a new path and verify decryption before starting jobs. D1 has a separate provider restore workflow. Neither path guarantees lossless transfer of in-flight checks or externally delivered notifications.

Migration 0008 adds nullable `monitors.group_name`. A group exists only while it has members. The [bulk update](packages/domain/src/bulk.ts) checks all IDs in the same statement and changes only membership, leaving in-flight observations valid. The dashboard computes health before filtering and suppresses aggregates when the administrator inventory is truncated. Groups have no executor, history or public projection. Verify with `pnpm test monitor-filters bulk d1` and `pnpm test:e2e tests/e2e/organization.spec.ts`.

### From scheduled slot to incident

1. [Scheduling](packages/domain/src/index.ts) selects unpaused, due monitors with expired leases up to capacity. The configured default is 20 records; Cloudflare clamps it to 20. Slots are minute-aligned. A conditional update claims a 55-second lease and advances `nextCheck` from the slot. Process batches of five without replaying an unbounded backlog.
2. Evaluate a stored push heartbeat, dispatch an assigned agent job, or run the application executor. Push reports update the latest heartbeat; scheduled evaluation checks its status and age against interval plus grace. Push tokens are hashed and rotation clears the previous heartbeat. Manual checks do not commit scheduled observations.
3. Classify **target failure** separately from **missing evidence**. Refusal, an assertion mismatch or clean ICMP no-reply can be a failed observation. Policy rejection, resolver failure, local resource exhaustion and missing jobs mean stale coverage. Do not invent a target outage from infrastructure errors.
4. Evaluate maintenance for the relevant time. Store matching observations as maintenance coverage without opening or recovering incidents. Otherwise use per-monitor consecutive failure and recovery thresholds (defaults 2/1 for legacy encrypted configs). Migration 0009 initializes recovery progress to zero. An open incident remains authoritative after stale coverage. Before DOWN, a failed observation can shorten the next scheduled delay; commit the same delay as sample duration, capped at the hour boundary, to prevent overlapping coverage. See [SQLite state tests](tests/integration/domain/monitor-state.test.ts) and [D1 agent tests](tests/runtime/d1.test.ts). Pausing, maintenance and stale coverage are not interchangeable. Exclude unknown and maintenance coverage from uptime rather than counting them as successes.
5. Commit sample, incident transition, pending delivery changes and monitor state under the same lease/version guard. Agent submissions also require the winning job receipt. Keep the guard valid through the final statement: a stale configuration or replay must not produce partial history or duplicate alerts. Exercise these paths on both D1 and SQLite.

[Maintenance](packages/domain/src/maintenance.ts) evaluates enabled records at observation/dispatch time, without generating future rows. One-off timestamps are UTC. Recurrence uses IANA local wall time, start-day bounds and half-open intervals. Check the previous start day for overnight windows. Skipped local minutes never match; repeated minutes can match twice. Any overlapping enabled schedule suffices. Editing a window does not rewrite history.

### History and public reads

Raw samples are keyed by slot in per-monitor hourly buckets. Detail lasts seven days, hourly and daily aggregates 90 days, resolved incidents one year. Cleanup is bounded. Public history uses daily rollups and recent buckets instead of scanning the full window. HTTP latency includes bounded body consumption and redirects but excludes separate policy preflight; the overall timeout still includes it. `timing.totalMs` and `timing.policyMs` help diagnose that difference. ICMP reports packet RTT, not process time.

Public endpoints project selected state, not decrypted configuration. [Badges](apps/web/src/backend/badge.ts) and [metrics](apps/web/src/backend/metrics.ts) share a bounded snapshot of page, selected state/timing columns and maintenance. Draft and absent pages are indistinguishable. Paused monitors do not count as active; missing or unusable timestamps cannot imply UP. Badge precedence is DOWN, unknown, maintenance, operational. XML escaping, label escaping, fixed metric names and finite values are part of the output contract. Public responses can remain cached briefly after unpublishing.

## Agent protocol

[Enrollment](packages/domain/src/agents.ts) and [dispatch](packages/domain/src/agent-dispatch.ts) use separate administrator and machine credentials. The inventory includes revoked records and is capped at 20. A single-use enrollment token expires after ten minutes; exchange it for a separately generated bearer credential. Persist hashes server-side. The CLI writes an owner-only file in an owner-only directory and refuses concurrent runners. Renewal invalidates credentials and outstanding jobs without removing monitor assignments.

Heartbeats advertise exact protocol capabilities at a minimum 30-second interval. Liveness expires after 90 seconds; polling is not a heartbeat. Assigned checks create credential-bound jobs with 45-second expiry. Poll at most once per five seconds; deliver at most five jobs with five in flight. A delivery claim is not replayed after a lost response. Return decrypted configuration only to the selected executor after checking ownership, assignment, capability, pause, lease and version. Strip UI tags and notification routing.

Manual checks reuse the same agent protocol and capacity. Migration 0010 distinguishes manual jobs and stores only a sanitized result until job cleanup. A manual lease belongs to the job, not the monitor: a scheduled check can finish in either order. The result claim rechecks assignment, version, credential, capability and pause state, then updates only the job. Neither execution errors nor expiry mark the monitor stale. See [SQLite/API](tests/integration/agent-dispatch.test.ts) and [D1](tests/runtime/d1.test.ts) for concurrent scheduled and manual leases.

Use poll server time plus monotonic elapsed time and subtract transport overhead from the available lease. Do not rerun a check because a result acknowledgement was lost. The server rejects stale, future, foreign or already consumed results. Sanitize diagnostics and derive TLS, WebSocket and ICMP outcomes from structured observations. This validates consistency, not proof that an agent actually contacted the target. An assigned executor is trusted with the target and its credentials. See the [wire and recovery guide](apps/docs/agents.md).

## Notification delivery

[Dispatcher](apps/web/src/backend/jobs.ts) claims up to five due outbox entries in due-time order using 30-second leases. Recheck maintenance, obsolete events and direct parents immediately before sending. Only fresh confirmed DOWN parents that are active and outside maintenance block delivery. Deferral advances eligibility by 60 seconds without consuming an attempt. Do not walk transitive parents or suppress checks and incidents. Test deliveries bypass dependency gating. Recovery may be delivered without a preceding delivered DOWN.

[Adapters](packages/notifications/src/index.ts) use the outbox ID as an idempotency key. A configured webhook secret signs the body with HMAC-SHA256. Treat external delivery as at-least-once: a timeout can follow a successful remote write. Bound requests, sanitize errors and never persist response bodies or credentials. Retry with backoff and bounded provider `Retry-After`; the fifth failed attempt marks the entry dead. Editing a channel does not replay dead letters.

## Authentication, API and UI

[Better Auth](packages/auth/src/index.ts) uses the Drizzle SQLite adapter without interactive transaction wrapping for D1 compatibility. Bootstrap creates a missing administrator only. Explicit password reset revokes sessions. Normal requests cannot sign up. Sign-in is rate limited; do not lower password hashing cost to fit a runtime budget.

[API routes](apps/web/src/backend/api.ts) allowlist auth endpoints. `/api/v1/*` requires the configured administrator's session and a matching Origin on mutations, except for the three scoped reads below. The authenticated OpenAPI endpoint describes routes and available request schemas. The agent bearer protocol and push token routes do not authorize administrator operations. Treat monitor and channel detail responses as secrets. A UUID idempotency key on supported creates identifies the resource; re-reading it does not recover a one-time token.

Server validation is authoritative. Expose bounded, known field paths and static diagnostics rather than raw parser values. The UI preserves drafts, opens relevant settings, focuses invalid controls and associates errors with fields. Keep enrollment disclosure out of query caches, browser storage and test artifacts. Bulk actions capture visible IDs before submission and apply an all-or-nothing update. Binding a JSON array avoids one D1 parameter per ID.

Migration `0007_account_security` leaves existing users unenrolled. Better Auth encrypts authenticator secrets and single-use recovery codes under `BETTER_AUTH_SECRET`. Enrollment requires a password and a valid time-based code before login changes. Password reset is not second-factor recovery.

The API key plugin hashes user-owned keys and never creates sessions. An Authorization header selects key verification without cookie fallback. Only GET inventory, history and incidents accept the matching read permission; inventory and incident responses omit messages and configuration. Key management is session-only. Each successful validation tracks usage in the database; include these writes when measuring D1. Test locally with `pnpm exec vitest run tests/integration/web/api.test.ts tests/runtime/d1.test.ts` (SQLite scope, revocation and recovery; local D1 creation, verification and enrollment setup). No live D1 usage measurement is implied.

The locale provider renders English on the server and first client pass, then reads the validated browser-local preference. Translate labels and known diagnostics, not user content, protocol values, API keys or setup commands. Calendar-only dates must not move through a timezone conversion. See the [translation catalog](apps/web/src/lib/translations.ts).

## Verification matrix

These are **recorded results from prior runs**, not a fresh run or a guarantee for the current checkout. “Pending” means the evidence below does not establish that scenario. Keep local fixtures, container runs and deployed acceptance separate. [Release criteria](PLAN.md#workers-free-acceptance-criteria) define the required workload.

| Area                 | Evidence on record                                                                                                                                                                                              | Not established or failed                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Workspace and UI     | Recorded localization run: 570 Vitest tests in 64 files, 32 Chromium scenarios, format/lint/Knip/type checks and workspace builds passed                                                                        | Not a full accessibility, security or translation audit                         |
| Node and SQLite      | Dev stack, production build/login/API, migration, bootstrap/reset, online backup and offline restore smoke passed                                                                                               | In-place container upgrade and disaster recovery                                |
| Compose              | Linux/arm64 dev and production smoke: local-CA Caddy HTTPS, secure cookies, API, push scheduling and persistence across recreation                                                                              | amd64 runtime, public ACME, full browser flow and container restore             |
| Worker deployment    | Earlier Wrangler orchestration: live health, login, API, manual HTTP, scheduled UP and history. Revised orchestration: mocked deployment tests for discovery, target protection, ordering, secrets and dry runs | Live fresh and existing installations using the revised deployer                |
| Native probe         | Local bundled RPC and D1 coverage; simulated DoH, TCP sockets and WS/WSS upgrades including failure cases                                                                                                       | Live scheduled DNS, TCP, WS/WSS, HTTP JSON and provider failure classification  |
| Agents and protocols | Local CLI/API and D1 lease/replay tests; isolated Linux/arm64 Docker runs for HTTP, JSON, TCP, DNS, TLS, WS/WSS and opt-in ICMP                                                                                 | Remote agent lifecycle, amd64, real IPv6 ping and internet-path acceptance      |
| Notifications        | Controlled signed DOWN/recovery webhook delivery in local fixtures; live channel detail and routing UI smoke                                                                                                    | Remote ntfy returned **HTTP 429**; successful deployed delivery not established |
| Free capacity        | Password verification measured roughly 43 ms CPU locally against a documented 10 ms Worker request budget; historical live login succeeded                                                                      | Deployed CPU attribution, sustained quota headroom and 72-hour soak             |

Historical deployment reference: the 2026-10-28 channel-editing smoke used app version `bf54bafe-82ea-4d34-b8fd-06f3f8ac3ee6` and saw 20 UP monitors. That snapshot was not a soak. The earlier canceled/hung RPC stopped reproducing on the exercised path; the underlying cause was not conclusively isolated. The ntfy 429 was pending retry after one attempt; two older dead letters had only generic diagnostics. Do not infer the same cause or successful delivery from another network.

### Runtime and tooling caveats

- Direct Miniflare integration avoids the Vitest 4 peer requirement of the previously evaluated Workers pool while retaining Vitest 5. Recorded local RPC runs used compatibility date `2026-08-01`; the Worker configs target `2026-10-25`. Recheck runtime-dependent decisions against deployed behavior.
- Vite deduplicates React and isolates prebundles between development, build and Playwright servers to avoid invalidating a live browser's dependency chunks. Recorded VitePress optional DocSearch peer, SSR CSS sourcemap and large UI/chart chunk warnings did not prevent builds.

## Verification commands

Use the root toolchain and [setup instructions](README.md#development). Run `pnpm build` for generated routes and production packaging, `pnpm check` for static checks and Vitest, and `pnpm test:e2e` for Chromium. Use `pnpm test:runtime` for focused runtime coverage. `pnpm benchmark:auth` measures local CPU only.

To verify CLI telemetry opt-outs, run `DO_NOT_TRACK=1 pnpm exec turbo telemetry status` and `env -u DO_NOT_TRACK -u WRANGLER_SEND_METRICS pnpm --filter @ispeachy/web exec wrangler telemetry status`. Both should report disabled; clearing the Wrangler environment variables checks the repository config itself. The Docker stages inherit the opt-out from `base`, and this does not change `observability.enabled` on either Worker.

With Docker available, `pnpm test:docker` covers the application stacks and `pnpm test:agent:docker` covers the agent lifecycle. Focused scripts use `pnpm test:<protocol>:docker` for `tcp`, `dns`, `tls`, `http-json`, `websocket` and `icmp`. The harness uses isolated projects, controlled targets and local certificate authorities; do not point it at production. Remote checks require an authorized account and a separate plan. Record runtime, target profile, workload, result and unresolved failures when updating the matrix.
