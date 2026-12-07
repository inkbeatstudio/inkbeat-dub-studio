// Dev server: esbuild watch (rebuilds dist on change) + static server on 127.0.0.1.
// Reload the browser tab after edits (no HMR).
import { context } from '../web/node_modules/esbuild/lib/main.js';
import { cpSync, watch } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, 'web'), out = join(root, 'dist');
const port = process.argv[2] || '8765';
await import('./build.mjs');  // full build first (copies public/, wasm)
const common = { bundle: true, sourcemap: 'inline', jsx: 'automatic', jsxImportSource: 'preact', absWorkingDir: web, logLevel: 'info' };
const a = await context({ ...common, entryPoints: [join(web, 'src/main.tsx')], outfile: join(out, 'app.js'), format: 'esm' });
const b = await context({ ...common, entryPoints: [join(web, 'src/engine/worklet.ts')], outfile: join(out, 'worklet.js'), format: 'iife' });
await a.watch(); await b.watch();
watch(join(web, 'public'), { recursive: true }, () => { try { cpSync(join(web, 'public'), out, { recursive: true }); } catch { /* transient */ } });
spawn(process.execPath, [join(root, 'scripts/serve.mjs'), port], { stdio: 'inherit' });
