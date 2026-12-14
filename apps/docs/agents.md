# Outbound agents

Run an agent on a trusted Node or Docker host to check public targets from that network. The agent connects outbound to Ispeachy and needs no inbound port. It supports HTTP, HTTP JSON, TCP, DNS, TLS and WebSocket checks. [ICMP echo](icmp.md) requires explicit Linux opt-in. Enrollment does not permit checks against private addresses.

Use an agent for [TCP destinations blocked by Workers](tcp.md), [WebSocket messages or custom ports](websocket.md), certificate expiry checks and strict gateway deployments that need non-HTTP checks. There is no automatic switch to an agent.

For [DNS checks](dns.md), an agent uses an explicit resolver IP on port 53. To move a Cloudflare DoH monitor to an agent, edit the monitor and change the resolver and executor together.

## Dashboard management

Open **Agents** in the sidebar (or `/agents`). The authenticated inventory shows pending, expired, online, offline and revoked records, the agent ID, version, last heartbeat, enrollment/revocation times and last-reported capabilities. It refreshes every 30 seconds while visible; **Refresh agents** updates it immediately. Online means a heartbeat less than 90 seconds old, not target health. Failed refreshes mark displayed data as potentially outdated. Revoked records count toward the 20-record limit; renew/reuse a record rather than trying to delete its slot.

1. Choose **Add agent**, enter a recognizable name and choose **Create agent**. Errors remain inline without clearing the name.
2. The one-time enrollment dialog masks the token by default. Explicitly reveal/copy it if needed. **Copy setup commands** copies a non-secret Bash script using the current HTTPS origin (or an explicit HTTP-loopback development opt-in), a per-record state-directory example and a hidden token prompt. It never embeds the token in command arguments or shell history. Run it from the repository root on a trusted agent host, or follow the Docker instructions below. Non-loopback HTTP origins cannot generate an enrollment command; configure HTTPS instead of weakening transport policy.
3. The token is only available in this dialog. Closing, navigation, page hiding, back/forward-cache restoration, expiry, authorization loss or a refreshed consumed/revoked/replaced record removes disclosure. **Check enrollment status** refreshes the inventory; it does not fetch or issue a token. There is no reveal-old-token action. Clipboard contents are under operator control and may persist/sync: clear them after use. Browser-clock expiry is advisory; the server enforces the actual deadline.
4. After enrollment, explicitly choose the compatible agent in a monitor's **Executor** field. Nothing is assigned automatically. Choose **Test check** on the saved monitor to run it through that agent.

**Renew enrollment** and **Revoke** open confirmation dialogs. Renewal immediately invalidates old credentials/tokens/jobs and reactivates a revoked record for enrollment. Stop the old agent first; securely archive/remove its old `credential.json` only after stopping it before re-enrolling into the same state directory. Renewal does not overwrite a live process's credential file. Revocation retains the inventory record. Both actions preserve existing monitor assignments: missed checks eventually become stale, never assumed target DOWN, and no different agent/application executor is substituted.

Token-issuing requests have a ten-second client timeout and are never automatically retried. Closing/hiding a pending request aborts the browser request, not an already committed server operation. If a response is lost, refresh inventory and renew that record deliberately; do not create duplicate records blindly.

## Enrollment and access

Only the sole administrator's authenticated session can manage agents and assignments. Mutations require the configured application Origin. All management and agent responses use `Cache-Control: no-store`. Bearer credentials do not grant access to administrator or push APIs, and administrator cookies do not authenticate agent endpoints.

