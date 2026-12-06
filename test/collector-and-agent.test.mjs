import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as sdk from '../dist/index.js';
import { createIngest, parseApiKeys } from '../dist/server.js';
import { buildEvent } from '../dist/event.js';
import { listen, body } from './helpers.mjs';

test('collector enforces opt-in API key auth (config map & TINYTRACE_API_KEYS env) with 401 JSON errors', async t => {
  const { server, traces } = createIngest({
    log: () => {},
    apiKeys: { 'key-alpha': { tenantId: 'ark-prod', rpmLimit: 10 }, 'key-beta': { tenantId: 'demo', rpmLimit: 10 } }
  });
  const base = (await listen(t, server)).replace('/events', '');

  const health = await fetch(base + '/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });

  for (const [path, payload] of [['/v1/traces', { name: 'voice.turn' }], ['/events', { events: [buildEvent('hi', false)] }]]) {
    const missing = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    assert.equal(missing.status, 401);
    assert.equal(missing.headers.get('www-authenticate'), 'Bearer');
    assert.equal((await missing.json()).error, 'unauthorized');

    const invalid = await fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-key' },
      body: JSON.stringify(payload)
    });
    assert.equal(invalid.status, 401);
    assert.equal((await invalid.json()).error, 'unauthorized');
  }

  const viaBearer = await fetch(base + '/v1/traces', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer key-alpha' },
    body: JSON.stringify({ name: 'voice.stt', duration_ms: 95 })
  });
  assert.equal(viaBearer.status, 202);
  assert.equal((await viaBearer.json()).count, 1);

  const viaHeader = await fetch(base + '/v1/traces', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': 'key-beta' },
    body: JSON.stringify({ name: 'voice.tts', duration_ms: 55 })
  });
  assert.equal(viaHeader.status, 202);
  await viaHeader.text();
  assert.equal(traces[0].tenant_id, 'ark-prod');
  assert.equal(traces[1].tenant_id, 'demo');

  // Verify TINYTRACE_API_KEYS parser supports both JSON and shorthand formats and fails closed on bad JSON.
  const fromJson = parseApiKeys(JSON.stringify({ k1: { tenantId: 't1', rpmLimit: 25 }, k2: 't2' }));
  assert.deepEqual(fromJson.get('k1'), { tenantId: 't1', rpmLimit: 25 });
  assert.deepEqual(fromJson.get('k2'), { tenantId: 't2', rpmLimit: 600 });
  const fromShort = parseApiKeys('k3:t3:40, k4:t4');
  assert.deepEqual(fromShort.get('k3'), { tenantId: 't3', rpmLimit: 40 });
  assert.deepEqual(fromShort.get('k4'), { tenantId: 't4', rpmLimit: 600 });
  assert.throws(() => parseApiKeys('{bad-json'));

  const prevEnv = process.env.TINYTRACE_API_KEYS;
  process.env.TINYTRACE_API_KEYS = JSON.stringify({ 'env-key': { tenantId: 'env-tenant', rpmLimit: 5 } });
  t.after(() => { if (prevEnv === undefined) delete process.env.TINYTRACE_API_KEYS; else process.env.TINYTRACE_API_KEYS = prevEnv; });
  const envIngest = createIngest({ log: () => {} });
  const envBase = (await listen(t, envIngest.server)).replace('/events', '');
  const envDenied = await fetch(envBase + '/v1/traces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x' }) });
  assert.equal(envDenied.status, 401); await envDenied.text();
  const envAllowed = await fetch(envBase + '/v1/traces', { method: 'POST', headers: { 'content-type': 'application/json', 'x-tinytrace-key': 'env-key' }, body: JSON.stringify({ name: 'x' }) });
  assert.equal(envAllowed.status, 202); await envAllowed.text();
  assert.equal(envIngest.traces[0].tenant_id, 'env-tenant');
});

