# SDK & Collector Reference — v2.1

Complete API contracts, option bounds, wire formats, and operational guarantees for `@garvj65/tinytrace`.

---

## Entry Points

| Entry / Binary | Runtime / Bundler | Notes |
| --- | --- | --- |
| `@garvj65/tinytrace` | Node 22+ (ESM & CJS) · Browser bundlers auto-select `browser` condition | Canonical singleton client shared between ESM and CJS in Node. Zero `@types/node` requirement in declarations. |
| `@garvj65/tinytrace/browser` | Browser ESM / CJS (Vite, Webpack, Next.js) | Pure browser dependency graph (`fetch`, Web Crypto, IndexedDB, Web Locks); zero `node:*` imports. |
| `@garvj65/tinytrace/server` | Node 22+ (ESM & CJS) | Self-hosted HTTP collector (`createIngest`, `parseApiKeys`, `IngestOptions`, `ApiKeyConfig`, `IngestSpan`). |
| `@garvj65/tinytrace/integrations` | Node 22+ (ESM & CJS) | Express 5 middleware (`requestHandler`, `errorHandler`, `asyncRoute`) and native Node `httpHandler`. |
| `npx tinytrace-ingest` | Node 22+ CLI (`bin`) | Starts the collector using `TINYTRACE_PORT`/`PORT`, `TINYTRACE_HOST`/`HOST`, and `TINYTRACE_API_KEYS`. |

The package ships with `"sideEffects": false` and **0 runtime dependencies**. TypeScript declarations are emitted for both ESM (`dist/*.d.ts`) and CommonJS (`dist-cjs/*.d.ts` with `{"type":"commonjs"}`) and verified under both `NodeNext` and `bundler` module resolution.

---

## Core SDK API

| Function | Signature / Contract |
| --- | --- |
| `init` | `init(options: Options): void` — Validates `endpoint` or public Sentry `dsn`, disposes any previous client, resets baseline context, and attaches global handlers if enabled. Invalid config fails quietly. |
| `captureException` | `captureException(value: unknown): string \| undefined` — Builds, sanitizes, and enqueues an exception. Returns the event ID on acceptance into the bounded queue. |
| `captureExceptionAsync` | `captureExceptionAsync(value: unknown): Promise<string \| undefined>` — Captures and awaits the persistence barrier (`persist()`). With durable storage enabled, a returned ID confirms local write completion. |
| `captureMessage` | `captureMessage(message: string): string \| undefined` — Captures an informational event with active scope context. |
| `setTag` | `setTag(key: string, value: string): void` — Attaches a bounded string tag (max 32 tags; keys ≤ 128 chars, values ≤ 256 chars) to the active scope or process baseline. |
| `addBreadcrumb` | `addBreadcrumb(value: string \| { message: string; category?: string }): void` — Appends a timestamped breadcrumb (FIFO ring of 20; message ≤ 512 chars, category ≤ 128 chars). |
| `withScope` | `withScope<T>(callback: (scope: ScopeClient) => T, initial?): T` — Clones parent context into an isolated scope. On Node, global SDK calls inside the async call graph automatically bind to the scope via `AsyncLocalStorage`; in browsers, use the supplied `scope` argument. |
| `startSpan` | `startSpan<T>({ name, op? }, callback: (scope: ScopeClient) => T \| Promise<T>): Promise<T>` — Measures async work in a child trace scope. Nested spans share `trace_id`; root spans emit a bounded transaction (max 100 spans). Thrown errors are captured once per trace and rethrown unchanged. |
| `traceSpan` | `traceSpan<T>({ name, op?, tags? }: TraceSpanOptions, callback: (scope: ScopeClient) => T \| Promise<T>): Promise<T>` — Agentic/voice AI convenience wrapper over `startSpan` (defaults `op` to `'ai.span'`) that applies typed `AgentSpanTags` (`tenantId`, `turnId`, `provider`, `model`, plus arbitrary string tags) onto the span's isolated scope. Available both top-level and on `ScopeClient`. |
| `recordLatencyBreakdown` | `recordLatencyBreakdown(breakdown: LatencyBreakdown, tags?: AgentSpanTags): Record<string, string>` — Records finite non-negative stage durations (`sttMs`, `llmTtftMs`, `llmTotalMs`, `ttsMs`, `e2eMs`, or custom stages) as `latency.<stage>` tags plus a compact `latency` breadcrumb. Returns the recorded tag map. Available both top-level and on `ScopeClient`. |
| `scope.setSpanStatus` | `scope.setSpanStatus('ok' \| 'error'): void` — Marks semantic failures on the active span (HTTP integrations automatically mark `5xx` and aborted responses). |
| `persist` | `persist(): Promise<boolean>` — Awaits startup replay and queued durable writes. Returns `false` on storage errors; no-op `true` when durable mode is off. |
| `flush` | `flush(timeout = 2000): Promise<boolean>` — Triggers immediate delivery of eligible queued events up to `timeout` ms. Returns `false` on timeout or any recorded drop/storage failure since init. |
| `close` | `close(timeout = 2000): Promise<boolean>` — Detaches handlers, flushes up to `timeout`, cancels active sockets, completes pending durable writes, and releases outbox ownership. |
| `getStats` | `getStats(): DeliveryStats` — Returns `{ queued, sent, dropped, persisted, replayed, storageErrors, deferred }` counters for the current client. |
| `redactEvent` | `redactEvent(value: unknown, rules?: RedactionOptions): TraceEvent \| null` — Validates, snapshots, redacts, strips unknown fields, and recomputes the fingerprint. |
| `redactText` | `redactText(value: string, redact?: boolean, rules?: RedactionOptions): string` — Runs built-in PII/secret scrubbers, literal replacements, and custom `RegExp[]` patterns on a string. |
| `redactData` | `redactData<T>(value: T, redact?: boolean, rules?: RedactionOptions): T` — Recursively redacts strings, arrays, and objects using built-in scrubbers and `RedactionOptions`. |
| `registerSourceMap` | `registerSourceMap(generatedFilename: string, map: RawSourceMap): boolean` — Registers a bounded flat Source Map v3 for exact stack filename mapping. |
| `clearSourceMaps` | `clearSourceMaps(): void` — Clears the registered source map cache. |
| `toSentryEvent` / `encodeEnvelope` | Converts a sanitized `TraceEvent` into a Sentry JSON payload or UTF-8 length-prefixed Sentry envelope. |

