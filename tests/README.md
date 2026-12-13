# Tests

Tests are organized by code ownership and execution layer. Runner configuration stays in the root `vitest.config.ts`; packages do not need their own test configs or dependencies.

```text
apps/*/src/**/*.test.{ts,tsx} Colocated unit/SSR component tests
packages/*/src/**/*.test.ts   Colocated unit tests
scripts/**/*.test.ts         Colocated unit tests
 tests/
   integration/
     agent/                  Credential files, real HTTP protocol flow, actual CLI processes
     domain/                 Database-backed domain workflows
     web/                    API/auth, notification dispatch, coordinated egress
     scripts/                Filesystem-backed environment/deployment/bootstrap checks
   runtime/                  Miniflare D1 and bundled probe Worker RPC
   support/                  Shared integration/runtime helpers
   e2e/                      Playwright browser tests and browser-only fixtures
```

## Placement rules

- **Unit:** place `*.test.ts` (or `*.test.tsx` for SSR components) beside the owning source. Use injected or stubbed dependencies; do not initialize SQLite, authentication fixtures, Miniflare, or subprocesses, use real external services, or exercise the real filesystem. Cross-package imports alone do not make a test an integration test.
- **Integration:** place coordinated cross-package workflows, database-backed scenarios, and real temporary-filesystem scenarios under `tests/integration/<owner>/`. Remote deployment operations remain mocked.
- **Runtime:** use `tests/runtime/` for actual Miniflare execution. D1 tests run real queries and migrations; probe tests bundle the actual Worker entrypoint and exercise RPC with outbound networking intercepted. Do not replace these boundaries with mocks.
- **Browser:** keep `*.spec.ts` in `tests/e2e/`. Playwright retains its own setup, fixtures, and single-worker execution.

Split suites that mix these layers instead of classifying a whole file by its most expensive test. Keep assertions and parameterized cases intact during moves.

## Commands

| Command                      | Scope                                                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `pnpm test`                  | All three non-browser Vitest projects                                                                            |
| `pnpm test:watch`            | All non-browser projects in watch mode                                                                           |
| `pnpm test:unit`             | Unit project only                                                                                                |
| `pnpm test:integration`      | Integration project only                                                                                         |
| `pnpm test:runtime`          | Miniflare runtime project only                                                                                   |
| `pnpm test:e2e`              | Browser tests against the local web server                                                                       |
| `pnpm test:docker`           | Separate dev/production container smoke checks                                                                   |
| `pnpm test:agent:docker`     | Isolated app/agent containers, verified TLS, real HTTP checks and notifications                                  |
| `pnpm test:tcp:docker`       | Actual Node/agent TCP success, refusal, timeout, policy and alert acceptance                                     |
| `pnpm test:icmp:docker`      | Opted-in Linux agent: actual unprivileged ping, permissions, cancellation/reaping and alert lifecycle            |
| `pnpm test:dns:docker`       | Actual Node/agent DNS records, assertions, resolver policy and alert acceptance                                  |
| `pnpm test:tls:docker`       | Actual certificates, TLS policy, expiry warnings/failures and alert acceptance (Docker + OpenSSL required)       |
| `pnpm test:http-json:docker` | Actual Node/agent JSON assertions, parsing budgets, policy and alert acceptance                                  |
| `pnpm test:websocket:docker` | Actual Node/agent WS/WSS, literal/empty/first-message assertions, certificate/policy/budget and alert acceptance |
| `pnpm check`                 | Formatting, lint, Knip, typechecking, and all non-browser tests                                                  |

Inspect discovery with `pnpm exec vitest list --project unit` (or `integration` / `runtime`) and `pnpm exec playwright test --list`. The Vitest project globs are explicit and disjoint; support and browser files are not Vitest suites.

CI builds first, runs `pnpm check`, then installs Chromium and runs browser tests. Runtime checks are local emulation, not live Cloudflare acceptance; Docker checks verify a separate container environment.

## Security scans