test('collector enforces per-key sliding-window rate limits with accurate Retry-After and X-RateLimit-Remaining', async t => {
  let clock = 1_700_000_000_000;
  const { server } = createIngest({
    log: () => {},
    windowMs: 60_000,
    now: () => clock,
    apiKeys: {
      'key-a': { tenantId: 'tenant-a', rpmLimit: 3 },
      'key-b': { tenantId: 'tenant-b', rpmLimit: 2 }
    }
  });
  const url = (await listen(t, server)).replace('/events', '/v1/traces');
  const send = key => fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ name: 'turn' })
  });

  const r1 = await send('key-a');
  assert.equal(r1.status, 202);
  assert.equal(r1.headers.get('x-ratelimit-limit'), '3');
  assert.equal(r1.headers.get('x-ratelimit-remaining'), '2');
  await r1.text();

  clock += 10_000;
  const r2 = await send('key-a');
  assert.equal(r2.status, 202);
  assert.equal(r2.headers.get('x-ratelimit-remaining'), '1');
  await r2.text();

  clock += 10_000;
  const r3 = await send('key-a');
  assert.equal(r3.status, 202);
  assert.equal(r3.headers.get('x-ratelimit-remaining'), '0');
  await r3.text();

  // 20s after r1 -> r1 expires in 40s, so Retry-After must be 40.
  const r4 = await send('key-a');
  assert.equal(r4.status, 429);
  assert.equal(r4.headers.get('x-ratelimit-remaining'), '0');
  assert.equal(r4.headers.get('retry-after'), '40');
  const errBody = await r4.json();
  assert.equal(errBody.error, 'rate_limited');
  assert.equal(errBody.retry_after, 40);

  // Separate key has its own independent quota.
  const b1 = await send('key-b');
  assert.equal(b1.status, 202);
  assert.equal(b1.headers.get('x-ratelimit-remaining'), '1');
  await b1.text();

  // Advance clock past r1's 60s window (40s later) -> r1 slides out, request succeeds!
  clock += 40_000;
  const r5 = await send('key-a');
  assert.equal(r5.status, 202);
  assert.equal(r5.headers.get('x-ratelimit-remaining'), '0');
  await r5.text();
});

