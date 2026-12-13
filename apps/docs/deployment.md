# Deployment

## Docker Compose

The production image uses **node:26.12.1-trixie-slim** (Debian 13), pinned by multi-platform manifest digest. The application runs as the unprivileged node user. SQLite uses a named volume and WAL. Startup migrates the database and provisions the sole administrator without overwriting an existing password. Only one application/scheduler replica is supported.

Install Docker with Compose. Run the commands below from the repository root. You do not need Node or pnpm on the host.

### Production: compiled application behind Caddy

```sh
cp .env.docker.prod.example .env.docker.prod
chmod 600 .env.docker.prod
# Edit the file: set ADMIN_EMAIL and ADMIN_PASSWORD (12–128 characters).
# Run openssl rand -base64 32 twice, once each for BETTER_AUTH_SECRET and ENCRYPTION_KEY.
# For a public server, also set DOMAIN=monitor.example.com and CADDY_BIND_ADDRESS=0.0.0.0.
docker compose --env-file .env.docker.prod -f compose.prod.yaml up --build -d --wait
# Equivalent when pnpm is installed: pnpm docker:prod
```

Only Caddy publishes ports: **80/TCP**, **443/TCP** and **443/UDP** (HTTP/3). The application port stays private on the Compose network. Caddy starts after application health checks pass, preserves the original Host, manages forwarded headers, redirects HTTP to HTTPS and automatically provisions/renews certificates. Caddy's certificate state is persisted in separate `caddy-data` and `caddy-config` volumes. Do not expose its admin API.

For public HTTPS, point the domain's A/AAAA records at the server and make ports 80/443 reachable. Set `DOMAIN` to a hostname only, without a scheme/path/port. The auth origin defaults to `https://DOMAIN`; if publishing another HTTPS port, explicitly set `BETTER_AUTH_URL` to the matching origin. A CDN or another proxy in front of Caddy needs a separately reviewed trusted-proxy configuration.

#### Test the production stack locally

The production example defaults to `DOMAIN=localhost` and loopback-only Caddy ports, so it can be tested without public DNS. Open `https://localhost`. Caddy uses its **local CA**, not a publicly trusted certificate. For curl, export and explicitly trust only this test CA:

```sh
docker compose --env-file .env.docker.prod -f compose.prod.yaml cp \
  caddy:/data/caddy/pki/authorities/local/root.crt /tmp/ispeachy-caddy-root.crt
curl --cacert /tmp/ispeachy-caddy-root.crt https://localhost/api/health
```

Browsers need this local CA trusted through the browser/OS certificate settings, or will display a certificate warning. Do not disable certificate validation for public deployments. Default local HTTP redirects assume HTTPS port 443; when using custom port mappings, open the configured HTTPS port directly.

```sh
docker compose --env-file .env.docker.prod -f compose.prod.yaml logs -f
docker compose --env-file .env.docker.prod -f compose.prod.yaml down
```

`down` preserves data. **Do not add `--volumes` unless intentionally deleting the database and Caddy certificate state.** Keep ENCRYPTION_KEY stable across rebuilds and back it up separately.

## Production Node server

Use Node **26.12.1** and pnpm **12.15.0**. From the repository root, run `pnpm install --frozen-lockfile` and copy `.env.example` to `.env` for a new installation. Configure the administrator credentials, `DATABASE_PATH` and public HTTPS `BETTER_AUTH_URL`. Generate separate values for `BETTER_AUTH_SECRET` and `ENCRYPTION_KEY` with `openssl rand -base64 32`.

```sh
node --env-file=.env --import tsx scripts/migrate.ts
node --env-file=.env --import tsx scripts/admin.ts
ISPEACHY_TARGET=node pnpm --filter @ispeachy/web build
pnpm --filter @ispeachy/docs build
node scripts/copy-docs.mjs
node --env-file=.env apps/web/server.ts
```

