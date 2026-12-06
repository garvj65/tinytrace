# Validation & Verification Matrix

Authoritative CI and release runs live in [GitHub Actions CI](https://github.com/garvj65/tinytrace/actions/workflows/ci.yml) and [Publish npm](https://github.com/garvj65/tinytrace/actions/workflows/publish.yml). A release is considered verified only when exact-commit CI, `npm run verify:pack`, and registry SHA-512 integrity checks succeed.

---

## Automated Verification Coverage

| Verification Layer | Evidence Exercised |
| --- | --- |
| **Strict TypeScript Build** | Dual ESM (`dist/`) + CommonJS (`dist-cjs/`) compilation with `strict`, `noUncheckedIndexedAccess`, `noUnusedLocals`, `noUnusedParameters`, `.d.ts` declarations, and executable CLI (`dist/cli.js`). |
| **Core SDK Regressions** | Capture, grouping fingerprints, stack parsing (V8/Safari/Firefox/headerless truncation), sampling, hooks, retries, exponential backoff, `Retry-After` seconds & HTTP dates, batching, and fatal handler ownership. |
| **Crash-Durable Outboxes** | Hard-kill child process recovery with stable event IDs, transient-cycle retention, persisted `Retry-After` deadlines across restarts, capacity/byte/age limits, symlink rejection, destination binding, and live-owner fail-closed locking. |
| **Collector Auth & Rate Limiting** | Opt-in API-key auth via `TINYTRACE_API_KEYS` (JSON & shorthand, fail-closed on malformed JSON) and config map, constant-time `timingSafeEqual` verification, `401` JSON errors, per-key sliding-window `429` responses with accurate `Retry-After` and `X-RateLimit-Remaining`, and `GET /health`. |
| **Universal `/v1/traces` & Idempotency** | Cross-language single-span, batch array, and `{ spans }` ingestion; atomic batch validation (`400`/`413`/`415`); tenant-isolated `Idempotency-Key` replay deduplication (`X-Idempotency-Replayed`); and explicit `span_id` deduplication. |
| **Agentic & Voice AI Helpers** | `traceSpan` nested spans, error propagation & correlation, `tags: { tenantId, turnId, provider, model }`, `recordLatencyBreakdown` tag/breadcrumb output, SDK `apiKey` Bearer delivery, and Sentry envelope compatibility. |
| **Client + Server PII Redaction** | US & E.164 phone numbers, emails, `Bearer`/`Basic` tokens, JWTs, private keys, cloud credentials, paths, literal values, keys, field paths, tag allowlists, and custom `RegExp[]` patterns (global & non-global) on both SDK and collector without corrupting IDs, timestamps, or IPv4 addresses. |
| **Context & Frameworks** | Concurrent Node `AsyncLocalStorage` scopes, Express 5 concurrent request/error isolation without collecting request URLs/headers/cookies/bodies, and native Node HTTP wrapper. |
| **Source Maps & Sentry Envelopes** | Flat Source Map v3 VLQ resolution, malformed map rejection, public-DSN routing, UTF-8 byte-length envelope framing, oldest-first stack frames, and transactions. |
| **Real Browser (Playwright Chromium)** | Window errors/rejections, explicit async scopes, PII redaction, spans, credential-free `fetch`, IndexedDB persistence & reload replay, concurrent tab Web Lock ownership, destination mismatch, byte bounds, and Sentry envelopes. |
| **Packed Tarball (`npm run verify:pack`)** | Packs the `.tgz` tarball, installs into a clean temp dir (`--omit=dev`), verifies 0 runtime deps and zero `node:` imports in the browser module graph, runs live ESM + CJS + collector + redaction smoke tests, and type-checks under both `NodeNext` (ESM/CJS) and `bundler` (Vite/Webpack/Next.js) modes. |
| **Size & Supply-Chain Gates** | Code budget guard (`runtime < 1,800` lines, `total < 3,500` lines), full-history Gitleaks secret scan, CodeQL `security-extended` zero-findings gate, `npm audit`, and `npm audit signatures`. |

---

## Latest Local Snapshot

- **Node suite (`npm test`):** **64 / 64** tests passing (`0` failed, `0` skipped)
- **Packed consumer suite (`npm run verify:pack`):** **PASS** (ESM, CJS, collector, browser graph check, `NodeNext` & `bundler` TS checks, `0` runtime deps)
- **Code budget (`npm run check:budget`):** `1,504` runtime lines (`< 1,800`) · `2,613` total handwritten lines (`< 3,500`)
- **Footprint:** Browser ESM module graph **48.2 KiB raw / 14.6 KiB gzipped** · Packed tarball **96.0 KiB** (78 files)

---

## Explicit Boundaries

Passing automated checks verifies the tested contracts but does not eliminate deployment-specific operational responsibilities:

- **Durability:** Kills prior to `captureExceptionAsync()` / `persist()`, storage exhaustion, browser origin eviction, retention expiry, or permanent `4xx` rejections can drop events; crashes around acknowledgement can duplicate delivery (use `Idempotency-Key` or stable `event_id`/`span_id` deduplication).
- **Platform notes:** Windows lacks portable Node directory `fsync`; multi-host/network-mounted outbox directories are unsupported; browser verification targets Chromium.
- **Collector scope:** The bundled collector provides opt-in API-key auth, per-key sliding-window rate limiting, server-side PII redaction, idempotency, and bounded in-memory ring buffers (`1,000` groups / `1,000` traces). For public internet exposure, terminate TLS and configure CORS/firewall rules at a reverse proxy and pair with durable storage if long-term retention is required.
- **Sentry interop:** Envelope payloads are contract-tested against documented Sentry/Relay wire specifications; validate against your target Sentry deployment before production rollout.
