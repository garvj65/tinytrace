#!/usr/bin/env node
import { createIngest } from './server.js';
const port = Number(process.env.TINYTRACE_PORT ?? process.env.PORT ?? 4318) || 4318;
const host = process.env.TINYTRACE_HOST ?? process.env.HOST ?? '127.0.0.1';
const { server } = createIngest();
server.on('error', err => { console.error(err.message); process.exitCode = 1; });
server.listen(port, host, () => {
  const auth = process.env.TINYTRACE_API_KEYS?.trim() ? 'auth=enabled' : 'auth=off';
  console.log(`tinytrace collector (${auth}): http://${host}:${port}/events | http://${host}:${port}/v1/traces`);
});

