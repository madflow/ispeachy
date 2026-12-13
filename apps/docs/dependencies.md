# Alert dependencies

Open a monitor's detail page and use **Alert dependencies** to select up to ten parent monitors. Choose **Save dependencies**; **Clear parents** followed by Save removes them. Refresh reloads current settings. Any monitor type, including push or agent-executed checks, can be a parent or dependent.

Dependencies control **notification delivery**, not check execution or status. Checks continue; actual status, history, uptime and incidents remain accurate. Public pages can still show a dependent as DOWN. Parent IDs/names and graph settings are available only through authenticated administrator APIs, never public responses or probe jobs.

## Blocking policy

A queued DOWN or recovery notification waits if **any directly selected parent**:

- has confirmed DOWN status (the normal two-failure debounce);
- is not paused;
- has a last check no older than the dashboard freshness threshold: maximum of 180 seconds or twice its interval;
- is not currently in one-off or recurring maintenance.

Pending, UP, stale, paused and maintenance parents do not suppress alerts. Only direct parents are evaluated; selecting A as B's parent does not implicitly select A for C. Select the desired parents explicitly. Cycles and self-dependencies are rejected even though blocking uses direct parents.

Waiting alerts stay pending with **Waiting for parent monitor recovery**, without consuming delivery attempts. They become eligible at the next dispatcher run after a 60-second deferral. Due-time ordering prevents waiting jobs from monopolizing the bounded five-job dispatcher. Once parents recover (or no longer satisfy the blocking policy), still-relevant alerts resume normal delivery/retry handling. There is no guaranteed immediate delivery.

Dependent recovery cancels obsolete pending DOWN alerts. A deferred recovery is cancelled if the dependent is now DOWN again. Recovery may arrive without a previously delivered DOWN notification, including when that DOWN was suppressed; delivery is still at-least-once, not exactly-once. Dependency state is checked immediately before delivery; changing a parent cannot recall a network request already in flight. Channel-test notifications are not dependency-gated.

## API

- `GET /api/v1/monitors/:id/dependencies` → `{ parentIds, blockingIds }`.
- `PUT /api/v1/monitors/:id/dependencies` with `{ "parentIds": ["monitor-uuid"] }` atomically replaces the selection; `[]` clears it.
- Administrator session and mutation Origin checks apply. Invalid shape/duplicate IDs return 400; missing monitor returns 404; missing parents, self-dependencies or cycles return 409. A failed replacement preserves the old graph.
- Updates invalidate the dependent's current check lease/version; checks resume on the next schedule. Ordinary monitor edits preserve dependencies. Removing either monitor cascades its graph edges.
