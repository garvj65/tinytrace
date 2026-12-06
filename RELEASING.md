# Release Runbook

`@garvj65/tinytrace` follows semantic versioning. npm versions are immutable once published.

---

## Pre-Release Checklist

1. **Bump version consistently:**
   - Update `version` in `package.json` (and run `npm install --package-lock-only` or update both root version fields in `package-lock.json`).
   - Update `sdk.version` in `src/sentry.ts` so `toSentryEvent(event).sdk.version` matches `package.json` (enforced by `npm run verify:pack`).
   - Move `[Unreleased]` notes into a dated release heading in `CHANGELOG.md`.

2. **Run local verification gates:**
   ```sh
   npm ci --ignore-scripts
   npm run check
   npx playwright install --with-deps chromium
   npm run test:browser
   npm audit --audit-level=low
   npm audit signatures
   ```
   `npm run check` executes `npm test`, `npm run check:budget`, `npm run demo`, and `npm run verify:pack` (which tests the real `.tgz` artifact across ESM, CJS, collector, browser module graph, and `NodeNext` + `bundler` TypeScript declarations).

3. **Review & merge via PR:**
   - Verify all GitHub Actions jobs pass on the PR: Linux Node 22/24/26, Windows Node 24, Playwright Chromium, Gitleaks, CodeQL (`security-extended`), and npm audit.
   - Merge to `main`.

4. **Automated publish & provenance verification:**
   - `.github/workflows/publish.yml` triggers after trusted `main` CI succeeds, re-verifies the exact head commit SHA, publishes with `--access public --provenance`, and runs `npm run verify:registry` to compare the registry's SHA-512 integrity hash against a deterministic local pack.
   - Because `README.md` and `docs/*` are inside the published tarball, never edit them post-tag without bumping the version.

---

## Publishing Authentication

- **Bootstrap secret:** Store a granular npm publish token in the repository secret `NPM_TOKEN` (used only in the publish step; rotate periodically).
- **OIDC Trusted Publishing (recommended):** The publish workflow already requests `id-token: write`. Configure Trusted Publishing on npmjs.com with:

| Field | Value |
| --- | --- |
| Organization / user | `garvj65` |
| Repository | `tinytrace` |
| Workflow filename | `publish.yml` |
| Environment | *(none)* |
| Allowed action | `npm publish` |

Verify a release via OIDC before revoking `NPM_TOKEN`.

---

## Upgrade & Migration Notes

### Upgrading from `2.0.x` to `2.1.0` (100% Backward-Compatible)

- All `2.0.x` Node, Browser, Express/HTTP integration, durable outbox, source map, and Sentry envelope APIs continue to work unchanged.
- **New subpath & CLI:** Import `createIngest` / `parseApiKeys` from `@garvj65/tinytrace/server` or start the collector via `npx tinytrace-ingest`.
- **Opt-in collector auth:** Existing loopback collectors stay unauthenticated unless `TINYTRACE_API_KEYS` or `apiKeys` is provided.
- **New AI/voice helpers:** `traceSpan`, `recordLatencyBreakdown`, and typed `AgentSpanTags` are additive and produce standard Sentry-compatible spans/tags/breadcrumbs.
- **Enhanced PII redaction:** Built-in scrubbers now also redact US and international E.164 phone numbers client-side and server-side, and `redaction.patterns` accepts custom `RegExp[]`.

### Upgrading from `1.x` to `2.x`

- Grouping fingerprints use a portable algorithm across Node and browsers.
- Durable outboxes are opt-in; use `captureExceptionAsync()` or `await persist()` as the disk/IndexedDB persistence barrier.
- Wrap concurrent Node work in `withScope()` or Express/HTTP middleware; browser async code uses the callback's explicit `scope` argument.
- `beforeSendTransaction` is separate from `beforeSend`.