Use a protected Node production environment file with the actual HTTPS BETTER_AUTH_URL and independent production keys (substitute its path for `.env` above). The migration/bootstrap steps must use the same DATABASE_PATH as the server; the Node server does not initialize a fresh database itself. This serves the compiled application and runs minute checks/notifications plus cleanup at startup and hourly.

## Cloudflare — exactly two Workers

Deployment uses the repository's pinned **Wrangler CLI** and official Cloudflare Vite build. The two source `wrangler.jsonc` files own Worker configuration; there is no separate infrastructure graph, state backend or passphrase.

### Fresh checkout

Use Node **26.12.1** and pnpm **12.15.0** and a Cloudflare account with its workers.dev subdomain enabled. The auth origin is discovered before publishing; no provisional deployment is needed.

```sh
pnpm install --frozen-lockfile
cp .env.cloudflare.example .env.cloudflare
chmod 600 .env.cloudflare
# Set ADMIN_EMAIL, ADMIN_PASSWORD (12–128 characters),
# BETTER_AUTH_SECRET and ENCRYPTION_KEY.
# Sign in once for local deployment (skip if already logged in):
pnpm --filter @ispeachy/web exec wrangler login
# For CI instead, set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.
# Generate independent keys, for example:
openssl rand -base64 32
pnpm deploy:cf --dry-run
pnpm deploy:cf
```

Local deployment uses your existing **Wrangler OAuth login**, including automatic token refresh. The deployer selects the sole accessible account; if there are multiple accounts, set CLOUDFLARE_ACCOUNT_ID explicitly. Read-only origin discovery captures Wrangler's supported `auth token --json` output in memory without logging or persisting it. Wrangler itself authenticates migrations and releases.