test('POST /v1/traces ingests cross-language single/batch spans and deduplicates via Idempotency-Key', async t => {
  const lines = [];
  const { server, traces } = createIngest({
    log: l => lines.push(l),
    apiKeys: { 'py-a': { tenantId: 'ark-a', rpmLimit: 50 }, 'py-b': { tenantId: 'ark-b', rpmLimit: 50 } }
  });
  const url = (await listen(t, server)).replace('/events', '/v1/traces');

  // Single Python-style span with duration_ms, tags, breakdown, and Idempotency-Key
  const single = {
    name: 'voice.turn',
    op: 'voice.pipeline',
    duration_ms: 415.25,
    service: 'ark-voice-demo',
    environment: 'production',
    tags: { turnId: 'turn-42', provider: 'deepgram', model: 'nova-3' },
    breakdown: { sttMs: 112.4, llmTtftMs: 198.1, ttsMs: 104.75 },
    attributes: { streaming: true, tokens: 84 }
  };
  const first = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer py-a', 'idempotency-key': 'turn-42-attempt' },
    body: JSON.stringify(single)
  });
  assert.equal(first.status, 202);
  assert.equal(first.headers.get('x-idempotency-replayed'), 'false');
  const firstJson = await first.json();
  assert.equal(firstJson.accepted, true);
  assert.equal(firstJson.count, 1);
  assert.equal(firstJson.deduplicated, false);
  assert.equal(traces.length, 1);
  assert.equal(traces[0].tags.tenantId, 'ark-a');
  assert.equal(traces[0].breakdown.sttMs, 112.4);

  // Replay with same Idempotency-Key & same tenant -> deduplicated, no extra stored trace or log
  const replay = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer py-a', 'idempotency-key': 'turn-42-attempt' },
    body: JSON.stringify(single)
  });
  assert.equal(replay.status, 202);
  assert.equal(replay.headers.get('x-idempotency-replayed'), 'true');
  const replayJson = await replay.json();
  assert.equal(replayJson.deduplicated, true);
  assert.deepEqual(replayJson.span_ids, firstJson.span_ids);
  assert.equal(traces.length, 1);
  assert.equal(lines.length, 1);

  // Same Idempotency-Key on a DIFFERENT tenant must NOT collide
  const otherTenant = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer py-b', 'idempotency-key': 'turn-42-attempt' },
    body: JSON.stringify(single)
  });
  assert.equal(otherTenant.status, 202);
  assert.equal((await otherTenant.json()).deduplicated, false);
  assert.equal(traces.length, 2);

  // Batch array + explicit span_id deduplication + atomic validation failure
  const batch = [
    { name: 'stt', span_id: 'span-001', trace_id: 'trace-001', duration_ms: 100 },
    { name: 'llm', span_id: 'span-002', trace_id: 'trace-001', parent_span_id: 'span-001', duration_ms: 200 }
  ];
  const batchRes = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer py-a' },
    body: JSON.stringify(batch)
  });
  assert.equal(batchRes.status, 202);
  assert.equal((await batchRes.json()).count, 2);
  assert.equal(traces.length, 4);

  const dupSpanRes = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer py-a' },
    body: JSON.stringify({ spans: [{ name: 'stt-retry', span_id: 'span-001', duration_ms: 100 }] })
  });
  assert.equal(dupSpanRes.status, 202);
  assert.equal((await dupSpanRes.json()).count, 0);
  assert.equal(traces.length, 4);

  const invalidBatch = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer py-a' },
    body: JSON.stringify([{ name: 'valid' }, { name: '' }])
  });
  assert.equal(invalidBatch.status, 400);
  assert.equal((await invalidBatch.json()).error, 'invalid_traces');
  assert.equal(traces.length, 4);

  const wrongType = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer py-a' }, body: '{}' });
  assert.equal(wrongType.status, 415); await wrongType.text();
  const badOrder = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer py-a' },
    body: JSON.stringify({ name: 'bad-times', start_timestamp: 20, timestamp: 10 })
  });
  assert.equal(badOrder.status, 400); await badOrder.text();
  const emptyArr = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer py-a' },
    body: '[]'
  });
  assert.equal(emptyArr.status, 400); await emptyArr.text();
});

test('PII redaction scrubs phone numbers, emails, bearer tokens, and custom regexes both client-side and server-side', async t => {
  const customPattern = /\bMRN-\d{6}\b/; // intentionally non-global to verify all matches are still scrubbed
  const bearer = ['Bearer', 'tok_' + 'x'.repeat(24)].join(' ');
  const event = buildEvent(Error(`Caller +1 (415) 555-0199 or +44 20 7946 0958 email jane.doe@example.com ${bearer} MRN-123456 and MRN-654321`), true);
  event.tags = { callback: '415-555-0199', ip: '127.0.0.1', note: 'Call +14155550199' };
  const safe = sdk.redactEvent(event, { patterns: [customPattern] });
  assert.ok(safe);
  const wire = JSON.stringify(safe);
  assert.doesNotMatch(wire, /415|7946|jane\.doe@example\.com|x{24}|MRN-123456|MRN-654321/);
  assert.equal(safe.tags.ip, '127.0.0.1');
  assert.equal(safe.event_id, event.event_id);
  assert.equal(safe.timestamp, event.timestamp);
  assert.equal(customPattern.lastIndex, 0);

  // Server-side redaction on POST /v1/traces and POST /events
  const lines = [];
  const { server, traces } = createIngest({ log: l => lines.push(l), redaction: { patterns: [customPattern] } });
  const base = (await listen(t, server)).replace('/events', '');

  const traceRes = await fetch(base + '/v1/traces', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'voice.turn for +1-415-555-0199',
      message: `email alice@example.org ${bearer} MRN-999888`,
      tags: { phone: '(415) 555-0199', authorization: 'secret-token', model: 'gpt-4o' },
      attributes: { contact: '+14155550199', code: 'MRN-111222' }
    })
  });
  assert.equal(traceRes.status, 202); await traceRes.text();
  const storedWire = JSON.stringify(traces[0]);
  assert.doesNotMatch(storedWire, /415|alice@example\.org|x{24}|secret-token|MRN-999888|MRN-111222/);
  assert.equal(traces[0].tags.model, 'gpt-4o');
  assert.doesNotMatch(lines.join('\n'), /415|MRN-999888/);

  // Even if client sends unredacted event to /events, collector scrubs log output
  const ev = buildEvent('Call (415) 555-0199 for MRN-777666', false);
  const evRes = await fetch(base + '/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ events: [ev] })
  });
  assert.equal(evRes.status, 202); await evRes.text();
  assert.doesNotMatch(lines.join('\n'), /555-0199|MRN-777666/);
});

