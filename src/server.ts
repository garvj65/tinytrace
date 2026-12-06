import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { redactData, redactText } from './privacy.js';
import { bounded, type ApiKeyConfig, type IngestOptions, type IngestSpan, type RedactionOptions, type TraceEvent } from './types.js';
import { randomHex } from './utils.js';
export type { ApiKeyConfig, IngestOptions, IngestSpan } from './types.js';

interface KeyEntry { id: string; bytes: Buffer; tenantId: string; rpmLimit: number }
interface IdempotencyRecord { count: number; span_ids: string[] }

function safeEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) { timingSafeEqual(a, a); return false; }
  return timingSafeEqual(a, b);
}
const isRecord = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

export function parseApiKeys(raw?: string, defaultRpmLimit = 600): Map<string, ApiKeyConfig> {
  const result = new Map<string, ApiKeyConfig>();
  const text = raw?.trim();
  if (!text) return result;
  if (text.startsWith('{')) {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) throw Error('TINYTRACE_API_KEYS must be a JSON object');
    for (const [key, value] of Object.entries(parsed)) {
      if (!key) throw Error('API key cannot be empty');
      if (typeof value === 'string' && value.trim()) {
        result.set(key, { tenantId: value.trim(), rpmLimit: defaultRpmLimit });
      } else if (isRecord(value) && typeof value.tenantId === 'string' && value.tenantId.trim()) {
        const rpm = value.rpmLimit === undefined ? defaultRpmLimit : bounded(value.rpmLimit, defaultRpmLimit, 1, 1000000);
        result.set(key, { tenantId: value.tenantId.trim(), rpmLimit: rpm });
      } else {
        throw Error(`Invalid API key configuration for "${key}"`);
      }
    }
    return result;
  }
  for (const part of text.split(',').map(s => s.trim()).filter(Boolean)) {
    const [key, tenant = 'default', rpmRaw] = part.split(':').map(s => s.trim());
    if (!key) throw Error('Invalid TINYTRACE_API_KEYS entry');
    const rpm = rpmRaw ? bounded(Number(rpmRaw), defaultRpmLimit, 1, 1000000) : defaultRpmLimit;
    result.set(key, { tenantId: tenant || 'default', rpmLimit: rpm });
  }
  return result;
}

