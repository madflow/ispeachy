# HTTP JSON assertions

Choose **HTTP JSON** to monitor a JSON response using bounded parsing and literal JSON Pointer paths. This is a dedicated HTTP monitor variant (`type: "http-json"`), not JavaScript, JSONPath, a query language or a template/expression evaluator.

## Execution and compatibility

JSON monitors reuse the existing native Cloudflare HTTP, explicit strict HTTP gateway, Node/Docker and outbound agent transports. The configured executor never falls back to another one. The same redirect, public-destination, credential-stripping, timeout, manual-test limiter, maintenance, history, incident and notification rules apply.

**Agents must advertise `http-json`.** An agent advertising only `http` cannot evaluate JSON assertions. Upgrade it and wait for a successful heartbeat before selection.

JSON assertions are rejected on ordinary HTTP/TCP/DNS/TLS/push monitors. Ordinary HTTP still accepts non-JSON bodies, keyword checks and inversion, without invoking the JSON parser.

## Configure a monitor

Select **HTTP JSON** in Add monitor. Enter the URL and one or more assertion rows; each row has a JSON Pointer, operator and, for comparisons, a typed JSON expected value. Use **Add JSON assertion** / **Remove JSON assertion** to manage up to ten rows. Status range, method, headers/body, keyword and timeout remain available through the HTTP controls.

Expected values in the form use JSON scalar syntax:

- `"ok"` is a string, including the quotes.
- `true` / `false` are booleans.
- `42` / `3.5` are numbers.
- `null` is null, not a missing field.

Arrays/objects are not supported as expected values. Invalid scalar input produces a safe form error without echoing the submitted text. [Field-specific validation](validation.md) associates the safe error with its assertion row, preserves drafts and focuses the invalid control.

Administrator API example (`POST /api/v1/monitors`):

```json
{
  "name": "Application readiness JSON",
  "type": "http-json",
  "url": "https://service.example.com/health",
  "jsonAssertions": [
    { "pointer": "/status", "operator": "equals", "value": "ok" },
    { "pointer": "/ready", "operator": "equals", "value": true },
    { "pointer": "/error", "operator": "notExists" }
  ],
  "timeout": 5,
  "interval": 60,
  "agentId": null
}
```

`agentId: null` selects the application executor. To use an agent, provide an explicitly enrolled JSON-capable agent UUID. Omitted `agentId` on an update preserves assignment. **Test check** uses the configured executor, including an [assigned agent](agents.md), without fallback or changes to scheduled history.

## Pointer and comparison semantics

Pointers follow the **plain string form of RFC 6901**:

- `/status` selects an object member; `/items/0/healthy` traverses a zero-based array index.
- An empty pointer `""` selects the entire document, even a scalar or null. It is not the same as `/`, which selects an empty object-member name.
- Escape `/` inside a key as `~1`, and `~` as `~0`. `/a~1b/~0key` selects `{"a/b":{"~key":...}}`.
- Keys, strings and pointer tokens are case-sensitive; dots, wildcards and expression-like text are literal key characters.
- Array indexes must use canonical nonnegative decimal notation (`0`, `1`, …), without leading zeros. `-`, `length` and out-of-range indexes do not resolve.
- JSONPath (`$.status`), URI fragments (`#/status`), invalid `~` escapes and paths exceeding 32 tokens / 512 characters are rejected.
- Traversal uses own properties only, never inherited prototypes or getters. Own JSON keys such as `__proto__` and `constructor` remain literal data and cannot mutate application prototypes.

All assertions, the configured HTTP status range and any keyword must pass (**AND**, not OR):

| Operator    | Meaning                                                                      |
| ----------- | ---------------------------------------------------------------------------- |
| `exists`    | Path resolves, including null, false, zero and empty string                  |
| `notExists` | Path does not resolve, including a missing parent                            |
| `equals`    | Path resolves and its value strictly equals the expected JSON scalar         |
| `notEquals` | Path resolves and its value does not strictly equal the expected JSON scalar |

A missing path does **not** satisfy `notEquals`; use `notExists` for absence. No type coercion occurs: `42`, `"42"` and `true` differ. Objects/arrays cannot equal a scalar, but can differ from one; use `exists` for general container presence. The parser uses normal JavaScript JSON semantics (IEEE-754 numbers, last duplicate object key wins); arbitrary-precision numbers, deep object/array equality, numeric ranges, regex and wildcard/filter expressions are not implemented.

JSON monitors do not support HTTP inversion. Use the explicit negative operators instead; an invalid document must never become UP by inversion. A root `exists` assertion is sufficient when the requirement is simply valid JSON plus the configured HTTP status/keyword checks.

Responses are checked regardless of Content-Type (including custom `+json` media types). Empty bodies, malformed JSON and nonfinite parsed numbers such as `1e400` fail; HEAD/204/no-body responses therefore cannot satisfy JSON assertions. Error messages never include response text, expected values or pointer contents.

## Bounds and failure handling

- 1–10 assertions; each pointer is at most 512 characters / 32 tokens; expected strings are at most 1,024 characters. Presence operators must omit `value`.
- Response consumption and decoded JSON text are bounded to **64 KiB**. The Node/gateway transports retain their existing overall buffering limits in addition to this smaller assertion limit.
- Document nesting is checked **before** parsing and capped at **32 containers**. Iterative post-parse traversal caps the complete document at **4,096 values**, including containers and the root. Fields outside the selected paths count too.
- Transport/caller cancellation, response size/depth/value-budget violations, DNS/policy/gateway failures and known local resource errors are **execution failures/stale coverage**, not evidence of a failed JSON target. They do not create a DOWN observation or alert.
- Within those limits, malformed JSON, missing required paths and comparison/status/keyword mismatches are failed target observations. By default, two failures trigger DOWN; one success recovers, using the shared maintenance/notification pipeline.

Node HTTP/JSON execution treats OS resolver failures and known local socket resource errors as infrastructure failures. Actual refused/timed-out target requests remain failed observations. Native Cloudflare retains its documented administrator-trusted/public-DNS-screened egress tradeoff, not connection-level DNS pinning; Node/strict gateway transports retain address pinning.

JSON parsing/evaluation is bounded synchronous work and is included in observed elapsed time, alongside response-body consumption. Separate security-preflight time remains excluded from latency.

Configurations, including expected values, remain encrypted at rest and are disclosed only to the selected trusted executor. Agents return the bounded observation, not response documents; server persistence still replaces arbitrary agent text with generic safe messages. An enrolled agent is trusted execution, not remote attestation of its response/assertions.