test('agentic/voice helpers traceSpan and recordLatencyBreakdown preserve Sentry compatibility and API key delivery', async t => {
  const received = [];
  const authHeaders = [];
  const endpoint = await listen(t, async (req, res) => {
    authHeaders.push(req.headers.authorization);
    received.push(...(await body(req)).events);
    res.writeHead(202, { 'content-type': 'application/json' });
    res.end('{"accepted":true}');
  });

  sdk.init({ endpoint, apiKey: 'voice-sdk-key', globalHandlers: false });
  t.after(() => sdk.close(10));

  const answer = await sdk.traceSpan(
    { name: 'voice.turn', op: 'voice.pipeline', tags: { tenantId: 'ark', turnId: 'turn-7', provider: 'openai', model: 'gpt-4o-mini' } },
    async scope => {
      const recorded = scope.recordLatencyBreakdown({ sttMs: 120.456, llmTtftMs: 215, ttsMs: 88.2, e2eMs: 423.66, invalid: -5 });
      assert.deepEqual(recorded, { 'latency.sttMs': '120.46', 'latency.llmTtftMs': '215', 'latency.ttsMs': '88.2', 'latency.e2eMs': '423.66' });
      return scope.traceSpan({ name: 'llm.complete', op: 'ai.llm', tags: { provider: 'openai', model: 'gpt-4o-mini' } }, () => 'ok');
    }
  );
  assert.equal(answer, 'ok');

  const boom = Error('tts timeout');
  await assert.rejects(
    sdk.traceSpan({ name: 'voice.fail', tags: { tenantId: 'ark', turnId: 'turn-8', provider: 'elevenlabs', model: 'flash-v2.5' } }, async () => { throw boom; }),
    err => err === boom
  );
  assert.equal(await sdk.flush(), true);

  assert.equal(authHeaders[0], 'Bearer voice-sdk-key');
  const tx = received.find(e => e.type === 'transaction' && e.message === 'voice.turn');
  assert.ok(tx);
  assert.equal(tx.tags.tenantId, 'ark');
  assert.equal(tx.tags.turnId, 'turn-7');
  assert.equal(tx.tags.provider, 'openai');
  assert.equal(tx.tags.model, 'gpt-4o-mini');
  assert.equal(tx.tags['latency.sttMs'], '120.46');
  assert.equal(tx.tags['latency.invalid'], undefined);
  assert.ok(tx.breadcrumbs.some(b => b.category === 'latency' && b.message.includes('sttMs=120.46ms')));
  assert.equal(tx.spans.length, 2);

  const failedTx = received.find(e => e.type === 'transaction' && e.message === 'voice.fail');
  const failedErr = received.find(e => e.exception && e.message === 'tts timeout');
  assert.ok(failedTx && failedErr);
  assert.equal(failedTx.spans[0].status, 'error');
  assert.equal(failedTx.trace.trace_id, failedErr.trace.trace_id);
  assert.equal(failedErr.tags.provider, 'elevenlabs');

  // Confirm Sentry envelope encoding stays 100% valid
  const envelope = sdk.encodeEnvelope(tx, 'https://publickey@ingest.example.test/42');
  const [header, item, payload] = envelope.trimEnd().split('\n');
  assert.equal(JSON.parse(header).event_id, tx.event_id);
  assert.equal(JSON.parse(item).type, 'transaction');
  assert.equal(JSON.parse(payload).tags.tenantId, 'ark');
});