Before `init()`, capture/context calls are safe no-ops while `withScope`, `startSpan`, and `traceSpan` still execute callbacks normally.

---

## Client Options

| Option | Default / Behavior |
| --- | --- |
| `endpoint` | HTTP(S) URL receiving `{ events: [...] }`. Embedded URL credentials are rejected. Mutually exclusive with `dsn`. |
| `dsn` | Public Sentry DSN (`https://<public_key>@<host>/<numeric_project_id>`). Routes to `/api/<project_id>/envelope/` with one event per envelope. |
| `apiKey` | Optional Bearer token sent as `Authorization: Bearer <apiKey>` on non-DSN HTTP requests (both Node and Browser transports). |
| `environment`, `release` | Environment defaults to `process.env.NODE_ENV ?? 'development'` (Node) or `'development'` (Browser). `release` is optional (≤ 128 chars). |
| `sampleRate` | `1`, clamped `[0, 1]`, applied to errors and messages before event construction and hooks. |
| `tracesSampleRate` | `1`, clamped `[0, 1]`, applied once per root span independently of `sampleRate`. |
| `beforeSend`, `beforeSendTransaction` | Synchronous hooks returning `TraceEvent \| null`. Throwing, async, recursive, invalid, or oversized outputs are safely dropped. |
| `globalHandlers` | `true`. Attaches Node fatal handlers (`uncaughtException`/`unhandledRejection`) or Browser `error`/`unhandledrejection` listeners. |
| `redact` | `true`. Enables built-in secret & PII scrubbers. Setting `false` disables built-in patterns while still honoring explicit `redaction` rules. |
| `redaction` | `{ keys?, values?, paths?, patterns?, allowTags? }` — Custom field/literal/path/RegExp redaction and tag allowlist. |
| `durable` | Opt-in persistent outbox (`{ directory, ... }` on Node; `{ database, ... }` in Browser). |
| `shutdownTimeout` | `2000` ms (bounded `1–60000`) for Node fatal exit flush. |
| `batchSize` | `20` (bounded `1–50`; forced to `1` for Sentry DSN). Local JSON batches stay below 1 MiB. |
| `maxQueue` | `100` (bounded `1–1000`) in-memory capacity, including the active batch. Durable mode uses `durable.maxEvents`. |
| `flushInterval` | `1000` ms (bounded `1–60000`) background flush timer for partial memory batches. |
| `requestTimeout` | `2000` ms (bounded `1–60000`) per HTTP request deadline. |
| `maxRetries` | `3` retries per cycle (bounded `0–10`). |
| `baseDelay`, `maxDelay` | `200` / `5000` ms (bounded `1–60000`) exponential backoff with jitter. |

