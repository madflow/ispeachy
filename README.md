# Ispeachy

Ispeachy is a single-admin uptime monitor you can self-host with Docker Compose or deploy to your own Cloudflare account. Check whether a website responds, an API returns the right data, or a scheduled job reports in on time. Track latency and incidents, get notified when something breaks, and share a public status page without exposing the dashboard.

![Checkout API monitor showing 99.98% uptime and two hours of response times](screenshots/latency.png)

- **Monitor without managing a server.** Run HTTP checks, monitor DNS records over HTTPS and receive push heartbeats on Cloudflare with two Workers and D1. The setup targets **Cloudflare Free** for small installations, with [CPU and quota limits](#cloudflare-free-and-other-trade-offs). No paid plan or external probe host is required for these checks.
- **Run on your own hardware.** Docker Compose includes SQLite, automatic HTTPS via Caddy, and built-in TCP, DNS, TLS and WebSocket checks. You can also keep the dashboard on Cloudflare and run an [outbound agent](apps/docs/agents.md) elsewhere without opening inbound ports.
- **Reduce alert noise.** Schedule [maintenance](apps/docs/maintenance.md), set [alert dependencies](apps/docs/dependencies.md), and [manage monitors by tag](apps/docs/organization.md). Send alerts to Slack, Discord, Telegram, ntfy or a webhook.
- **Share service health.** Publish status pages, embed [SVG badges](apps/docs/badges.md), or collect [Prometheus metrics](apps/docs/metrics.md). The dashboard is available in [English and German](apps/docs/localization.md).

[Deploy on Cloudflare](#deploy-on-cloudflare) · [Deploy with Docker](#deploy-with-docker-compose) · [Run locally](#development) · [Compare check types](#which-checks-run-where)

| Monitor dashboard                                                                        | Public status page                                                                                          |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| ![Dashboard showing 12 monitors and a failed WebSocket check](screenshots/dashboard.png) | ![Juniper Market status page showing current availability and recent check history](screenshots/status.png) |

## Configure a new installation

Run commands from the repository root. Run `make` or `make help` to list targets for development, checks, deployment, agents, and SQLite operations. The Makefile wraps the existing pnpm and Docker Compose commands; if you don't use Make, see the [deployment guide](apps/docs/deployment.md) and [testing guide](tests/README.md) for the underlying commands.

Cloudflare setup prompts for the administrator login and generates keys. For manual setup, copy the appropriate example environment file and replace all example credentials:

- `ADMIN_EMAIL` and `ADMIN_PASSWORD`: set the administrator login and a unique password (12–128 characters). The email is a login identifier only. There is no public signup or email delivery.
- `BETTER_AUTH_SECRET` and `ENCRYPTION_KEY`: run `openssl rand -base64 32` **twice** and use a different output for each value.

Use separate secrets for development and production. Keep the keys stable across upgrades and back them up separately from the database. Startup or deployment creates the administrator but never overwrites an existing password.

After signing in, use **Settings** to enable [two-factor login](apps/docs/operations.md#two-factor-login) or issue [read-only API keys](apps/docs/api.md#read-only-automation).

## Deploy on Cloudflare

> [!NOTE]
> **The single point of irony:** If Cloudflare goes down, your monitor might go down with half the internet. On the bright side, you probably won’t need an alert.

Use Node **26.12.1**, pnpm **12.15.0**, and a Cloudflare account with its `workers.dev` subdomain enabled.

```sh
make install
make cf-setup
make cf-login
make cf-dry-run CREATE_D1=1
```

`make cf-setup` is for new installations only. It creates `.env.cloudflare` without overwriting an existing file. Back it up securely.

`make cf-login` signs in once through Wrangler. The deployer passes the same token to `cf`. Skip login if you supply an API token. If you have access to several accounts, set `CLOUDFLARE_ACCOUNT_ID` before the dry run. The dry run reads account metadata and checks both Worker packages without changing cloud resources. Confirm the account and database, then publish:

```sh
make cf-deploy CREATE_D1=1
```

The deployer discovers the `workers.dev` URL, creates or reuses D1, applies migrations, provisions the administrator, then publishes the internal probe Worker and the dashboard Worker with its assets and schedules. Open the application URL and sign in.

**Upgrading?** Back up D1, keep your existing `.env.cloudflare`, and use `make cf-dry-run` followed by `make cf-deploy`. Both stop if D1 is missing. Only pass `CREATE_D1=1` for a new installation. See the [Cloudflare deployment guide](apps/docs/deployment.md#cloudflare--exactly-two-workers) for CI tokens, custom domains and recovery.

## Deploy with Docker Compose

Install Docker with Compose. No host Node or pnpm installation is needed.

```sh
cp .env.docker.prod.example .env.docker.prod
chmod 600 .env.docker.prod
# Edit .env.docker.prod as described above.
```

For **public HTTPS**, point your hostname at the server, make ports 80 and 443 reachable, and set these values in `.env.docker.prod`:

```dotenv
DOMAIN=monitor.example.com
CADDY_BIND_ADDRESS=0.0.0.0
```

For a **local HTTPS trial**, keep the `localhost` and loopback defaults instead. Caddy uses a [local certificate authority](apps/docs/deployment.md#test-the-production-stack-locally), so your browser may show a certificate warning.

```sh
make docker-prod
```

Open `https://monitor.example.com` (substitute your hostname) or `https://localhost` and sign in. Only Caddy publishes ports. Use `make docker-prod-logs` to follow logs and `make docker-prod-down` to stop the stack without deleting its SQLite or certificate volumes.

## Development

### Local Node

Use Node **26.12.1** and pnpm **12.15.0**. No Cloudflare account, Docker daemon or separate probe is needed.

```sh
make install
cp .env.example .env
chmod 600 .env
# Edit .env as described above.
make dev
```

### Docker with hot reload

With Docker Compose **2.32+**, use Watch to sync source changes into the container:

```sh
cp .env.docker.dev.example .env.docker.dev
chmod 600 .env.docker.dev
# Edit .env.docker.dev as described above.
make docker-dev
```

Both options migrate SQLite, provision the administrator, and start the [dashboard and API](http://localhost:3000), [live docs](http://localhost:3000/docs/) and monitoring, notification and retention jobs. Choose one at a time: both use port 3000 by default. Press Ctrl-C to stop. Use `make docker-dev-down` to remove the development containers without deleting volumes.

### Checks

Repository commands disable Turbo and Wrangler CLI usage reporting. For tools run directly, export `DO_NOT_TRACK=1`; for Wrangler crash reporting, export `WRANGLER_SEND_ERROR_REPORTS=false`. Worker logs and monitor metrics are unchanged. Docker Desktop usage reporting is controlled separately in its settings.

```sh
make build               # Generates route types needed by the checks
make check               # Formatting, lint, unused code, types, and Vitest
make playwright-install  # Install Chromium
make test-e2e            # Browser tests
make test-docker         # Isolated dev and production smoke tests (requires Docker)
```

See `make help` for focused suites and Docker agent acceptance tests, and the [testing guide](tests/README.md) for fixtures and direct pnpm commands. If port 3000 is already in use, run `PLAYWRIGHT_PORT=3107 make test-e2e`.

### Agents and SQLite maintenance

See the [agent guide](apps/docs/agents.md) for enrollment and required environment variables before using `make agent-enroll`, `make agent-run`, or `make docker-agent`.

Node maintenance targets read `.env` by default. Set `NODE_ENV_FILE` to select a different protected environment file, for example:

```sh
make backup-export NODE_ENV_FILE=.env.node.prod BACKUP_DIR=./backups/2026-12-13
```

The export directory must not exist yet. Before running `make backup-restore`, stop the server and point `DATABASE_PATH` at a nonexistent database. See the [backup and recovery instructions](apps/docs/operations.md#backups).

## Which checks run where?

| Monitor                                         | Cloudflare                                                            | Docker or Node               |
| ----------------------------------------------- | --------------------------------------------------------------------- | ---------------------------- |
| HTTP, [JSON assertions](apps/docs/http-json.md) | Built in                                                              | Built in                     |
| Push heartbeats                                 | Received by the app                                                   | Received by the app          |
| [DNS records](apps/docs/dns.md)                 | Cloudflare DoH (native mode); agent for port 53                       | Public resolver IP (port 53) |
| [TCP](apps/docs/tcp.md)                         | Native except Cloudflare IPs and port 25                              | Built in                     |
| [WebSocket](apps/docs/websocket.md)             | Native handshake on default ports; agent for messages or custom ports | Built in                     |
| [TLS certificates](apps/docs/tls.md)            | Requires a compatible agent                                           | Built in                     |
| [ICMP ping](apps/docs/icmp.md)                  | Opt-in Linux agent only                                               | Opt-in Linux agent only      |

Native TCP, DNS and WebSocket checks have local test coverage only. In strict gateway mode, all three require an agent. The HTTP gateway cannot execute them.

Enroll an [agent](apps/docs/agents.md) in the **Agents** dashboard and assign monitors explicitly. If an agent goes offline, its checks do not silently move to another location.

## Cloudflare Free and other trade-offs

- **Free-tier capacity:** Both Workers share account quotas. Scheduled checks, public traffic, logins, alerts and cleanup all count. Password verification measured about 43 ms of CPU locally, compared with the Workers Free 10 ms request budget. Local timing is not deployed CPU usage. Live login and scheduled HTTP checks have succeeded, but sustained operation on a fresh Free account is **not yet verified**. The deployer never enables a paid plan.
- **Outbound requests:** Native Cloudflare HTTP and WebSocket checks screen DNS results but cannot pin the connection to the screened address. Use trusted public destinations only. For DNS pinning, run the [optional HTTP gateway](apps/docs/deployment.md#egress-profiles-and-optional-strict-gateway) on a separate Node host or use Docker/Node, which pins connections directly. The gateway does not add other check types.
- **Docker operations:** You manage host uptime, updates and SQLite backups. Run only one application/scheduler replica per database. If the monitoring host goes down, its checks and alerts stop too.

Docker smoke tests cover local HTTPS and persistence across container recreation. The revised Cloudflare deployer still needs live validation, and deployed quota measurements and a 72-hour soak with 20 monitors remain outstanding. See [operations and security](apps/docs/operations.md) for deployment guidance.

## Project references

- [Feature inventory](PARITY.md) — supported profiles, gaps and intentional exclusions.
- [Development roadmap](PLAN.md) — priorities and release criteria.
- [Engineering reference](IMPLEMENTATION.md) — architecture and verification evidence.
- [Coding agent instructions](AGENTS.md) — repository conventions and checks.

You’ve reached the end of the README. Go enjoy some well-deserved downtime.
