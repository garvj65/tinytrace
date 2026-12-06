import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
const root = process.cwd(), consumer = mkdtempSync(join(tmpdir(), 'tinytrace-consumer-'));
const npm = (args, cwd = root) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, encoding: 'utf8' });
try {
  const rawPack = JSON.parse(npm(['pack', '--json', '--ignore-scripts']));
  const pack = Array.isArray(rawPack) ? rawPack[0] : Object.values(rawPack)[0];
  assert.ok(pack && Array.isArray(pack.files), 'Unexpected npm pack --json output');
  for (const path of ['dist/index.js', 'dist/index.d.ts', 'dist/browser.js', 'dist/browser.d.ts', 'dist/server.js', 'dist/server.d.ts', 'dist/cli.js', 'dist-cjs/index.js', 'dist-cjs/package.json', 'dist-cjs/index.d.ts', 'dist-cjs/server.js', 'dist-cjs/server.d.ts', 'dist-cjs/browser.js', 'dist-cjs/browser.d.ts']) {
    assert.ok(pack.files.some(f => f.path === path), `Missing packed file: ${path}`);
  }
  for (const path of ['docs/demo.gif', 'SECURITY.md', 'CHANGELOG.md']) assert.ok(pack.files.some(f => f.path === path));
  assert.ok(pack.files.every(f => !/(^|\/)(test|src|node_modules|\.github)(\/|$)|\.npmrc|\.env/.test(f.path)));
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ name: 'consumer', version: '1.0.0', type: 'module', private: true }));
  npm(['install', resolve(root, pack.filename), '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], consumer);
  const lock = JSON.parse(readFileSync(join(consumer, 'package-lock.json'), 'utf8'));
  assert.equal(Object.keys(lock.packages).length, 2);
  // Ensure browser entry graph stays completely free of node: builtins.
  for (const mod of ['browser.js', 'client.js', 'queue.js', 'browser-store.js', 'privacy.js', 'sentry.js', 'sourcemaps.js', 'event.js', 'utils.js', 'types.js']) {
    const src = readFileSync(join(consumer, 'node_modules/@garvj65/tinytrace/dist', mod), 'utf8');
    assert.doesNotMatch(src, /from\s+['"]node:/, `Browser module ${mod} imported node: builtin`);
  }
  writeFileSync(join(consumer, 'smoke.mjs'), `import assert from 'node:assert/strict';
    import { once } from 'node:events';
    import { init, captureException, traceSpan, recordLatencyBreakdown, close, toSentryEvent } from '@garvj65/tinytrace';
    import { createIngest } from '@garvj65/tinytrace/server';
    const lines = [], { server, traces } = createIngest({ log: l => lines.push(l), apiKeys: { 'smoke-key': { tenantId: 't1', rpmLimit: 60 } } });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    init({ endpoint: base + '/events', apiKey: 'smoke-key', globalHandlers: false });
    await traceSpan({ name: 'voice.turn', tags: { tenantId: 't1', turnId: 'u1', provider: 'openai', model: 'gpt-4o-mini' } }, async scope => {
      scope.recordLatencyBreakdown({ sttMs: 110, llmTtftMs: 200, ttsMs: 75 });
    });
    captureException(Error('password=private-value call +1-415-555-0199'));
    assert.equal(await close(), true);
    assert.ok(lines.length >= 1); assert.doesNotMatch(lines.join('\\n'), /private-value|415-555-0199/);
    const unauth = await fetch(base + '/v1/traces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'denied' }) });
    assert.equal(unauth.status, 401); await unauth.text();
    const ok = await fetch(base + '/v1/traces', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer smoke-key', 'idempotency-key': 'idem-1' }, body: JSON.stringify({ name: 'py.span', duration_ms: 42 }) });
    assert.equal(ok.status, 202); assert.equal((await ok.json()).count, 1); assert.equal(traces.length, 1);
    const ev = { event_id: 'a'.repeat(32), timestamp: new Date().toISOString(), platform: 'node', level: 'info', message: 'ok', environment: 'test', tags: {}, breadcrumbs: [], fingerprint: 'b'.repeat(16) };
    assert.equal(toSentryEvent(ev).sdk.version, ${JSON.stringify(pack.version)});
    await new Promise(r => server.close(r)); console.log('Installed package ESM + collector + redaction smoke: PASS');`);
  process.stdout.write(execFileSync(process.execPath, ['smoke.mjs'], { cwd: consumer, encoding: 'utf8' }));
  writeFileSync(join(consumer, 'smoke.cjs'), "const assert=require('node:assert/strict'); const cjs=require('@garvj65/tinytrace'); const srv=require('@garvj65/tinytrace/server'); (async()=>{const esm=await import('@garvj65/tinytrace');assert.equal(cjs.init,esm.init);assert.equal(typeof cjs.traceSpan,'function');assert.equal(typeof cjs.recordLatencyBreakdown,'function');assert.equal(typeof srv.createIngest,'function');assert.equal(typeof require('@garvj65/tinytrace/integrations').requestHandler,'function');console.log('Installed CommonJS/ESM shared instance & subpaths: PASS');})().catch(e=>{throw e});");
  process.stdout.write(execFileSync(process.execPath, ['smoke.cjs'], { cwd: consumer, encoding: 'utf8' }));
  const tsc = join(root, 'node_modules/typescript/bin/tsc');
  const nodeTypes = join(root, 'node_modules/@types');
  writeFileSync(join(consumer, 'consumer.ts'), "import {init,redactEvent,traceSpan,recordLatencyBreakdown,type Options,type AgentSpanTags} from '@garvj65/tinytrace'; const options:Options={endpoint:'http://localhost/events',redact:true,apiKey:'k',redaction:{patterns:[/MRN-\\d+/g]}}; init(options); redactEvent({}); const tags:AgentSpanTags={tenantId:'t',turnId:'1',provider:'p',model:'m'}; void traceSpan({name:'turn',tags},()=>recordLatencyBreakdown({sttMs:10},tags));\n// @ts-expect-error redact is boolean\nconst bad:Options={endpoint:'http://localhost/events',redact:'yes'};\n");
  execFileSync(process.execPath, [tsc, '--strict', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--noEmit', 'consumer.ts'], { cwd: consumer, stdio: 'inherit' });
  writeFileSync(join(consumer, 'browser.mts'), "import {init,type Options,withScope,traceSpan,recordLatencyBreakdown} from '@garvj65/tinytrace/browser'; const options:Options={endpoint:'https://example.test/events',durable:{database:'test'}}; init(options); withScope(scope=>scope.captureMessage('ok')); void traceSpan({name:'ui',tags:{tenantId:'t'}},s=>s.recordLatencyBreakdown({e2eMs:50})); recordLatencyBreakdown({e2eMs:50});\n");
  writeFileSync(join(consumer, 'consumer.cts'), "import tiny = require('@garvj65/tinytrace'); tiny.init({endpoint:'http://localhost/events'}); tiny.withScope(scope=>scope.setTag('module','cjs')); void tiny.traceSpan({name:'cjs'},()=>1);\n");
  execFileSync(process.execPath, [tsc, '--strict', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--noEmit', 'browser.mts', 'consumer.cts'], { cwd: consumer, stdio: 'inherit' });
  // Verify Node server and integrations subpaths with @types/node (ESM + CJS).
  writeFileSync(join(consumer, 'server.ts'), "import {createIngest,parseApiKeys,type IngestOptions} from '@garvj65/tinytrace/server'; import {requestHandler,errorHandler,httpHandler} from '@garvj65/tinytrace/integrations'; const opts:IngestOptions={apiKeys:{k:{tenantId:'t',rpmLimit:60}}}; void createIngest(opts); void parseApiKeys('k:t:60'); void requestHandler(); void errorHandler(); void httpHandler(()=>{});\n");
  writeFileSync(join(consumer, 'server.cts'), "import srv = require('@garvj65/tinytrace/server'); import intg = require('@garvj65/tinytrace/integrations'); void srv.createIngest(); void intg.requestHandler();\n");
  execFileSync(process.execPath, [tsc, '--strict', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--typeRoots', nodeTypes, '--noEmit', 'server.ts', 'server.cts'], { cwd: consumer, stdio: 'inherit' });
  // Simulate Vite / Webpack / Next.js bundler TypeScript resolution.
  execFileSync(process.execPath, [tsc, '--strict', '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'bundler', '--noEmit', 'consumer.ts', 'browser.mts'], { cwd: consumer, stdio: 'inherit' });
  console.log('Installed Node/browser ESM, CommonJS & bundler declarations: PASS; runtime dependencies: 0');
} finally { rmSync(consumer, { recursive: true, force: true }); }


