.DEFAULT_GOAL := help

# Disable usage reporting in tools run by Make, including direct Wrangler calls.
export DO_NOT_TRACK := 1
export WRANGLER_SEND_ERROR_REPORTS := false

NODE_ENV_FILE ?= .env
node_with_env = node --env-file="$(NODE_ENV_FILE)"
backup_dir = $(if $(strip $(BACKUP_DIR)),$(BACKUP_DIR),$(error Set BACKUP_DIR to a backup directory))

compose_dev = docker compose --env-file .env.docker.dev -f compose.dev.yaml
compose_prod = docker compose --env-file .env.docker.prod -f compose.prod.yaml
compose_agent = docker compose -f compose.agent.yaml

.PHONY: help install dev build node-build node-start \
        check format format-check lint knip typecheck benchmark-auth \
        security-scan security-secrets security-dependencies security-image \
        test test-watch test-unit test-integration test-runtime playwright-install test-e2e \
        test-docker test-agent-docker test-tcp-docker test-icmp-docker test-dns-docker \
        test-tls-docker test-websocket-docker test-http-json-docker \
        docker-dev docker-dev-down docker-prod docker-prod-logs docker-prod-down \
        cf-setup cf-login cf-dry-run cf-deploy \
        agent-enroll agent-run agent-health docker-agent docker-agent-icmp docker-agent-down \
        db-migrate bootstrap admin-reset backup-export backup-restore egress

##@ Development

help: ## List available commands.
	@awk '/^##@ / { printf "\n%s\n", substr($$0, 5); next } \
	      /^[a-z][a-z0-9-]*:.*## / { name = $$1; sub(/:.*/, "", name); desc = $$0; sub(/^.*## /, "", desc); printf "  %-22s %s\n", name, desc }' $(MAKEFILE_LIST)

install: ## Install workspace dependencies from the frozen lockfile.
	pnpm install --frozen-lockfile

dev: ## Start the local dashboard, live docs, and background jobs.
	pnpm dev

build: ## Build the workspace and copy documentation assets.
	pnpm build

node-build: ## Build the web app and docs for a production Node server.
	ISPEACHY_TARGET=node pnpm --filter @ispeachy/web build
	pnpm --filter @ispeachy/docs build

node-start: ## Start the built Node server after SQLite migration and bootstrap.
	$(node_with_env) apps/web/server.ts

##@ Code quality and tests

check: ## Run formatting, lint, unused-code checks, typechecking, and Vitest.
	pnpm check

security-scan: security-secrets security-dependencies ## Scan the committed tree and the workspace lockfile with Trivy.

security-secrets: ## Scan HEAD for secrets without printing matched values.
	@set -eu; \
	  dir=$$(mktemp -d); \
	  trap 'rm -rf "$$dir"' EXIT; \
	  git archive --output="$$dir/tree.tar" HEAD; \
	  mkdir "$$dir/tree"; \
	  tar -xf "$$dir/tree.tar" -C "$$dir/tree"; \
	  cd "$$dir/tree"; \
	  trivy fs --scanners secret --exit-code 1 --format template \
	    --template '{{range .}}{{$$file := .Target}}{{range .Secrets}}{{printf "%s:%d: %s (%s)\n" $$file .StartLine .RuleID .Severity}}{{end}}{{end}}' .

security-dependencies: ## Block high and critical vulnerabilities in the pnpm lockfile.
	trivy fs --scanners vuln --include-dev-deps --severity HIGH,CRITICAL --exit-code 1 pnpm-lock.yaml

TRIVY_IMAGE ?= ispeachy:security-scan
security-image: ## Scan a local Docker image for high and critical vulnerabilities.
	trivy image --image-src docker --scanners vuln --severity HIGH,CRITICAL --exit-code 1 "$(TRIVY_IMAGE)"

format: ## Format files in place.
	pnpm format

format-check: ## Check formatting without modifying files.
	pnpm format:check

lint: ## Run the linter.
	pnpm lint

knip: ## Check for unused code and dependencies.
	pnpm knip

typecheck: ## Run TypeScript checks.
	pnpm typecheck

benchmark-auth: ## Measure password verification CPU and wall time in Node.
	pnpm benchmark:auth

