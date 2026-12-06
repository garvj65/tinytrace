# Security Policy & Threat Model

## Reporting a Vulnerability

Report suspected vulnerabilities privately through GitHub's private security advisory channel on this repository. If private reporting is unavailable, contact the maintainer directly before disclosing details publicly. **Never post live API keys, tokens, customer PII, or exploit payloads containing real user data in public issues.**

---

## Trust Boundaries

- **Trusted configuration:** SDK `Options`, collector `IngestOptions`, `TINYTRACE_API_KEYS`, `beforeSend` hooks, custom redaction `RegExp` patterns, and registered source maps are treated as trusted application/operator configuration.
- **Untrusted runtime payloads:** Captured exceptions, user context, hook return values, recovered outbox files, and incoming HTTP requests to `/events` and `/v1/traces` are validated against strict schemas and size bounds before processing.
- **Multi-tenant collector isolation:** When `TINYTRACE_API_KEYS` or `apiKeys` is configured, every `/events` and `/v1/traces` request must present a valid key (`Authorization: Bearer`, `X-API-Key`, or `X-TinyTrace-Key`). Rate-limit windows, `Idempotency-Key` caches, and explicit `span_id` deduplication keys are isolated per key/tenant.
- **Private host storage:** Durable outboxes bind to a single destination and a single live process/tab owner. Do not share outbox directories across hosts or network filesystems.
- **CI / Release supply chain:** GitHub Actions are pinned by commit SHA, runtime dependencies are `0`, and `NPM_TOKEN` / OIDC provenance is scoped strictly to the guarded publish job.

---

## Security Controls Implemented & Tested

1. **Constant-Time API-Key Verification & Fail-Closed Startup**
   - Collector API keys are verified using `crypto.timingSafeEqual` across all configured keys without early return.
   - Malformed `TINYTRACE_API_KEYS` JSON throws on startup rather than falling back to unauthenticated mode.
   - Missing or invalid credentials return `401 Unauthorized` with `WWW-Authenticate: Bearer` and drain the request stream immediately.

2. **Per-Key Sliding-Window Rate Limiting & Request Bounds**
   - Rate limits are enforced prior to JSON body parsing to prevent CPU/memory exhaustion, returning `429 Too Many Requests` with `Retry-After` and `X-RateLimit-*` headers.
   - All collector payloads are capped at `1 MiB` (`413`), require `application/json` (`415`), enforce `5s` request/header timeouts, and cap in-memory maps/buffers (`1,000` groups/traces, `10,000` dedupe/idempotency entries).

3. **Defense-in-Depth PII & Secret Redaction (Client + Server)**
   - Built-in linear-time scrubbers redact US/E.164 phone numbers, emails, `Bearer`/`Basic` tokens, JWTs, PEM private keys, cloud/provider API keys, credentialed URLs, cookies, and home paths both on the SDK (before persistence/send) and on the collector (`/v1/traces` and `/events`).
   - Custom `keys`, literal `values`, field `paths`, `allowTags`, and bounded `patterns` (`RegExp[]`, max 50) strip sensitive domain data while preserving structural IDs and timestamps. Unknown schema fields are stripped.
   - Express/HTTP integrations never collect request URLs, query strings, headers, cookies, or bodies.

4. **Filesystem, Browser & Transport Isolation**
   - Node durable outboxes enforce `0600` files, `0700` directories, atomic temp-file + `fsync` + rename, symlink rejection, destination binding, and PID ownership markers.
   - Browser outboxes enforce strict IndexedDB transactions and exclusive Web Locks; browser `fetch` sets `credentials: 'omit'` and `redirect: 'error'`.
   - Source maps are strictly bounded in-memory flat v3 mappings with zero remote fetches or filesystem reads.

---

## Known Limits & Deployment Guidance

- **Redaction is defense-in-depth, not magic:** Automated patterns cannot detect arbitrary unstructured PII; configure domain-specific `redaction` rules and avoid logging raw payloads inside `beforeSend` hooks.
- **Plaintext local outboxes:** Durable disk and IndexedDB records are sanitized before write but stored in plaintext; rely on OS/volume encryption and host permissions for regulated workloads.
- **Public collector deployment:** Terminate TLS, enforce CORS/IP allowlists, and set request timeouts at a reverse proxy (Nginx, Caddy, Envoy, Cloud Load Balancer) when exposing the collector beyond localhost or a private VPC.
- **Custom regex safety:** Supply linear-time patterns in `redaction.patterns`; avoid catastrophic backtracking expressions in operator config.

---

## Automated Security Gates

Every push and PR runs full-history **Gitleaks** secret scanning, **CodeQL (`security-extended`)** with a zero-findings gate, `npm audit --audit-level=low`, `npm audit signatures`, cross-platform Node tests, real Chromium tests, and clean packed-tarball verification (`npm run verify:pack`).
