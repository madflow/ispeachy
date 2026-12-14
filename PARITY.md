# Feature inventory and Uptime Kuma comparison

Compare the repository with **[Uptime Kuma 2.5.7](https://github.com/louislam/uptime-kuma/releases/tag/2.5.7)**, not upstream master. This is a feature comparison, not a compatibility guarantee. A gap does not commit us to building it. See [priorities](PLAN.md) and [operational evidence](IMPLEMENTATION.md#verification-matrix) separately.

- **Implemented** — supported in at least one stated execution profile.
- **Partial** — a related workflow exists, but an important part of the named capability is absent.
- **Missing** — no equivalent capability. An unrelated workaround does not count.
- **Excluded** — deliberately outside the product scope.

The monitor and provider inventories below use upstream identifiers for reproducibility. Other tables compare workflows and include Ispeachy-specific features; they are not a claim that Kuma has every listed feature. Recheck both pinned sources and local [contracts](packages/contracts/src/index.ts) when changing the baseline. Do not calculate a parity percentage from these tables: one type may cover multiple workflows.

## Monitor types

Source: [Kuma monitor selector](https://github.com/louislam/uptime-kuma/blob/2.5.7/src/pages/EditMonitor.vue). Count each option once, including conditional options. The first table shows what **each executor** can run. Strict means the Cloudflare application configured with the optional HTTP gateway. An assigned agent is a separate executor in either Cloudflare mode. A dash means no execution in that profile.

| Workflow (Kuma ID)                                          | Native Cloudflare      | Strict      | Node/Docker       | Outbound agent    | Status                                                                       |
| ----------------------------------------------------------- | ---------------------- | ----------- | ----------------- | ----------------- | ---------------------------------------------------------------------------- |
| [HTTP(S)](apps/docs/monitors.md) (`http`)                   | Yes                    | Yes         | Yes               | Yes               | Implemented                                                                  |
| HTTP keyword (`keyword`)                                    | Literal                | Literal     | Literal           | Literal           | Implemented as HTTP setting                                                  |
| [JSON query](apps/docs/http-json.md) (`json-query`)         | Pointer                | Pointer     | Pointer           | `http-json`       | Partial: presence and scalar comparisons, not general query expressions      |
| [TCP](apps/docs/tcp.md) (`port`)                            | Restricted             | —           | Yes               | Yes               | Implemented; Workers exclude Cloudflare IPs and port 25                      |
| [DNS](apps/docs/dns.md) (`dns`)                             | Cloudflare DoH         | —           | Resolver IP       | Resolver IP       | Implemented: A, AAAA, CNAME, MX, TXT and NS                                  |
| [Ping](apps/docs/icmp.md) (`ping`)                          | —                      | —           | —                 | Linux opt-in      | Implemented via iputils                                                      |
| [WebSocket](apps/docs/websocket.md) (`websocket-upgrade`)   | Default-port handshake | —           | Handshake or text | Handshake or text | Implemented; custom ports and first-message assertions require Node or agent |
| [Heartbeat](apps/docs/monitors.md#push-heartbeats) (`push`) | Application            | Application | Application       | —                 | Implemented; inbound, not dispatched                                         |
| [TLS expiry](apps/docs/tls.md) (separate Ispeachy type)     | —                      | —           | Yes               | Yes               | Implemented: identity, trust and leaf expiry thresholds                      |

### Other monitor types

These are absent as independently executed monitor types on **all** Ispeachy executors. The grouping is for navigation, not a proposed execution architecture.

| Area                  | Kuma identifiers                                                                     | Status and distinction                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Container and process | `docker`, `pm2`                                                                      | Missing. Running Ispeachy in Docker does not monitor containers.                                                  |
| Browser               | `real-browser`                                                                       | Missing. HTTP checks do not render pages or run JavaScript.                                                       |
| File transfer         | `sftp`                                                                               | Missing                                                                                                           |
| Group monitor         | `group`                                                                              | Partial. [Flat groups](apps/docs/organization.md#monitor-groups) show health, without group incidents or history. |
| Manual monitor        | `manual`                                                                             | Missing. Test check and manual status-page updates do not set monitor health.                                     |
| Distributed network   | `globalping`, `tailscale-ping`                                                       | Missing. Self-hosted agents and ICMP are not these integrations.                                                  |
| RPC and messaging     | `grpc-keyword`, `kafka-producer`, `mqtt`, `rabbitmq`                                 | Missing                                                                                                           |
| Infrastructure        | `ntp`, `radius`, `sip-options`, `smtp`, `snmp`                                       | Missing. A TCP connection does not validate the application protocol.                                             |
| Databases             | `sqlserver`, `mongodb`, `mysql` (including MariaDB), `oracledb`, `postgres`, `redis` | Missing                                                                                                           |
| Games                 | `gamedig`, `steam`                                                                   | Missing                                                                                                           |

## Configuration and scheduling

| Capability                                            | Status      | Boundary                                                                       |
| ----------------------------------------------------- | ----------- | ------------------------------------------------------------------------------ |
| HTTP methods, headers, body, status range and keyword | Implemented | Public HTTP(S) on standard ports; bounded redirects and responses              |
| Inversion                                             | Implemented | Ordinary HTTP, not HTTP JSON or socket checks                                  |
| Advanced JSON matching                                | Partial     | No deep equality, ranges, wildcards or filters                                 |
| DNS answer assertions                                 | Implemented | Presence, contains or exact set; no DNSSEC validation option                   |
| WebSocket customization                               | Partial     | Optional text send and literal comparison; no custom headers or subprotocols   |
| Certificate inspection                                | Partial     | No OCSP, STARTTLS or intermediate-expiry warnings                              |
| Push compatibility                                    | Partial     | Token rotation, grace, status, message and latency; not full API compatibility |
| Scheduled intervals                                   | Partial     | 60–86,400 seconds on every profile; no 20-second cadence                       |
| Manual test check                                     | Implemented | Application or assigned agent; no scheduled state changes                      |
| Configurable retries and incident thresholds          | Implemented | Per-monitor streaks and scheduled confirmation interval                        |
| Per-monitor proxy                                     | Missing     | The operator's strict egress gateway is not a selectable proxy                 |
| Private-network targets                               | Missing     | Blocked by destination policy, including on agents                             |

## Organization, history and incidents

| Capability                                            | Status      | Boundary                                                                       |
| ----------------------------------------------------- | ----------- | ------------------------------------------------------------------------------ |
| [Search, tags and filters](apps/docs/organization.md) | Implemented | Name/type/tag search, exact tag, state and paused filters                      |
| Nested groups                                         | Missing     | One flat group per monitor, plus tags                                          |
| Bulk actions                                          | Partial     | Pause/resume or group up to 100 visible records; no bulk edit, retag or delete |
| [Alert dependencies](apps/docs/dependencies.md)       | Implemented | Up to ten direct parents; no inherited check suppression                       |
| Uptime history and latency charts                     | Implemented | Seven days of detail, hourly/daily aggregates for 90 days                      |
| Incident timeline                                     | Implemented | Automatic opening and recovery; resolved incidents retained one year           |
| Advanced reporting                                    | Missing     | History queries and current gauges, not a report builder                       |

## Notifications

Source: [Kuma notification provider imports](https://github.com/louislam/uptime-kuma/blob/2.5.7/server/notification.js). Compare **provider modules**, not marketing counts or API equivalence. A generic webhook does not count as a dedicated integration. Local delivery code: [notifications](packages/notifications/src/index.ts) and [dispatcher](apps/web/src/backend/jobs.ts).

**Implemented:** `webhook` (signed), `slack`, `discord`, `telegram`, `ntfy`. Supports channel editing, per-monitor routing, queued test sends, delivery history, retries, dead letters, maintenance suppression and dependency deferral. Delivery evidence is separate from adapter availability.

**Missing dedicated adapters** (upstream module IDs, including SMTP email):

- **0–F:** `360messenger`, `46elks`, `alerta`, `alertnow`, `aliyun-sms`, `amootsms`, `apprise`, `bale`, `bark`, `bearsms`, `bitrix24`, `brevo`, `call-me-bot`, `cellsynt`, `clicksendsms`, `clickup`, `dingding`, `egosms`, `evolution`, `feishu`, `flashduty`, `flowtriq`, `fluxer`, `freemobile`.
- **G–M:** `HaloPSA`, `goalert`, `google-chat`, `google-sheets`, `gorush`, `gotify`, `grafana-oncall`, `gtx-messaging`, `heii-oncall`, `home-assistant`, `jira-service-management`, `keep`, `kook`, `line`, `lunasea`, `matrix`, `mattermost`, `max`, `milky`.
- **N–R:** `nextcloudtalk`, `nostr`, `notifery`, `notifyapp`, `octopush`, `onebot`, `onechat`, `onesender`, `ooredoo`, `openwa`, `opsgenie`, `pagerduty`, `pagertree`, `pinglet`, `plivo`, `promosms`, `pumble`, `pushbullet`, `pushdeer`, `pushover`, `pushplus`, `pushy`, `resend`, `rocket-chat`.
- **S:** `send-grid`, `serverchan`, `serwersms`, `sevenio`, `signal`, `signalgrid`, `signl4`, `sms-gateway`, `sms-planet`, `smsc`, `smseagle`, `smsir`, `smsmanager`, `smspartner`, `smtp`, `splunk`, `spugpush`, `squadcast`, `stackfield`.
- **T–Z:** `Webpush`, `teams`, `techulus-push`, `telnyx`, `teltonika`, `threema`, `turbosmtp`, `twilio`, `vk`, `vkteams`, `waha`, `wecom`, `whapi`, `wpush`, `wxpusher`, `yzj`, `zoho-cliq`.

## Maintenance

| Capability                                  | Status      | Boundary                                                             |
| ------------------------------------------- | ----------- | -------------------------------------------------------------------- |
| [One-off windows](apps/docs/maintenance.md) | Implemented | UTC timestamps, up to 31 days                                        |
| Recurring windows                           | Implemented | Daily or selected weekdays, IANA timezone, overnight and date bounds |
| Schedule controls                           | Implemented | Edit, convert, pause, resume, delete and overlap                     |
| Advanced recurrence                         | Missing     | No monthly rules, holiday calendars or cron expressions              |

## Public status and observability

| Capability                                            | Status      | Boundary                                                                 |
| ----------------------------------------------------- | ----------- | ------------------------------------------------------------------------ |
| Multiple status pages                                 | Implemented | Slugs, selected monitors, drafts, publishing and manual incident updates |
| Custom domain per page                                | Missing     | Deployment-wide DNS or reverse proxy configuration is different          |
| Branding                                              | Partial     | Title and description; no advanced branding or custom CSS                |
| [SVG badges](apps/docs/badges.md)                     | Partial     | Published-page aggregate only; no individual monitor badges              |
| [Prometheus metrics](apps/docs/metrics.md)            | Partial     | Published-page state and timing gauges only                              |
| Private scrape credentials and installation telemetry | Missing     | No authenticated installation-wide exporter                              |

## Administration, API and portability

| Capability                                                            | Status      | Boundary                                                                                      |
| --------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------- |
| Administrator authentication                                          | Implemented | Provisioned account, password login, sessions and explicit operator reset                     |
| [Two-factor authentication](apps/docs/operations.md#two-factor-login) | Implemented | Optional authenticator app and single-use recovery codes                                      |
| [REST API and discovery](apps/docs/api.md)                            | Implemented | Administrator session, Origin checks on writes, generated OpenAPI and public status endpoints |
| [Scoped automation API keys](apps/docs/api.md#read-only-automation)   | Implemented | Revocable read scopes for inventory, history and incidents; no writes                         |
| Inventory pagination                                                  | Missing     | Monitor list returns at most 100 records                                                      |
| [Backup and restore](apps/docs/operations.md#backups)                 | Implemented | SQLite operator tools; D1 uses Cloudflare tooling                                             |
| Portable configuration import/export                                  | Missing     | Database backups are not configuration exchange files                                         |
| Kuma migration                                                        | Missing     | No version-specific importer                                                                  |
| [Localization](apps/docs/localization.md)                             | Partial     | English and German interface, not the full upstream catalog                                   |
| [Accessible form validation](apps/docs/validation.md)                 | Implemented | Inline errors, field paths, summaries and focus management; no certification implied          |

## Ispeachy deployment and agent capabilities

| Capability                                       | Status      | Boundary                                                                            |
| ------------------------------------------------ | ----------- | ----------------------------------------------------------------------------------- |
| [Cloudflare deployment](apps/docs/deployment.md) | Implemented | Two Workers, D1, static assets and Cron; no claim of sustained Free capacity        |
| Node and Docker                                  | Implemented | SQLite/WAL, single scheduler, optional Compose HTTPS via Caddy                      |
| Strict HTTP egress                               | Implemented | Optional external pinned-address Node gateway; no native fallback                   |
| [Agent management](apps/docs/agents.md)          | Implemented | Inventory, one-time enrollment, renewal, revocation and capability-aware assignment |
| Remote job execution                             | Implemented | Outbound polling, leases, authenticated results and stale coverage when unavailable |
| Configuration protection                         | Implemented | Encrypted monitor/channel configuration and hashed agent/push credentials           |

## Intentional exclusions

**Excluded:** multiple administrators, tenancy, organizations, public signup, invitations, account-verification and password-reset email, and drop-in Kuma database or Socket.IO compatibility. Optional SMTP notifications and a version-specific configuration importer are separate gaps, not account or protocol compatibility commitments.