---

## Collector Server API (`@garvj65/tinytrace/server`)

### Programmatic Usage

```ts
import { createIngest, parseApiKeys } from '@garvj65/tinytrace/server';

const { server, groups, traces } = createIngest({
  apiKeys: { 'tt_live_123': { tenantId: 'ark-voice', rpmLimit: 120 } },
  defaultRpmLimit: 600,
  windowMs: 60_000,
  redact: true,
  redaction: { patterns: [/\bMRN-\d{6}\b/g] },
  log: line => console.log(line)
});
```

`createIngest` also retains full backward compatibility with the v1/v2 signature `createIngest(logFn, options?)`.

### `IngestOptions`

| Option | Default / Behavior |
| --- | --- |
| `log` | `console.log` — Structured line logger called for accepted events and spans. |
| `apiKeys` | Optional `Record<string, ApiKeyConfig> \| Map<string, ApiKeyConfig>`. When omitted, checks `process.env.TINYTRACE_API_KEYS`. If neither is set, authentication is off. |
| `defaultRpmLimit` | `600` (bounded `1–1000000`) requests per `windowMs` when an API key omits `rpmLimit`. |
| `windowMs` | `60000` ms (bounded `100–3600000`) sliding rate-limit window duration. |
| `redact` | `true` — Enables built-in server-side PII & secret redaction on `/v1/traces` and `/events`. |
| `redaction` | Optional `RedactionOptions` (`keys`, `values`, `paths`, `patterns`, `allowTags`) applied server-side. |
| `now` | `Date.now` — Optional clock provider for deterministic rate-limit testing. |

### `TINYTRACE_API_KEYS` Environment Formats

- **JSON object:** `'{"tt_key_a":{"tenantId":"ark","rpmLimit":120},"tt_key_b":"demo"}'`
- **Comma-separated shorthand:** `'tt_key_a:ark:120,tt_key_b:demo'`
- Malformed JSON or empty keys throw immediately at startup (fail-closed).

### HTTP Endpoints & Status Codes

| Endpoint | Request | Success | Error Codes |
| --- | --- | --- | --- |
| `GET /health` | Unauthenticated liveness probe | `200 {"status":"ok"}` | — |
| `POST /events` | `application/json`, `{ events: TraceEvent[] }` (1–50 events, ≤ 1 MiB) | `202 {"accepted":true}` | `400`, `401`, `413`, `415`, `429` |
| `POST /v1/traces` | `application/json`, single `IngestSpan`, `IngestSpan[]`, or `{ spans \| traces }` (1–100 spans, ≤ 1 MiB) | `202 {"accepted":true,"count":N,"deduplicated":bool,"span_ids":[...]}` | `400`, `401`, `413`, `415`, `429` |

### `POST /v1/traces` Span Schema

| Field | Required | Constraints / Default |
| --- | --- | --- |
| `name` | **Yes** | Non-empty string (≤ 256 chars), PII-redacted. |
| `op` | No | String (≤ 64 chars), defaults to `'span'`. |
| `status` | No | `'ok' \| 'error'`, defaults to `'ok'`. |
| `trace_id`, `span_id`, `parent_span_id` | No | Strings (≤ 64 chars); `trace_id` (32-hex) and `span_id` (16-hex) auto-generated when omitted. |
| `start_timestamp`, `timestamp` | No | Non-negative finite numbers (`timestamp >= start_timestamp`); default to `now / 1000`. |
| `duration_ms` | No | Non-negative finite number; computes `timestamp = start_timestamp + duration_ms / 1000` when `timestamp` is omitted. |
| `tags` | No | Flat record (≤ 32 keys, keys ≤ 128 chars, values coerced ≤ 256 chars); auto-populated with authenticated `tenantId`. |
| `attributes` | No | Flat `Record<string, string \| number \| boolean>` (≤ 64 keys), PII-redacted. |
| `breakdown` | No | Flat `Record<string, number>` (≤ 32 non-negative finite stage latencies). |
| `message`, `error`, `service`, `environment` | No | Bounded strings, PII-redacted. |

