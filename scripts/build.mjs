import { execFileSync } from 'node:child_process';
import { chmodSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
const tsc = 'node_modules/typescript/bin/tsc';
rmSync('dist', { recursive: true, force: true }); rmSync('dist-cjs', { recursive: true, force: true });
execFileSync(process.execPath, [tsc, '-p', 'tsconfig.json'], { stdio: 'inherit' });
execFileSync(process.execPath, [tsc, '-p', 'tsconfig.cjs.json'], { stdio: 'inherit' });
writeFileSync('dist-cjs/package.json', '{"type":"commonjs"}\n');
chmodSync('dist/cli.js', 0o755);
const sdk = createRequire(import.meta.url)('../dist-cjs/index.js');
const names = Object.keys(sdk).filter(k => k !== '__esModule');
writeFileSync('dist/index.js', "import sdk from '../dist-cjs/index.js';\nexport const { " + names.join(', ') + ' } = sdk;\n');