test: ## Run all non-browser Vitest projects.
	pnpm test

test-watch: ## Run Vitest in watch mode.
	pnpm test:watch

test-unit: ## Run unit tests.
	pnpm test:unit

test-integration: ## Run integration tests.
	pnpm test:integration

test-runtime: ## Run Miniflare runtime tests.
	pnpm test:runtime

playwright-install: ## Install Chromium for Playwright.
	pnpm exec playwright install chromium

test-e2e: ## Run Playwright browser tests.
	pnpm test:e2e

test-docker: ## Run isolated Docker dev and production smoke tests.
	pnpm test:docker

test-agent-docker: ## Run Docker agent acceptance tests.
	pnpm test:agent:docker

test-tcp-docker: ## Run TCP acceptance tests in Docker.
	pnpm test:tcp:docker

test-icmp-docker: ## Run ICMP acceptance tests in Docker.
	pnpm test:icmp:docker

test-dns-docker: ## Run DNS acceptance tests in Docker.
	pnpm test:dns:docker

test-tls-docker: ## Run TLS acceptance tests in Docker.
	pnpm test:tls:docker

test-websocket-docker: ## Run WebSocket acceptance tests in Docker.
	pnpm test:websocket:docker

test-http-json-docker: ## Run HTTP JSON acceptance tests in Docker.
	pnpm test:http-json:docker

##@ Docker Compose

docker-dev: ## Start the development stack with Compose Watch.
	$(compose_dev) up --build --watch

docker-dev-down: ## Stop the development stack without deleting volumes.
	$(compose_dev) down

docker-prod: ## Build and start the production stack in the background.
	$(compose_prod) up --build -d --wait

docker-prod-logs: ## Follow production stack logs.
	$(compose_prod) logs -f

docker-prod-down: ## Stop the production stack without deleting volumes.
	$(compose_prod) down

##@ Cloudflare

cf-setup: ## Create a private .env.cloudflare for a new installation.
	pnpm setup:cf

cf-login: ## Sign in once for Cloudflare deployment.
	pnpm --filter @ispeachy/web exec wrangler login

# Never authorize provisioning through an inherited shell variable.
ifeq ($(origin CREATE_D1):$(CREATE_D1),command line:1)
cf-dry-run cf-deploy: override cf_create := --create
else
cf-dry-run cf-deploy: override cf_create :=
endif

cf-dry-run: ## Check deployment without writes (CREATE_D1=1 for a new database).
	pnpm deploy:cf --dry-run $(cf_create)

cf-deploy: ## Deploy both Workers. Use CREATE_D1=1 to allow a missing database.
	pnpm deploy:cf $(cf_create)

##@ Outbound agents

agent-enroll: ## Enroll a Node agent using its configured token source.
	pnpm agent enroll

agent-run: ## Run an outbound Node agent.
	pnpm agent run

agent-health: ## Check whether the Node agent contacted the server recently.
	pnpm agent health

docker-agent: ## Build and start the outbound Docker agent.
	$(compose_agent) up --build -d --wait

docker-agent-icmp: ## Start the Docker agent with the explicit Linux ICMP opt-in.
	$(compose_agent) -f compose.agent.icmp.yaml up --build -d --wait

docker-agent-down: ## Stop the Docker agent without deleting its credential volume.
	$(compose_agent) down

##@ Node operations (NODE_ENV_FILE defaults to .env)

db-migrate: ## Apply pending SQLite migrations.
	$(node_with_env) --import tsx scripts/migrate.ts

bootstrap: ## Create the SQLite administrator if missing.
	$(node_with_env) --import tsx scripts/admin.ts

admin-reset: ## Reset the SQLite administrator password and revoke sessions.
	$(node_with_env) --import tsx scripts/admin.ts --reset

backup-export: ## Export SQLite to a new directory (set BACKUP_DIR).
	$(node_with_env) --import tsx scripts/backup.ts export "$(backup_dir)"

backup-restore: ## Restore from BACKUP_DIR into a nonexistent SQLite path with the server stopped.
	$(node_with_env) --import tsx scripts/backup.ts restore "$(backup_dir)"

egress: ## Start the optional Node HTTP egress gateway for Cloudflare.
	$(node_with_env) --import tsx apps/web/egress.ts