function extractApiKey(req: IncomingMessage): string | undefined {
  const auth = req.headers.authorization;
  if (typeof auth === 'string') {
    const trimmed = auth.trim();
    if (trimmed.length > 7 && trimmed.slice(0, 7).toLowerCase() === 'bearer ') {
      const token = trimmed.slice(7).trim();
      if (token) return token;
    }
  }
  for (const header of ['x-api-key', 'x-tinytrace-key'] as const) {
    const value = req.headers[header];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function normalizeSpan(raw: unknown, tenantId: string | undefined, redact: boolean, rules: RedactionOptions, nowMs: number): { span: IngestSpan; explicitId: boolean } | null {
  if (!isRecord(raw) || typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 256) return null;
  if (raw.op !== undefined && (typeof raw.op !== 'string' || raw.op.length > 64)) return null;
  if (raw.status !== undefined && raw.status !== 'ok' && raw.status !== 'error') return null;
  if (raw.trace_id !== undefined && (typeof raw.trace_id !== 'string' || !raw.trace_id.trim() || raw.trace_id.length > 64)) return null;
  if (raw.span_id !== undefined && (typeof raw.span_id !== 'string' || !raw.span_id.trim() || raw.span_id.length > 64)) return null;
  if (raw.parent_span_id !== undefined && (typeof raw.parent_span_id !== 'string' || !raw.parent_span_id.trim() || raw.parent_span_id.length > 64)) return null;
  if (raw.start_timestamp !== undefined && (typeof raw.start_timestamp !== 'number' || !Number.isFinite(raw.start_timestamp) || raw.start_timestamp < 0)) return null;
  if (raw.timestamp !== undefined && (typeof raw.timestamp !== 'number' || !Number.isFinite(raw.timestamp) || raw.timestamp < 0)) return null;
  if (raw.duration_ms !== undefined && (typeof raw.duration_ms !== 'number' || !Number.isFinite(raw.duration_ms) || raw.duration_ms < 0)) return null;
  if (raw.service !== undefined && (typeof raw.service !== 'string' || raw.service.length > 128)) return null;
  if (raw.environment !== undefined && (typeof raw.environment !== 'string' || raw.environment.length > 64)) return null;
  if (raw.message !== undefined && (typeof raw.message !== 'string' || raw.message.length > 2048)) return null;
  if (raw.error !== undefined && (typeof raw.error !== 'string' || raw.error.length > 2048)) return null;
  if (raw.tags !== undefined && (!isRecord(raw.tags) || Object.keys(raw.tags).length > 32)) return null;
  if (raw.attributes !== undefined && (!isRecord(raw.attributes) || Object.keys(raw.attributes).length > 64)) return null;
  if (raw.breakdown !== undefined && (!isRecord(raw.breakdown) || Object.keys(raw.breakdown).length > 32)) return null;

  const start = raw.start_timestamp ?? nowMs / 1000;
  const end = raw.timestamp ?? (raw.duration_ms !== undefined ? start + raw.duration_ms / 1000 : start);
  if (end < start) return null;
  const durationMs = raw.duration_ms ?? Math.round((end - start) * 100000) / 100;

  const tags: Record<string, string> = {};
  if (raw.tags) {
    for (const [k, v] of Object.entries(raw.tags)) {
      if (k.length > 128 || (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean')) return null;
      tags[k] = String(v).slice(0, 256);
    }
  }
  if (tenantId && !tags.tenantId) tags.tenantId = tenantId;

  let attributes: Record<string, string | number | boolean> | undefined;
  if (raw.attributes) {
    attributes = {};
    for (const [k, v] of Object.entries(raw.attributes)) {
      if (k.length > 128 || (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean')) return null;
      attributes[k] = typeof v === 'string' ? v.slice(0, 512) : v;
    }
  }

  let breakdown: Record<string, number> | undefined;
  if (raw.breakdown) {
    breakdown = {};
    for (const [k, v] of Object.entries(raw.breakdown)) {
      if (k.length > 64 || typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null;
      breakdown[k] = Math.round(v * 100) / 100;
    }
  }

  const shouldRedact = redact || Object.keys(rules).length > 0;
  const safeTags = shouldRedact ? redactData(tags, redact, rules) : tags;
  if (rules.allowTags) {
    for (const k of Object.keys(safeTags)) if (!rules.allowTags.includes(k)) delete safeTags[k];
  }
  const safeAttrs = attributes && shouldRedact ? redactData(attributes, redact, rules) : attributes;
  const safeName = shouldRedact ? redactText(raw.name, redact, rules) : raw.name;
  const safeMsg = raw.message !== undefined ? (shouldRedact ? redactText(raw.message, redact, rules) : raw.message) : undefined;
  const safeErr = raw.error !== undefined ? (shouldRedact ? redactText(raw.error, redact, rules) : raw.error) : undefined;
  const safeEnv = raw.environment !== undefined ? (shouldRedact ? redactText(raw.environment, redact, rules) : raw.environment) : undefined;
  const safeSvc = raw.service !== undefined ? (shouldRedact ? redactText(raw.service, redact, rules) : raw.service) : undefined;

  const span: IngestSpan = {
    trace_id: raw.trace_id ?? randomHex(16),
    span_id: raw.span_id ?? randomHex(8),
    ...(raw.parent_span_id ? { parent_span_id: raw.parent_span_id } : {}),
    name: safeName,
    op: raw.op ?? 'span',
    status: raw.status ?? 'ok',
    start_timestamp: start,
    timestamp: end,
    duration_ms: durationMs,
    tags: safeTags,
    ...(safeAttrs ? { attributes: safeAttrs } : {}),
    ...(breakdown ? { breakdown } : {}),
    ...(safeMsg !== undefined ? { message: safeMsg } : {}),
    ...(safeErr !== undefined ? { error: safeErr } : {}),
    ...(safeSvc !== undefined ? { service: safeSvc } : {}),
    ...(safeEnv !== undefined ? { environment: safeEnv } : {}),
    ...(tenantId ? { tenant_id: tenantId } : {})
  };
  return { span, explicitId: raw.span_id !== undefined };
}

export function createIngest(
  logOrOptions: ((line: string) => void) | IngestOptions = console.log,
  maybeOptions?: IngestOptions
) {
  const options: IngestOptions = typeof logOrOptions === 'function' ? { ...maybeOptions, log: logOrOptions } : logOrOptions;
  const log = options.log ?? console.log;
  const defaultRpm = bounded(options.defaultRpmLimit, 600, 1, 1000000);
  const windowMs = bounded(options.windowMs, 60000, 100, 3600000);
  const redact = options.redact !== false;
  const rules: RedactionOptions = options.redaction ?? {};
  const now = options.now ?? Date.now;

  const rawKeys = options.apiKeys !== undefined
    ? (options.apiKeys instanceof Map ? options.apiKeys : new Map(Object.entries(options.apiKeys)))
    : (process.env.TINYTRACE_API_KEYS?.trim() ? parseApiKeys(process.env.TINYTRACE_API_KEYS, defaultRpm) : undefined);
  const authEnabled = rawKeys !== undefined;
  const keys: KeyEntry[] = rawKeys ? Array.from(rawKeys.entries()).map(([id, cfg]) => ({
    id, bytes: Buffer.from(id, 'utf8'), tenantId: cfg.tenantId,
    rpmLimit: bounded(cfg.rpmLimit, defaultRpm, 1, 1000000)
  })) : [];

  const groups = new Map<string, number>();
  const traces: IngestSpan[] = [];
  const seen = new Set<string>(); // Bounded deduplication: retries retain event IDs.
  const seenSpans = new Set<string>();
  const idempotency = new Map<string, IdempotencyRecord>();
  const windows = new Map<string, number[]>();

  const authenticate = (req: IncomingMessage): KeyEntry | null => {
    const token = extractApiKey(req);
    if (!token) return null;
    const candidate = Buffer.from(token, 'utf8');
    let matched: KeyEntry | null = null;
    for (const entry of keys) {
      if (safeEqual(candidate, entry.bytes)) matched = entry;
    }
    return matched;
  };

  const checkRateLimit = (entry: KeyEntry): { allowed: boolean; headers: Record<string, string>; retryAfter?: number } => {
    const t = now();
    let hits = windows.get(entry.id);
    if (!hits) { hits = []; windows.set(entry.id, hits); }
    while (hits.length && hits[0]! <= t - windowMs) hits.shift();
    if (hits.length >= entry.rpmLimit) {
      const resetMs = hits[0]! + windowMs;
      const retryAfter = Math.max(1, Math.ceil((resetMs - t) / 1000));
      return {
        allowed: false,
        retryAfter,
        headers: {
          'retry-after': String(retryAfter),
          'x-ratelimit-limit': String(entry.rpmLimit),
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(Math.ceil(resetMs / 1000))
        }
      };
    }
    hits.push(t);
    const remaining = Math.max(0, entry.rpmLimit - hits.length);
    return {
      allowed: true,
      headers: {
        'x-ratelimit-limit': String(entry.rpmLimit),
        'x-ratelimit-remaining': String(remaining),
        'x-ratelimit-reset': String(Math.ceil((hits[0]! + windowMs) / 1000))
      }
    };
  };

  const server = createServer(async (req, res) => {
    const reply = (status: number, body: string, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(body);
    };
    const pathname = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && pathname === '/health') { req.resume(); reply(200, '{"status":"ok"}'); return; }
    if (req.method !== 'POST' || (pathname !== '/events' && pathname !== '/v1/traces')) {
      req.resume(); reply(404, '{"error":"not found"}'); return;
    }

    let extraHeaders: Record<string, string> = {};
    let tenantId: string | undefined;
    if (authEnabled) {
      const entry = authenticate(req);
      if (!entry) {
        req.resume();
        reply(401, '{"error":"unauthorized","message":"Missing or invalid API key"}', { 'www-authenticate': 'Bearer' });
        return;
      }
      tenantId = entry.tenantId;
      const rl = checkRateLimit(entry);
      extraHeaders = rl.headers;
      if (!rl.allowed) {
        req.resume();
        reply(429, JSON.stringify({ error: 'rate_limited', message: 'Rate limit exceeded', retry_after: rl.retryAfter }), extraHeaders);
        return;
      }
    }

    if (!req.headers['content-type']?.startsWith('application/json')) {
      req.resume(); reply(415, '{"error":"expected JSON"}', extraHeaders); return;
    }

    const rawIdem = req.headers['idempotency-key'];
    const idemKey = typeof rawIdem === 'string' && rawIdem.trim() && rawIdem.trim().length <= 256
      ? `${tenantId ?? 'anon'}:${rawIdem.trim()}` : undefined;
    if (pathname === '/v1/traces' && idemKey && idempotency.has(idemKey)) {
      req.resume();
      const cached = idempotency.get(idemKey)!;
      reply(202, JSON.stringify({ accepted: true, count: cached.count, deduplicated: true, span_ids: cached.span_ids }), {
        ...extraHeaders, 'x-idempotency-replayed': 'true'
      });
      return;
    }

    try {
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1048576) { reply(413, '{"error":"body too large"}', extraHeaders); return; }
        chunks.push(chunk);
      }
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString());

      if (pathname === '/events') {
        const events: unknown = isRecord(parsed) ? parsed.events : undefined;
        if (!Array.isArray(events) || !events.length || events.length > 50 || !events.every(e =>
          isRecord(e) && typeof e.event_id === 'string' && /^[a-f0-9]{32}$/.test(e.event_id)
          && typeof e.fingerprint === 'string' && /^[a-f0-9]{16}$/.test(e.fingerprint)
          && typeof e.message === 'string')) { reply(400, '{"error":"invalid events"}', extraHeaders); return; }
        const shouldRedact = redact || Object.keys(rules).length > 0;
        for (const raw of events as TraceEvent[]) {
          if (seen.has(raw.event_id)) continue;
          if (seen.size >= 10000) seen.delete(seen.values().next().value!);
          seen.add(raw.event_id);
          const msg = shouldRedact ? redactText(raw.message, redact, rules) : raw.message;
          if (!groups.has(raw.fingerprint) && groups.size >= 1000) groups.delete(groups.keys().next().value!);
          const count = (groups.get(raw.fingerprint) ?? 0) + 1;
          groups.set(raw.fingerprint, count);
          const prefix = tenantId ? `[${tenantId}] ` : '';
          try { log(`${prefix}[${raw.fingerprint}] count=${count} ${JSON.stringify(msg.slice(0, 160))}`); } catch {}
        }
        reply(202, '{"accepted":true}', extraHeaders);
        return;
      }

      // POST /v1/traces — accepts single span, batch array, or { spans } / { traces } wrapper
      let rawList: unknown[];
      if (Array.isArray(parsed)) rawList = parsed;
      else if (isRecord(parsed) && Array.isArray(parsed.spans)) rawList = parsed.spans;
      else if (isRecord(parsed) && Array.isArray(parsed.traces)) rawList = parsed.traces;
      else if (isRecord(parsed)) rawList = [parsed];
      else { reply(400, '{"error":"invalid_traces","message":"Expected span object or array"}', extraHeaders); return; }

      if (!rawList.length || rawList.length > 100) {
        reply(400, '{"error":"invalid_traces","message":"Batch must contain 1 to 100 spans"}', extraHeaders);
        return;
      }

      const nowMs = now();
      const normalized: { span: IngestSpan; explicitId: boolean }[] = [];
      for (const item of rawList) {
        const result = normalizeSpan(item, tenantId, redact, rules, nowMs);
        if (!result) {
          reply(400, '{"error":"invalid_traces","message":"One or more spans failed schema validation"}', extraHeaders);
          return;
        }
        normalized.push(result);
      }

      const acceptedIds: string[] = [];
      for (const { span, explicitId } of normalized) {
        const dedupeKey = `${tenantId ?? 'anon'}:${span.span_id}`;
        if (explicitId && seenSpans.has(dedupeKey)) continue;
        if (explicitId) {
          if (seenSpans.size >= 10000) seenSpans.delete(seenSpans.values().next().value!);
          seenSpans.add(dedupeKey);
        }
        if (traces.length >= 1000) traces.shift();
        traces.push(span);
        acceptedIds.push(span.span_id);
        const prefix = tenantId ? `[${tenantId}] ` : '';
        try { log(`${prefix}[trace:${span.trace_id.slice(0, 8)}] ${span.op} ${JSON.stringify(span.name.slice(0, 120))} ${span.duration_ms}ms status=${span.status}`); } catch {}
      }

      if (idemKey) {
        if (idempotency.size >= 10000) idempotency.delete(idempotency.keys().next().value!);
        idempotency.set(idemKey, { count: acceptedIds.length, span_ids: acceptedIds });
      }
      reply(202, JSON.stringify({ accepted: true, count: acceptedIds.length, deduplicated: false, span_ids: acceptedIds }), {
        ...extraHeaders, ...(idemKey ? { 'x-idempotency-replayed': 'false' } : {})
      });
    } catch {
      if (!res.headersSent) reply(400, '{"error":"invalid JSON"}', extraHeaders);
    }
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  return { server, groups, traces };
}