| Endpoint                             | Authentication              | Behavior                                                                                                                                                                                        |
| ------------------------------------ | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/agents`                 | Administrator session       | List up to 20 agents; never return token hashes or credentials                                                                                                                                  |
| `POST /api/v1/agents`                | Administrator session       | Body `{ "name": "Home" }`; create an agent and return `{ id, enrollmentToken, expiresAt }` once                                                                                                 |
| `POST /api/v1/agents/:id/enrollment` | Administrator session       | Invalidate previous credentials/tokens and jobs immediately; return a new enrollment token for the same inventory slot                                                                          |
| `DELETE /api/v1/agents/:id`          | Administrator session       | Revoke the agent, clearing credentials and enrollment tokens; retain its inventory record                                                                                                       |
| `PUT /api/v1/monitors/:id/agent`     | Administrator session       | Body `{ "agentId": "<UUID>" }` assigns an HTTP/HTTP-JSON/TCP/DNS/TLS/WebSocket/ICMP monitor; `{ "agentId": null }` restores the application executor only if its runtime supports that protocol |
| `POST /api/agent/enroll`             | One-time token in JSON body | Atomically consume enrollment and return `{ id, credential, protocolVersion, heartbeatIntervalSeconds }`                                                                                        |
| `POST /api/agent/heartbeat`          | Agent bearer credential     | Update liveness and declared capabilities                                                                                                                                                       |
| `POST /api/agent/jobs/poll`          | Agent bearer credential     | No body required; return `{ items, pollIntervalSeconds: 5, serverTime }` with only this agent's current assigned jobs                                                                           |
| `POST /api/agent/results`            | Agent bearer credential     | Submit a versioned result; HTTP 200 if consumed, 409 for inactive/stale/replayed jobs, 401 for invalid/revoked credentials                                                                      |

Enrollment request (replace `<enrollmentToken>` with the one-time token):

```json
{
  "token": "<enrollmentToken>",
  "protocolVersion": 1,
  "version": "0.7.0",
  "capabilities": ["http", "http-json", "tcp", "dns", "tls", "websocket"]
}
```

Heartbeat uses the same body without `token`. Declare only supported capabilities. The server rejects duplicate or unknown capabilities and unsupported protocol versions. Assignment requires an enrolled, non-revoked agent advertising the exact protocol: `http` does not cover `http-json` or `websocket`. To advertise `icmp`, follow the [Linux setup](icmp.md). After upgrading, wait for a successful heartbeat before assignment.

Enrollment tokens expire after ten minutes, are single-use and contain 256 random bits. Persistent credentials have a separate prefix and independent randomness. Only SHA-256 hashes are stored; raw values are returned once. A retry after a lost successful enrollment response requires a new administrator-issued enrollment token. Renewal also recovers a lost credential and invalidates leases issued to the previous credential.

Never put credentials in URLs, browser storage, logs or source control. Use HTTPS in production. The agent stores its credential in an operator-owned file with restrictive permissions. Enroll only trusted agents: assignment intentionally gives that executor the target URL, headers/body and assertions needed to check the monitor, and the server cannot prove that an enrolled executor actually contacted the target.

The inventory is capped atomically at 20 records, including revoked records. Renew/reuse records instead of creating replacements indefinitely. Heartbeats must be at least 30 seconds apart (including after enrollment); earlier requests receive HTTP 429 and `Retry-After: 30`. An enrolled agent becomes offline after 90 seconds without a heartbeat. Polling does not replace heartbeats.

## Assignment, polling and results

Assignment is a separate administrator action, never an implicit capability-based choice. It increments the monitor configuration version, invalidates previous leases and marks coverage stale until a new observation. Editing the monitor's ordinary configuration preserves its assignment. Push monitors cannot be assigned.

**Test check** queues a one-time job for the assigned agent only. The dashboard waits up to 45 seconds. Tests share the installation limit of ten per hour and the agent's usual concurrency limit. They never run locally, change scheduled status or history, or trigger notifications. If a test is unavailable or expires, check that the monitor is not paused and that the assigned agent is online, polling and still advertises the required capability. Edits, reassignment, renewal or revocation can invalidate the result. See the [API guide](api.md) for polling.

For each due assigned monitor, the existing scheduler checks that the agent is enrolled, protocol-capable and recently online, then creates a job with a 45-second expiry. The database stores only identifiers, version, slot, lease, expiry, delivery/consumption markers and a credential hash; target configuration stays encrypted in the monitor record. No catch-up backlog is executed. Offline/revoked/unavailable agents mean stale coverage, not target DOWN, with no fallback to another executor.

Polls have a conditional five-second frequency limit (HTTP 429 with `Retry-After: 5`). A poll returns at most five jobs, with at most five uncompleted, delivered, unexpired jobs in flight per agent. Delivery is claimed atomically; another poll does not redeliver that lease. Configurations are returned only after ownership, credential generation, lease, monitor version, assignment, expiry and pause checks. Provider routing IDs and UI tags are stripped from executor configurations. The existing monitor-input body bound and five-job batch keep responses bounded.

Job envelope:

```text
{
  protocolVersion: 1,
  jobId, agentId, lease, monitorVersion,
  job: { id: monitorId, slot, expiresAt, config }
}
```

Result envelope:

```text
{
  protocolVersion: 1,
  jobId, lease,
  result: { success: true, observation: { ok, latency, message, observedAt } }
}
```

Infrastructure failure uses `result: { success: false, error: { code: "EXECUTION", message } }`. A timeout or unexpected target response is a failed **observation**, not an infrastructure error. Protocol schemas are in `packages/contracts/src/index.ts`.

The credential establishes agent identity; a caller cannot supply a different agent ID. Results must belong to a delivered, unconsumed, unexpired lease for the current monitor version and assignment. Results after reassignment, pause, deletion, renewal or revocation are rejected. Observation timestamps must be at or after delivery, not in the future, and no more than 60 seconds old. The agent anchors result timestamps to the poll's `serverTime` and advances that clock monotonically, avoiding dependence on a perfectly aligned local wall clock. It subtracts the entire measured API round-trip plus a safety margin from the usable lease. Keep server clocks synchronized; large server clock jumps can still invalidate leases.

For scheduled jobs, successful result consumption, observation/history writes, state transitions, incidents and outbox entries share one atomic lease/configuration/credential guard. Concurrent submissions have one winner; replays receive HTTP 409. Infrastructure errors consume the job and mark coverage stale without a failed observation or notification. Agent-supplied diagnostic text is not persisted: observations use `OK` / `Agent check failed`, and infrastructure errors use `Agent execution unavailable`, preventing arbitrary messages from copying target credentials/body data into incidents or public history. TLS results additionally require a bounded structured outcome or verified validity timestamps; the server derives safe messages and expiry success/failure from those fields and the stored thresholds, not arbitrary agent text or its claimed `ok`. WebSocket results likewise require bounded mode-compatible states; the server recomputes success/failure and messages without echoing application text. ICMP requires reply/no-reply state and a compatible bounded RTT; the server recomputes success, latency and safe messages.

Each scheduler tick expires/cleans at most 1,000 old jobs and marks matching incomplete monitor leases stale, even for monitors with longer intervals. Missing results never fabricate target downtime. Lost poll responses are not redelivered; coverage remains unknown/stale until a subsequent scheduled job succeeds. A lost result acknowledgement can mean the first submission committed; the retry receives HTTP 409, not permission to execute again. Maintenance and existing incident debounce/recovery rules apply to agent observations.

## Run the Node agent

Use the repository's pinned Node/pnpm toolchain and run `pnpm install --frozen-lockfile`. The agent is a POSIX Node process (Linux/macOS); it serves no incoming HTTP port and needs no public IP. It connects outbound to the configured application origin and assigned public targets.

1. Confirm the application is reachable from the agent host over HTTPS.
2. As the administrator, use **Agents → Add agent** and copy the one-time token, or call `POST /api/v1/agents` with `{ "name": "Home" }` using your authenticated administrator API client and save the returned enrollment token temporarily. Administrator calls require the normal session cookie and application Origin; never give the agent your administrator password/cookie.
3. Enroll and start from the repository root:

```bash
export AGENT_SERVER_URL=https://your-app.example
export AGENT_STATE_DIR="$PWD/data/agent"
# Bash: read without placing the token in shell history or process arguments.
read -rsp 'Enrollment token: ' AGENT_ENROLLMENT_TOKEN; echo
export AGENT_ENROLLMENT_TOKEN
pnpm agent enroll
unset AGENT_ENROLLMENT_TOKEN
pnpm agent run
```

Alternatively, set `AGENT_ENROLLMENT_TOKEN_FILE` to an owner-only regular file containing the token, instead of the inline environment variable. Secret files must have no group/other permission bits, be owned by the process user, not be symlinks and be at most 256 bytes. Enrollment can also happen on the first `run` if no credential exists and a token is supplied. It is never automatically repeated after an ambiguous enrollment response, missing token, revocation or authentication failure.

4. Assign an HTTP/HTTP-JSON/TCP/DNS/TLS/WebSocket/ICMP monitor with `PUT /api/v1/monitors/:id/agent`, body `{ "agentId": "<enrolled ID>" }`. The ID comes from the administrator create/list response. Assignment is optional for application-supported protocols; ICMP always requires a compatible explicitly assigned agent.

`AGENT_SERVER_URL` must be an HTTPS origin, not a URL with credentials, a path, query or fragment. Redirects are not followed, so credentials cannot be forwarded to a redirected origin. HTTPS application origins may use operator-controlled ports/private networks; **check targets** still obey the public-address policy (HTTP standard ports; TCP/TLS/WebSocket ports 1–65535; DNS requires a public literal resolver on port 53). For local API development only, `AGENT_ALLOW_HTTP_LOOPBACK=true` permits HTTP on `localhost`, `127.0.0.1` or `[::1]`. It does not allow plaintext remote origins or private check targets. Custom HTTPS certificate authorities should be configured with Node's `NODE_EXTRA_CA_CERTS`, never by disabling TLS verification.

### State, shutdown and failures

- `AGENT_STATE_DIR` defaults to `data/agent`. It must be a real owner-only directory (`0700`); the agent refuses insecure ownership/permissions instead of silently changing an existing directory. Keep its parent path under operator control.
- `credential.json` contains the server-bound agent credential, not the administrator/enrollment secret. It is atomically created without overwrite, owner-only (`0600`) and never logged. Restarting reuses it; changing the server origin fails closed. Back it up as a secret, or re-enroll after loss.
- Only one process can hold `agent.lock`. A clean SIGINT/SIGTERM aborts API requests and check execution, waits for bounded in-flight work, then removes the lock. A stopped runner has a final 15-second process-exit limit for residual OS DNS work. An interrupted check is not reported as target DOWN. If the process is killed/crashes, a lock may remain: confirm no agent uses the directory before manually removing `agent.lock`; there is no automatic stale-lock takeover.
- Heartbeats run independently of job execution. Polling is non-overlapping with at most five concurrent checks. API requests have a ten-second bound, target responses have the existing size/redirect/timeout bounds, and execution/submission must fit the lease. Nearly expired jobs are skipped rather than shortening a monitor's target timeout and inventing downtime. Pending OS DNS lookups are bounded even when cancellation cannot stop `getaddrinfo` itself.
- Transient API/network failures back off to at most 60 seconds, honoring bounded `Retry-After`. Result delivery can retry up to three times within its lease, but the target check is never rerun for a delivery retry. HTTP 409 discards an inactive/already-consumed result; invalid/revoked credentials and malformed protocol responses stop the process. No automatic re-enrollment, executor fallback or persistent catch-up queue exists.
- Logs contain fixed event names/statuses, never credentials, target URLs/headers/body data or raw API error bodies. Check diagnostics sent by the agent are generic; backend sanitation remains in place.
- `pnpm agent health` exits zero if an authenticated API contact was recorded within 90 seconds; otherwise it exits nonzero. This reports recent connectivity, not proof every target is healthy or a detached daemon is running.

For operator re-enrollment: stop the agent, obtain a fresh token from `POST /api/v1/agents/:id/enrollment`, remove/archive the old `credential.json` securely, and enroll again into the same state directory. Do not overwrite an active process's credential or automatically retry a consumed token. Enrollment returns the new credential once, so a lost response or failure to persist it requires a new administrator-issued token.

`pnpm build` also creates a standalone production package in `apps/agent/dist` and checks that its CLI imports in isolation. With the environment above set, it can run outside the repository using `node --import tsx src/cli.ts run` from that package directory.

## Run the Docker agent

Run `compose.agent.yaml` separately from the application stack. It connects to your existing HTTPS installation:

```bash
export AGENT_SERVER_URL=https://your-app.example
read -rsp 'Enrollment token: ' AGENT_ENROLLMENT_TOKEN; echo
export AGENT_ENROLLMENT_TOKEN
docker compose -f compose.agent.yaml up --build -d --wait
# Once enrolled, remove the bootstrap token and recreate the container.
unset AGENT_ENROLLMENT_TOKEN
docker compose -f compose.agent.yaml up -d --force-recreate
```

The container runs as an unprivileged user and keeps credentials in a private volume. Its health check measures recent contact with Ispeachy. Compose drops all capabilities, prevents privilege escalation, makes the root filesystem read-only, and mounts a small temporary filesystem. Fatal exits have at most three automatic restarts; transient network outages retry inside the running process. No inbound ports, Docker socket or private-network policy exception is configured. Removing the state volume loses its credential and requires operator re-enrollment. Do not print environment/Compose expansions containing the enrollment token to logs; it can be removed from container configuration after bootstrap without losing the volume credential.

For Linux ICMP, explicitly select the [optional image/Compose override and ping-socket policy](icmp.md#optional-docker-packaging). The default image/Compose configuration stays ICMP-disabled.

## Request volume

At five-second polling and 30-second heartbeat intervals, 20 agents send 345,600 polls and 57,600 heartbeats per day, before result submissions. On Cloudflare, budget for these requests and the D1 writes for heartbeats and job processing.
