# Development roadmap

Use this file to choose the next task. [PARITY.md](PARITY.md) inventories capabilities, including gaps we have **not** committed to closing. [IMPLEMENTATION.md](IMPLEMENTATION.md) records architecture and verification evidence. Remove completed work here once the corresponding reference is updated.

## Product direction

Build a self-hosted uptime monitor for one administrator. Keep the two-Worker Cloudflare installation useful without a separate host, and support a standalone Node/Docker installation. Use explicitly selected outbound agents for checks that require a different network location, runtime or permission.

- Do not require paid infrastructure, an email service or an agent for basic website monitoring. Never change cadence, weaken authentication or switch executors silently to fit a quota.
- Keep public targets as the default. Enrollment alone must not grant access to private networks or a Docker socket.
- Multi-tenancy, public signup, account email workflows and drop-in Kuma database or Socket.IO compatibility are out of scope. An optional SMTP **alert channel** is a separate decision.

## P0 — Release acceptance

**Start here:** verify the revised deployer against a disposable installation before upgrading an existing one. Record verdicts in the [verification matrix](IMPLEMENTATION.md#verification-matrix). These are acceptance tasks, not requests to reimplement working features.

- [ ] Validate both Worker packages with a dry run. Verify a fresh Free-account deployment, then an existing installation with a known D1 UUID, backups and `--existing`. Confirm the origin, migrations, administrator login, encrypted configuration, internal probe binding and all three schedules. Verify that a missing database cannot trigger replacement on upgrade.
- [ ] Run controlled live HTTP and HTTP JSON checks, native DoH, TCP and WS/WSS handshakes. Compare manual and scheduled outcomes, including negative answers, refusal, timeout, redirects and platform denial. Confirm strict mode rejects unsupported protocols and gateway loss never causes native fallback.
- [ ] Exercise an assigned agent against the deployed API. Verify enrollment, scheduled results, offline coverage, revocation and no fallback. Keep agent traffic out of the baseline Free measurement below.
- [ ] Prove the full DOWN → delivery → recovery path against a controlled receiver. Check signatures, retries, deduplication at the receiver, maintenance and parent deferral. Resolve or document the remote ntfy 429 with a successful delivery from the deployment, not just a local request.
- [ ] Measure deployed CPU for password verification, SSR, scheduled work and probe RPC. Check current plan limits, service-binding accounting, subrequests, D1 reads/writes (including indexes), storage, cleanup and outbox lag. Local CPU measurements are not a substitute.
- [ ] Run the Free workload below and publish the measurements and verdict in the engineering reference.
- [ ] Exercise clean installs, upgrades and recovery on Linux/amd64 as well as arm64. Restore an actual container backup with the original keys, then verify login, decryption, scheduling and notification delivery. Test the production browser flow and public ACME issuance/renewal separately from local-CA HTTPS.

### Workers Free acceptance criteria

Run **20 enabled HTTP monitors at 60-second intervals for 72 hours** on a fresh Free account. Record runtime versions, target mix, traffic from login/dashboard/public pages, alert volume and any competing account usage. Exercise other protocols separately and report their additional cost; do not extrapolate HTTP-only results to an arbitrary mix.

- At least 99% of healthy steady-state checks start within 30 seconds of their scheduled minute. Account for missed checks, not just successful completions.
- Retain at least 10% daily quota headroom under the documented traffic envelope, with no systematic CPU-limit failures. The design target of three steady-state row writes per check is 86,400 writes/day **before** supporting work, not a measured total.
- If a gate fails, identify the bottleneck, optimize and rerun, or explicitly revise the supported workload. Do not claim Free readiness from login or a short smoke test.

## P1 — Everyday monitoring and administration

- [ ] Add scoped, revocable automation credentials. Start with read-only inventory and history; separate write permissions and prevent access to decrypted secrets by default.
- [ ] Add single-admin two-factor authentication with a tested recovery path.
- [ ] Make failure/recovery thresholds and retry behavior configurable; preserve existing defaults on upgrade and distinguish retries from scheduled intervals.
- [ ] Add manual agent checks without local fallback or side effects on scheduled history.
- [ ] Add API pagination, monitor groups and bulk configuration editing. Make selection across pages explicit and preserve hidden monitors.
- [ ] Add versioned configuration export/import with secret handling, validation and a preview. Keep this separate from full database recovery.
- [ ] Support domain mapping per status page and page-level branding.
- [ ] Add authenticated installation-wide metrics, including scheduler, quota and delivery health. Keep public metrics scoped to published selections.
- [ ] Decide where optional SMTP alert delivery can run without adding a required mail service. Prioritize additional providers by demand, starting with Gotify, Pushover, Teams, Matrix and PagerDuty.

## P2 — Self-hosted execution

- [ ] Define an explicit private-destination policy before adding private-service checks. Specify permitted destinations, credential exposure, audit behavior and revocation. Keep metadata endpoints inaccessible.
- [ ] Evaluate Docker container health through a narrowly scoped integration. Do not give the default agent unrestricted daemon access.
- [ ] Add PostgreSQL, MySQL and Redis checks, then MQTT and SMTP service checks. Define what each successful observation proves and how credentials are protected.
- [ ] Support configurable outbound proxies without bypassing destination policy.
- [ ] Design 20-second scheduling for capable self-hosted profiles. Address scheduler frequency, leases, budgets and history resolution before relaxing input validation.
- [ ] Evaluate isolated real-browser checks with explicit runtime and resource limits.

## P3 — Additional integrations

Candidates, not release gates. Select one protocol at a time based on operator demand and the ability to test it safely.

- [ ] SQL Server, MongoDB and Oracle Database.
- [ ] SNMP, NTP, RADIUS and SFTP.
- [ ] Kafka, RabbitMQ and gRPC.
- [ ] Steam and GameDig server checks.

## P4 — Advanced functionality

- [ ] Extend HTTP and JSON comparisons beyond literal text and scalar equality.
- [ ] Evaluate STARTTLS, intermediate certificate expiry and revocation checks. Revisit native Worker expiry only if the deployed runtime exposes verified peer metadata.
- [ ] Add monthly recurrence and calendar exceptions with timezone boundary tests.
- [ ] Extend reporting and localization based on usage.
- [ ] Consider a version-specific Kuma configuration importer after native import is stable.

## Definition of done

For each change, define supported profiles, failure semantics and upgrade behavior. Test the affected contracts, persistence and runtimes, including unsupported combinations. Cover visible workflows in English and German. Run the relevant [verification commands](IMPLEMENTATION.md#verification-commands) and record what was actually tested. Update the inventory, engineering reference and [operator guides](apps/docs/index.md) as applicable. A local pass closes implementation work, not an outstanding live acceptance gate.
