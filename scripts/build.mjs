// Build the web workbench into ../dist (static files, served from 127.0.0.1).
import { build } from '../web/node_modules/esbuild/lib/main.js';
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, 'web');
const out = join(root, 'dist');
const dev = process.argv.includes('--dev');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const common = { bundle: true, minify: !dev, sourcemap: dev ? 'inline' : false, target: ['chrome110', 'edge110', 'firefox115', 'safari16.4'], jsx: 'automatic', jsxImportSource: 'preact', logLevel: 'warning', absWorkingDir: web };
await build({ ...common, entryPoints: [join(web, 'src/main.tsx')], outfile: join(out, 'app.js'), format: 'esm' });
await build({ ...common, entryPoints: [join(web, 'src/engine/worklet.ts')], outfile: join(out, 'worklet.js'), format: 'iife' });
cpSync(join(web, 'public'), out, { recursive: true });
const swPath = join(out, 'sw.js');
if (existsSync(swPath)) writeFileSync(swPath, readFileSync(swPath, 'utf8').replace('__BUILD__', Date.now().toString(36)));
const pkg = JSON.parse(readFileSync(join(web, 'package.json'), 'utf8'));
writeFileSync(join(out, 'build-info.json'), JSON.stringify({ version: pkg.version, builtAt: new Date().toISOString(), wasm: existsSync(join(out, 'ib_engine.wasm')) }, null, 1));
if (existsSync(join(root, 'tests/e2e/out/report.json')) || existsSync(join(root, 'docs/previews'))) await import('./make_report.mjs');
console.log('dist ready:', out);