Install [Trivy](https://trivy.dev/latest/getting-started/installation/) to run `make -k security-scan`. The secret scan looks only at the committed `HEAD` snapshot, not Git history or uncommitted files. It reports file, line, and rule without printing matched values. The dependency scan reads the working copy of `pnpm-lock.yaml`, including development dependencies. Any detected secret or high/critical vulnerability fails its scan. Use a separate full-history secret scan before making a repository public.

To scan the production Docker image locally, build it from a clean checkout with `docker build --target runtime --tag ispeachy:security-scan .`, then run `make security-image`. Set `TRIVY_IMAGE` to scan another locally built image. The GitHub Security workflow runs only the secret and dependency scans on pushes, pull requests, and a weekly schedule. It does not build or scan the Docker image or upload raw scan reports.

## Form-validation regressions

`packages/contracts/src/validation.test.ts` checks safe diagnostic/path normalization, array indexes and bounds without raw values or arbitrary header/record keys. `apps/web/src/lib/api.test.ts` checks typed client errors, safe header drafts and unreadable responses. `tests/integration/web/api.test.ts` exercises authenticated validation envelopes and rejects invalid monitor writes. `tests/e2e/validation.spec.ts` covers native and API errors, the TLS URL-in-Host mistake, threshold order, nested JSON assertions, non-finite number drafts, automatic advanced-panel expansion, private draft/selection retention, form-level conflicts, keyboard correction/focus and ARIA descriptions across monitor/provider/page/maintenance forms. DNS/TLS/JSON editor scenarios also assert focused field-specific errors. Browser ARIA checks are not a full physical screen-reader accessibility audit; live Cloudflare and Docker distribution acceptance remain separate.

## Agent dashboard regressions

`apps/web/src/lib/agent-enrollment.test.ts` covers bounded grants, origin validation, shell quoting and non-secret prompt-based setup instructions. Agent API tests cover renewal authorization/no-store responses, credential invalidation and retained assignments without native execution. `tests/e2e/agents.spec.ts` exercises actual local CLI enrollment from a UI-issued token, private credential persistence/cleanup, confirmation/cancellation, offline/expired/revoked status, one-time disclosure expiry/visibility/auth/BF-cache lifecycle, explicit clipboard actions/denial, lost-response recovery without automatic retries, capacity/loading/error/mobile states and retained assignments with rejected manual fallback. It disables trace/screenshot/video artifacts for secret-bearing scenarios, keeps state under ignored `data/` and removes disposable CLI credentials. Synthetic lifecycle events are not a full BF-cache audit; local CLI enrollment is not actual Docker or remote acceptance. Routing scenarios include `/agents` in the sidebar/deep-link/history flow.

## WebSocket regressions

`packages/contracts/src/websocket.test.ts` covers URL/mode/text/UTF-8 bounds and safe structured outcomes; `packages/probes/src/websocket.test.ts` uses real loopback WebSocket wire fixtures with stubbed DNS/connection mapping and TLS-option construction, not an Internet endpoint or real certificate acceptance. Agent-runner tests verify capability/version, bounded outcome delivery and no repeated sends on replay. Database workflows cover encryption, explicit selection, lost capabilities, configuration/lease/revocation guards, recomputed messages, shared incidents/outbox and stale coverage. Miniflare tests execute the D1 guard and reject WS in actual native/strict Worker RPC without dispatch. Chromium covers configuration/editing, inline validation/focus, explicit selection/no fallback, empty sends and private save abort/timeout/late-result behavior; secret-bearing suites disable trace/screenshot/video artifacts. `pnpm test:websocket:docker` is the actual WSS certificate and container/notification acceptance boundary, separate from remote/amd64/quota/soak gates.

If the development server owns port 3000, use `PLAYWRIGHT_PORT=3107 pnpm test:e2e`; do not stop or reuse the operator's server.

## Fixture ownership

Import helpers directly from `tests/support/`, never through a shared barrel:

- `constants.ts`: test-only credentials, encryption key, and origin defaults.
- `database.ts`: fresh in-memory SQLite stores and ordered migration loading, resolved relative to the module rather than the working directory.
- `auth.ts`: administrator provisioning and authenticated sessions.
- `monitors.ts`: monitor creation.
- `http-server.ts`: ephemeral loopback HTTP bridge for agent/client integration tests.

Unit tests must not import integration support; crypto tests define their own deterministic keys. Keep provider/network fakes local unless genuinely shared. Browser fixtures stay separate in `tests/e2e/`.

Every test owns cleanup of its stores, temporary directories, globals/timers, and Miniflare instances. Do not introduce shared mutable databases or change browser parallelism as part of test organization.