### Headers & Deduplication

- **Auth headers accepted:** `Authorization: Bearer <key>`, `X-API-Key: <key>`, `X-TinyTrace-Key: <key>`.
- **Rate-limit headers returned (when auth enabled):** `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, plus `Retry-After` (seconds) on `429`.
- **Idempotency (`POST /v1/traces`):** Send `Idempotency-Key: <key>` (≤ 256 chars). Cached per authenticated tenant (bounded to 10,000 keys). Replays return `202`, `X-Idempotency-Replayed: true`, and `deduplicated: true` without re-storing or re-logging.
- **In-memory bounds:** 1,000 grouped fingerprints (`/events`), 1,000 retained traces (`/v1/traces`), 10,000 deduplicated event IDs, 10,000 deduplicated span IDs, and 10,000 idempotency keys.

---

## Persistent Outboxes

| Option | Default / Range |
| --- | --- |
| `directory` / `database` | Required local directory (Node) or IndexedDB database name (Browser). |
| `maxEvents` | `1000` (bounded `1–10000`). |
| `maxBytes` | `16 MiB` (bounded `1 KiB–64 MiB`). |
| `maxAge` | `7 days` (bounded `1 s–30 days`). |
| `retryInterval` | `30 s` (bounded `10 ms–1 h`). |

Sanitization runs before storage. Node uses private temporary files (`0600`), atomic rename, `fsync`, `0700` directories, destination binding, and PID ownership markers. Browsers use strict IndexedDB read/write transactions and an exclusive Web Lock per tab. Storage failures fail closed and increment `getStats().storageErrors`.

---

## Privacy & PII Redaction

Built-in rules scrub:
- US & international E.164 phone numbers (`+1 (415) 555-0199`, `+44 20 7946 0958`, `+14155550199`, `(415) 555-0199`, `415-555-0199`)
- Email addresses
- `Bearer` / `Basic` authorization headers & JWTs
- PEM private key blocks & provider tokens (`sk-`, `ghp_`, `github_pat_`, `npm_`, `AIza`, `xox*`, `AKIA`/`ASIA`)
- URL basic-auth passwords, cookies, key-value credential assignments, and home-directory usernames

Custom `RedactionOptions`:
- `keys` (up to 100, case-insensitive)
- `values` (up to 100 literal substrings ≤ 2048 chars)
- `paths` (up to 100 dot-separated paths with single-segment `*` wildcard)
- `patterns` (up to 50 `RegExp` instances, cloned with `g` flag so all occurrences are scrubbed without mutating caller `lastIndex`)
- `allowTags` (strict tag key allowlist)

Structural fields (`event_id`, `timestamp`, `trace_id`, `span_id`, `parent_span_id`, numeric frame positions) are preserved intact.

---

## Source Maps & Protocol References

- Flat Source Map v3 registry bounded to 100 maps (≤ 1 MiB each, ≤ 8 MiB total raw JSON, ≤ 200,000 decoded segments). No remote fetching or filesystem reads.
- Sentry adapter conforms to:
  - [Sentry Envelopes](https://develop.sentry.dev/sdk/foundations/envelopes/)
  - [Sentry Event Payloads](https://develop.sentry.dev/sdk/data-model/event-payloads/)
  - [Sentry Tracing](https://develop.sentry.dev/sdk/telemetry/traces/)
  - [Node Async Context](https://nodejs.org/api/async_context.html)
  - [Express 5 Error Handling](https://expressjs.com/en/5x/guide/error-handling/)
  - [ECMA-426 Source Map Spec](https://tc39.es/ecma426/)
