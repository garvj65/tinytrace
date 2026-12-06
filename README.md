<div align="center">

# tinytrace

**Zero-dependency observability SDK & multi-language collector for Node.js, browsers, and AI pipelines.**

Capture exceptions, trace real-time agentic/voice turns, redact PII at the edge and collector, and guarantee resilient delivery — with **0 runtime dependencies** and a **~14.6 KiB gzipped** browser footprint.

[![npm](https://img.shields.io/npm/v/@garvj65/tinytrace?style=flat-square&color=0EA5E9)](https://www.npmjs.com/package/@garvj65/tinytrace)
[![CI](https://github.com/garvj65/tinytrace/actions/workflows/ci.yml/badge.svg)](https://github.com/garvj65/tinytrace/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Dependencies](https://img.shields.io/badge/Runtime_dependencies-0-14B8A6?style=flat-square)
![Bundle](https://img.shields.io/badge/Browser_ESM-~14.6_KiB_gz-6366F1?style=flat-square)
[![MIT](https://img.shields.io/badge/License-MIT-A78BFA?style=flat-square)](LICENSE)

[60-Second Quickstart](#-60-second-quickstart) · [Architecture](#-architecture) · [Collector API](#-collector-api--v1traces) · [AI & Voice Tracing](#-agentic--voice-ai-tracing) · [Privacy & PII](#-privacy--pii-redaction) · [SDK Reference](docs/SDK.md)

</div>

---

## Why tinytrace

Most observability SDKs pull in dozens of transitive packages, bloat browser bundles, or lock telemetry behind proprietary agents. **tinytrace** delivers production observability primitives in a clean, auditable TypeScript codebase:

| Pillar | Production Capability |
| --- | --- |
| **Zero-Dep Packaging** | Dual ESM + CommonJS Node entry sharing one singleton client, pure-ESM tree-shakeable browser entry (`sideEffects: false`, zero `node:*` imports), plus `./server` and `./integrations` subpaths. |
| **Multi-Language Collector** | Self-hostable HTTP collector (`npx tinytrace-ingest` or `@garvj65/tinytrace/server`) exposing `POST /v1/traces`, `POST /events`, and `GET /health` for JS, TS, Python, Go, or curl. |
| **Auth & Rate Limiting** | Opt-in multi-tenant API keys (`TINYTRACE_API_KEYS` or config map) with constant-time verification (`401`), per-key sliding-window quotas (`429` + `Retry-After` + `X-RateLimit-*`), and tenant-scoped `Idempotency-Key` deduplication. |
| **AI & Voice Telemetry** | Lightweight `traceSpan`, `recordLatencyBreakdown`, and typed `tags: { tenantId, turnId, provider, model }` for real-time STT → LLM → TTS pipelines. |
| **Defense-in-Depth PII** | Built-in client-side and server-side scrubbing for US/E.164 phone numbers, emails, `Bearer`/`Basic` tokens, JWTs, private keys, cloud API keys, cookies, paths, literal values, keys, field paths, and custom `RegExp[]` patterns. |
| **Crash-Durable Delivery** | Opt-in atomic private-file outbox on Node (`0600`/`0700`, `fsync`, PID ownership) and IndexedDB + Web Locks outbox in browsers, with exponential backoff, jitter, and `Retry-After` compliance. |
| **Drop-In Interop** | Tested Express 5 middleware, native Node HTTP wrapper, flat Source Map v3 decoding, and public-DSN Sentry envelope encoding. |

---

## Architecture

```mermaid
flowchart LR
  subgraph Clients["Application Workloads"]
    N["Node.js (ESM / CJS)<br/>@garvj65/tinytrace"]
    B["Browser (Vite / Next.js)<br/>@garvj65/tinytrace/browser"]
    P["Python / FastAPI / Go<br/>Plain HTTP POST /v1/traces"]
  end

  subgraph Edge["Edge Safeguards (SDK)"]
    S["Scoped Context + Spans<br/>traceSpan / recordLatencyBreakdown"]
    R1["Client PII Redaction<br/>Phones · Emails · Tokens · RegExp"]
    Q["Bounded Queue / Durable Outbox<br/>Retries · Backoff · Retry-After"]
  end

  subgraph Backend["Collector or Sentry"]
    C["tinytrace Collector (@garvj65/tinytrace/server)<br/>API-Key Auth (401) · Sliding-Window RL (429)<br/>Idempotency-Key Dedupe · Server PII Redaction"]
    SN["Sentry / Relay<br/>Public-DSN Envelopes"]
  end

  N --> S
  B --> S
  S --> R1 --> Q
  Q -->|"POST /events (Bearer key)"| C
  Q -->|"Sentry Envelope (DSN)"| SN
  P -->|"POST /v1/traces (Bearer + Idempotency-Key)"| C
```

---

## 60-Second Quickstart

Install the package (zero runtime dependencies):

```sh
npm install @garvj65/tinytrace
```

### 1. Start the self-hosted collector

Launch with opt-in multi-tenant API keys and per-key RPM limits via CLI:

```sh
TINYTRACE_API_KEYS='{"tt_live_demo":{"tenantId":"ark-voice","rpmLimit":120}}' \
  PORT=4318 npx tinytrace-ingest
```

Or embed the collector programmatically inside any Node service:

```ts
import { createIngest } from '@garvj65/tinytrace/server';

const { server, traces } = createIngest({
  apiKeys: {
    tt_live_demo: { tenantId: 'ark-voice', rpmLimit: 120 }
  },
  redaction: {
    patterns: [/\bMRN-\d{6}\b/g]
  }
});

server.listen(4318, '127.0.0.1', () => {
  console.log('Collector listening on http://127.0.0.1:4318');
});
```

### 2. Instrument Node.js or Browser apps

```ts
// Node.js (ESM or CommonJS) — Browser bundlers automatically resolve '@garvj65/tinytrace/browser'
import {
  init,
  traceSpan,
  recordLatencyBreakdown,
  captureException,
  close
} from '@garvj65/tinytrace';

init({
  endpoint: 'http://127.0.0.1:4318/events',
  apiKey: 'tt_live_demo',
  environment: 'production',
  release: 'app@2.1.0',
  redaction: { patterns: [/\bMRN-\d{6}\b/g] }
});

await traceSpan(
  {
    name: 'voice.turn',
    op: 'voice.pipeline',
    tags: {
      tenantId: 'ark-voice',
      turnId: 'turn-42',
      provider: 'openai',
      model: 'gpt-4o-mini'
    }
  },
  async scope => {
    scope.recordLatencyBreakdown({
      sttMs: 112.4,
      llmTtftMs: 198.1,
      llmTotalMs: 310.5,
      ttsMs: 84.6,
      e2eMs: 507.5
    });
    // Run STT -> LLM -> TTS stages (nested scope.traceSpan(...) calls share trace_id)
  }
);

captureException(new Error('Upstream TTS provider timeout'));
await close(2000);
```

### 3. Ingest spans from Python / FastAPI (zero SDK required)

Any Python, Go, Rust, or curl client can push single spans or batches directly to `POST /v1/traces` with `Idempotency-Key` protection:

```python
import json
import urllib.request

payload = {
    "name": "voice.turn",
    "op": "voice.pipeline",
    "duration_ms": 507.5,
    "service": "ark-voice-demo",
    "environment": "production",
    "tags": {
        "tenantId": "ark-voice",
        "turnId": "turn-42",
        "provider": "deepgram",
        "model": "nova-3",
    },
    "breakdown": {
        "sttMs": 112.4,
        "llmTtftMs": 198.1,
        "ttsMs": 84.6,
        "e2eMs": 507.5,
    },
    "attributes": {"streaming": True, "tokens": 92},
}

req = urllib.request.Request(
    "http://127.0.0.1:4318/v1/traces",
    data=json.dumps(payload).encode("utf-8"),
    headers={
        "Content-Type": "application/json",
        "Authorization": "Bearer tt_live_demo",
        "Idempotency-Key": "turn-42-attempt-1",
    },
    method="POST",
)

with urllib.request.urlopen(req, timeout=2) as res:
    print(res.status, res.read().decode("utf-8"))
    # 202 {"accepted":true,"count":1,"deduplicated":false,"span_ids":["..."]}
```

Or verify in 5 seconds with `curl`:

```sh
curl -i -X POST http://127.0.0.1:4318/v1/traces \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TINYTRACE_API_KEY" \
  -H 'Idempotency-Key: smoke-001' \
  -d '{"name":"voice.turn","op":"voice.pipeline","duration_ms":142.5,"tags":{"provider":"openai","model":"gpt-4o-mini"}}'
```

---

## Collector API & `/v1/traces`

The collector (`@garvj65/tinytrace/server` / `npx tinytrace-ingest`) is engineered for zero-config local use and opt-in multi-tenant authentication for self-hosted services.

### Endpoints

| Route | Auth | Purpose |
| --- | --- | --- |
| `GET /health` | Open | Liveness probe returning `200 {"status":"ok"}`. |
| `POST /events` | Opt-in | Ingest SDK error/message/transaction batches (`{ events: TraceEvent[] }`, max 50 events, 1 MiB). |
| `POST /v1/traces` | Opt-in | Universal JSON trace ingest accepting a single span object, a batch array `[...]`, or `{ spans: [...] }` / `{ traces: [...] }` (1–100 spans, max 1 MiB). |

### Authentication & Rate Limiting

- **Configuration:** Set `TINYTRACE_API_KEYS` as JSON (`{"key":{"tenantId":"acme","rpmLimit":120}}`) or shorthand (`key1:acme:120,key2:beta:60`), or pass `apiKeys` to `createIngest(options)`. When unset, auth is disabled for zero-friction local development; malformed `TINYTRACE_API_KEYS` fails closed at startup.
- **Credential Headers:** Accepts `Authorization: Bearer <key>`, `X-API-Key: <key>`, or `X-TinyTrace-Key: <key>` verified via constant-time comparison (`timingSafeEqual`).
- **401 Unauthorized:**
  ```json
  { "error": "unauthorized", "message": "Missing or invalid API key" }
  ```
- **429 Too Many Requests (Sliding Window):**
  Each key enforces an independent sliding-window quota and emits `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` on every authenticated response. Exceeded quotas return `429` with an accurate `Retry-After` header (in seconds):
  ```json
  { "error": "rate_limited", "message": "Rate limit exceeded", "retry_after": 40 }
  ```
- **Idempotency (`Idempotency-Key`):**
  Retries with the same `Idempotency-Key` (scoped per authenticated tenant) replay the accepted result without duplicating stored spans or log lines, returning `202` with `X-Idempotency-Replayed: true` and `{"accepted":true,"count":N,"deduplicated":true,"span_ids":[...]}`.

---

## Agentic & Voice AI Tracing

Built-in zero-dependency helpers standardize telemetry for conversational AI and multi-stage pipelines without adding schema bloat or breaking Sentry compatibility:

```ts
import { traceSpan, recordLatencyBreakdown } from '@garvj65/tinytrace';

const reply = await traceSpan(
  {
    name: 'agent.turn',
    op: 'ai.pipeline',
    tags: { tenantId: 'acme', turnId: 't-109', provider: 'openai', model: 'gpt-4o-mini' }
  },
  async scope => {
    const transcript = await scope.traceSpan({ name: 'stt.transcribe', op: 'ai.stt' }, () => runStt());
    const text = await scope.traceSpan({ name: 'llm.generate', op: 'ai.llm' }, () => runLlm(transcript));
    scope.recordLatencyBreakdown({ sttMs: 95, llmTtftMs: 180, llmTotalMs: 420, ttsMs: 70, e2eMs: 585 });
    return text;
  }
);
```

- Automatically isolates tags per async turn via `AsyncLocalStorage` (Node) or explicit `scope` (Browser).
- Records `latency.<stage>` tags and a compact `latency` breadcrumb while staying within strict schema and payload bounds.
- Correlates thrown errors to the active `trace_id`/`span_id` and rethrows unchanged.
- Encodes cleanly to Sentry transactions via `encodeEnvelope` / `toSentryEvent`.

---

## Privacy & PII Redaction

Redaction runs by default **both client-side** (before persistence or network delivery) **and server-side** (inside the collector on `/v1/traces` and `/events`):

```ts
init({
  endpoint: 'https://collector.example.com/events',
  apiKey: process.env.TINYTRACE_KEY,
  redaction: {
    keys: ['customer_id', 'claim_number'],
    values: ['internal-secret-code'],
    paths: ['breadcrumbs.*.message'],
    patterns: [/\bMRN-\d{6}\b/g, /\bPOL-[A-Z0-9]{4}\b/],
    allowTags: ['tenantId', 'turnId', 'provider', 'model', 'service']
  },
  beforeSend(event) {
    return event.message.includes('healthcheck') ? null : event;
  }
});
```

- **Built-in scrubbers:** US & international E.164 phone numbers (`+1 (415) 555-0199`, `+44 20 7946 0958`, `415-555-0199`, `+14155550199`), email addresses, `Bearer`/`Basic` tokens, JWTs, PEM private keys, OpenAI/GitHub/npm/Slack/Google/AWS credentials, URL passwords, cookies, and home-directory usernames.
- **Standalone utilities:** `redactEvent(event, rules)`, `redactText(text, redact, rules)`, and `redactData(obj, redact, rules)` are exported for custom pipelines.
- **Structural safety:** `event_id`, `timestamp`, `trace_id`, `span_id`, IPv4 addresses, and ISO dates are preserved without corruption.

---

## Durable Delivery, Frameworks, Browser & Sentry

### Durable Outboxes (Node & Browser)

```ts
// Node.js atomic private-file outbox (0600 files / 0700 directory)
init({
  endpoint: 'http://127.0.0.1:4318/events',
  apiKey: 'tt_live_demo',
  durable: { directory: '../private-tinytrace-outbox', maxEvents: 1000, maxBytes: 16 * 1024 * 1024 }
});
await captureExceptionAsync(new Error('Provider offline')); // Awaits disk persistence barrier
```

```ts
// Browser IndexedDB + Web Locks outbox (one active tab owner per database)
import * as trace from '@garvj65/tinytrace/browser';
trace.init({
  endpoint: 'https://collector.example.com/events',
  apiKey: 'tt_public_browser_key',
  durable: { database: 'my-app-tinytrace' }
});
```

### Express 5 & Native Node HTTP

```ts
import { requestHandler, errorHandler, httpHandler } from '@garvj65/tinytrace/integrations';

// Express 5: isolates per-request scopes & records duration spans without logging URLs/headers/bodies
app.use(requestHandler());
// ... routes ...
app.use(errorHandler());
```

### Source Maps & Sentry Public-DSN Envelopes

```ts
import { init, registerSourceMap } from '@garvj65/tinytrace';

registerSourceMap('https://app.example/bundle.js', flatV3SourceMap);
init({ dsn: 'https://PUBLIC_KEY@YOUR_INGEST_HOST/PROJECT_ID', release: 'web@2.1.0' });
```

---

## Package Entry Points & Exports

| Subpath | Runtime / Bundler | Purpose |
| --- | --- | --- |
| `@garvj65/tinytrace` | Node 22+ (ESM & CJS) · Browser bundlers auto-select `browser` condition | Core SDK (`init`, `captureException`, `traceSpan`, `recordLatencyBreakdown`, `withScope`, `redactEvent`, Sentry helpers) |
| `@garvj65/tinytrace/browser` | Browser ESM / CJS / Vite / Webpack / Next.js | Browser-safe SDK (`fetch`, Web Crypto, IndexedDB, Web Locks — zero `node:*` imports) |
| `@garvj65/tinytrace/server` | Node 22+ (ESM & CJS) | Self-hosted collector (`createIngest`, `parseApiKeys`, `IngestOptions`, `IngestSpan`) |
| `@garvj65/tinytrace/integrations` | Node 22+ (ESM & CJS) | Express 5 `requestHandler` / `errorHandler` / `asyncRoute` and native `httpHandler` |
| `npx tinytrace-ingest` | Node 22+ CLI | Starts the collector (`PORT`/`TINYTRACE_PORT`, `HOST`/`TINYTRACE_HOST`, `TINYTRACE_API_KEYS`) |

---

## Local Development & Verification

```sh
git clone https://github.com/garvj65/tinytrace.git
cd tinytrace
npm ci
npm run check
```

![tinytrace local demo: three events delivered and grouped into two issues](docs/demo.gif)

| Command | What It Verifies |
| --- | --- |
| `npm run build` | Compiles strict ESM (`dist/`), CJS (`dist-cjs/`), `.d.ts` declarations, and executable CLI. |
| `npm test` | Runs all **64** Node unit & integration tests (delivery, durable crash recovery, scopes, middleware, source maps, spans, Sentry envelopes, collector auth/rate-limiting/idempotency, PII redaction, AI helpers). |
| `npm run verify:pack` | Packs the `.tgz` tarball, installs it into a clean temp dir (`--omit=dev`), verifies 0 runtime deps & zero `node:` imports in browser bundles, and runs real ESM, CJS, collector, and TypeScript (`NodeNext` + `bundler`) smoke tests. |
| `npm run check:budget` | Enforces codebase size discipline (runtime `< 1,800` lines, total `< 3,500` lines). |
| `npm run demo` | Runs the end-to-end local HTTP capture-to-collector demo. |
| `npm run ingest` | Starts the local collector server (`http://127.0.0.1:4318/events` and `/v1/traces`). |
| `npm run test:browser` | Runs real Chromium tests via Playwright (capture, scopes, privacy, spans, IndexedDB reload/ownership, Sentry envelopes). |
| `npm run check` | Full local gate: `test` + `check:budget` + `demo` + `verify:pack`. |

---

## Documentation & Governance

- **[SDK & Collector Reference](docs/SDK.md)** — Full TypeScript signatures, option defaults, bounds, and HTTP wire contracts
- **[Validation & Evidence](docs/VALIDATION.md)** — Test matrix, guarantees, and explicit boundaries
- **[Security Policy](SECURITY.md)** — Threat model, trust boundaries, PII scope, and CI security gates
- **[Release Runbook](RELEASING.md)** — Version checklist, trusted publishing, and migration notes
- **[Changelog](CHANGELOG.md)** — Release history

**License:** [MIT](LICENSE) · **Author:** [Garv Jhajharia](https://github.com/garvj65)

<sub>An independent open-source project, unaffiliated with Sentry.</sub>