For CI, set CLOUDFLARE_ACCOUNT_ID and an account-scoped CLOUDFLARE_API_TOKEN with **Workers Scripts Edit** and **D1 Edit**, including the account workers.dev metadata read needed for origin discovery. Explicit API tokens take precedence over OAuth. Keep tokens out of chat and CLI arguments. See [Wrangler authentication](https://developers.cloudflare.com/workers/wrangler/commands/general/#auth).

The command:

1. Builds the app, probe and documentation.
2. Finds D1 by exact name in the selected account, creating it only if absent.
3. Overlays the actual account/database ID and production values on Vite's generated app configuration, preserving modules, assets, bindings, schedules and other Wrangler settings.
4. Applies remote Wrangler migrations and bootstraps the administrator using offline password hashing. Existing passwords and migration history are retained.
5. Deploys the probe with its own source configuration, then the app, uploading secrets through private temporary files. ADMIN_PASSWORD is never uploaded as a binding.

The Cloudflare deployer does not read credentials from `.env`. Shell values override `.env.cloudflare`; select another file with `--env-file path`. Source configs are not rewritten. Use the root deployer rather than publishing the source application's placeholder D1 ID directly.

`--dry-run` builds, reads cloud metadata and validates both Workers with `wrangler deploy --dry-run`; it never creates D1, runs SQL/bootstrap or publishes. When D1 is absent, packaging uses the build placeholder. This is not a remote infrastructure diff and does not prove runtime behavior. The deployer does not run tests, enable paid plans, or provision a gateway.

### Existing installations

Back up D1 and stable keys first. Keep the same account, physical names, auth origin, BETTER_AUTH_SECRET and ENCRYPTION_KEY:

```sh
pnpm deploy:cf --existing --dry-run
# Verify the printed account and D1 UUID against the existing installation.
pnpm deploy:cf --existing
```

`--existing` refuses to create a replacement if the named D1 database is missing. No import/adoption is needed for Wrangler installations. If another infrastructure tool manages these resources, stop its jobs and transfer ownership without deleting cloud resources before deploying.

### State and CI

There is no local infrastructure state to restore. Cloudflare retains resources and D1 retains migration history. Preserve D1 backups, credentials, stable encryption/auth keys and the configured account/physical names. Serialize CI deployments per installation; do not allow another deployer to manage the same Workers.

Failures can leave partial progress: successful migrations or probe releases are not undone if app publication fails. Fix the cause and rerun; Worker rollback does not roll back SQL migrations. Wrangler deployment is not a substitute for infrastructure deletion protection or data backups.

For a custom domain, BETTER_AUTH_URL must already route to the application; setting it does not provision DNS/routes. Native egress is the default. Gateway mode sets its URL/token on both Workers. On switching to native mode the URL is removed and the token is unused, but Wrangler preserves omitted remote secrets; explicitly delete the old token if credential removal is required.

See [Wrangler deploy](https://developers.cloudflare.com/workers/wrangler/commands/workers/#deploy) and [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/).

The application Worker contains dashboard, public status pages, API/auth, and three Cron handlers. The probe Worker exposes execution only through an internal service binding; its fetch handler returns 404 rather than providing a public execution API. Static assets and D1 are the only additional required products. No Pages, KV, R2, Queues, Durable Objects, email service, or hosted database is required by the topology. Hostname checks and provider delivery use native Workers fetch by default, with public-DNS screening but no connection-level DNS pinning. This profile is for the sole administrator's trusted public destinations. See [the accepted security tradeoff](operations.md#cloudflare-native-egress-accepted-security-tradeoff). No external Node host is required unless strict gateway mode is selected.

**Plan limits:** Do not assume Workers Free can handle your installation. Measure CPU usage during sign-in and checks, and monitor request and D1 usage under your expected load. Include public page traffic and agent polling. See [agent request volume](agents.md#request-volume).

## Egress profiles and optional strict gateway

Native mode also supports [DNS over HTTPS](dns.md), [TCP](tcp.md) and [WebSocket handshakes](websocket.md) without extra bindings. Before enabling strict mode, pause these monitors or edit them to use compatible agents. For DNS, set a resolver IP in the same edit. The gateway is HTTP-only.

Default `.env.cloudflare` configuration (no gateway needed):

```sh
EGRESS_MODE=native
```

Do not set gateway URL/token values in this profile. A normal `pnpm deploy:cf` updates both Workers. Existing installations with neither mode nor gateway settings now use native egress. The sole administrator is trusted to configure public destinations; DNS screening does not provide DNS-rebinding-safe connection pinning.

For strict pinned-DNS execution:

```sh
EGRESS_MODE=gateway
EGRESS_GATEWAY_URL=https://egress.example.com/fetch
EGRESS_GATEWAY_TOKEN=<shared-random-secret-at-least-32-characters>
```

Generate the token with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` and configure the same token on the gateway server. It is not a Cloudflare API token. Existing gateway configurations without EGRESS_MODE continue to select gateway mode. Gateway failures never silently switch to native mode.

Docker/Node checks already use a pinned-DNS transport and need no gateway. For the optional strict Cloudflare profile, run node --env-file=.env --import tsx apps/web/egress.ts on a user-managed Node host. Set a 32+ character EGRESS_GATEWAY_TOKEN, expose its loopback-only port 3001 through an HTTPS reverse proxy, and configure both Workers with its HTTPS /fetch URL and the same token. This is an external service, not a third Cloudflare Worker; its hosting/cost/availability are independent of Cloudflare Free. There is no automatic paid fallback.

The gateway checks every resolved address, pins the selected connection while preserving TLS SNI, does not follow redirects, bounds responses/concurrency/timeouts, and exposes only an authenticated forwarding endpoint. Workers validate redirect destinations in both profiles; strict mode refuses execution if the gateway is missing or unavailable. Service availability is reflected as stale monitoring coverage, not assumed target downtime.

Both Workers share the same account-level quotas. Public traffic, login rate limiting, alerts, and cleanup consume headroom in addition to scheduled checks.
