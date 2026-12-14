# ICMP ping monitoring

ICMP is available **only through an explicitly opted-in Linux user-hosted agent**. It is not a native Cloudflare, application/Node, or strict HTTP gateway check.

Choose **ICMP ping (agent)**, enter a public **Host** (hostname or IP, not URL or port), and select an enrolled agent advertising `icmp`. Older/default agents cannot receive these jobs. The form never selects an executor automatically; no compatible agent means Save is disabled. Edit preserves assignment. **Test check** uses the configured executor, including an [assigned agent](agents.md), without fallback or changes to scheduled history.

## Measurement and failures

Each check sends **one** ICMP echo request to one screened numeric address; there are no retries within a check, shell commands, user-supplied flags, packet payloads or arbitrary executable paths. All DNS answers must be public; mixed private/public answers, metadata, scoped IPv6, private/reserved literals and alternate private address spellings are rejected before execution. The pinned numeric argument prevents a second DNS lookup by ping.

A reply is a successful observation; no reply is a failed target observation. The shared thresholds (two consecutive failures by default), incident, recovery, notification and maintenance rules apply. A firewall may block ICMP while HTTP works: ping reachability is **not** application health.

Latency is the single packet's **round-trip time in milliseconds**, not DNS/preflight time, process startup or HTTP latency. No-reply latency is null. The 1–10-second monitor timeout includes DNS and process work; the packet wait leaves a short cleanup margin. Process count is capped at five and combined stdout/stderr at 4 KiB; cancellation/deadlines kill and reap the child.

Missing/wrong ping binary, permission problems, local routing/resource failures, malformed output, resolver/policy errors and lost coverage are infrastructure failures: **stale, not invented target DOWN**. Only clean iputils no-reply results become failed observations. Server-side validation requires structured reply/no-reply results and bounded RTT; safe messages, success and latency are recomputed rather than trusting raw agent diagnostics.

## Linux process opt-in

Install your distribution's **iputils ping** at `/usr/bin/ping`, owned by root and not group/world writable. The agent rejects other platforms/implementations. Configure unprivileged ICMP datagram sockets for the agent's group according to your host/container policy, then explicitly set:

```bash
export AGENT_ENABLE_ICMP=true
pnpm agent enroll  # existing secure enrollment setup still applies
pnpm agent run
```

Use the same setting on enrollment and every run. Missing/false leaves ICMP disabled. Opt-in startup checks Linux, binary ownership, iputils identity and a bounded IPv4 loopback permission self-test **before enrollment/heartbeat**. Failure stops startup with configuration guidance; it does not claim capability or grant permissions. The loopback self-test is not permission to monitor private destinations. IPv6 destinations additionally need working IPv6 routing/ping sockets; the IPv4 self-test does not certify that network.

Enabling ICMP on an already enrolled agent requires restarting with this flag and waiting for its capability heartbeat. Disabling it likewise removes the capability after heartbeat. Until then, unsupported jobs are rejected and coverage can become stale. Do not grant `CAP_NET_RAW`, make ping setuid, or run the whole agent as root just to work around a failed self-test.

## Optional Docker packaging

The standard `agent-runtime` image and `compose.agent.yaml` remain unchanged and do not enable ICMP. Explicitly select the additive override:

```bash
docker compose -f compose.agent.yaml -f compose.agent.icmp.yaml up --build -d
```

Keep the normal [agent setup](agents.md#run-the-docker-agent) credentials, HTTPS origin and owner-only state volume. The optional `agent-icmp-runtime` stage installs iputils and removes ping's setuid/file capabilities. The override opts in and configures **namespaced** `net.ipv4.ping_group_range=1000 1000` for the image's non-root group. This permits ICMP **datagram** sockets, not arbitrary raw sockets; it changes no host sysctl. Existing `cap_drop: ALL` and `no-new-privileges` remain in force. No `cap_add`, host networking, privileged mode or Docker-socket mount is added.

This namespaced sysctl is an explicit operator-selected network permission. Some rootless/container environments disallow it; startup then fails closed. Check your runtime/kernel policy rather than automatically escalating privileges. Removing the override/flag disables ICMP; existing ICMP assignments become stale until deliberately reassigned to another capable agent or paused.
