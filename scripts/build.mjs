// Build the web workbench into ../dist (static files, served from 127.0.0.1).
import { build } from '../web/node_modules/esbuild/lib/main.js';
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, 'web');
const out = join(root, 'dist');
const dev = process.argv.includes('--dev');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const pkg = JSON.parse(readFileSync(join(root, 'version.json'), 'utf8'));
const common = { define: { __APP_VERSION__: JSON.stringify(pkg.version) }, bundle: true, minify: !dev, sourcemap: dev ? 'inline' : false, target: ['chrome110', 'edge110', 'firefox115', 'safari16.4'], jsx: 'automatic', jsxImportSource: 'preact', logLevel: 'warning', absWorkingDir: web };
await build({ ...common, entryPoints: [join(web, 'src/main.tsx')], outfile: join(out, 'app.js'), format: 'esm' });
await build({ ...common, entryPoints: [join(web, 'src/engine/worklet.ts')], outfile: join(out, 'worklet.js'), format: 'iife' });
await build({ ...common, entryPoints: [join(web, 'src/engine/analysis.worker.ts')], outfile: join(out, 'analysis-worker.js'), format: 'esm' });
// Optional ML worker (transformers.js); its ONNX runtime wasm is fetched on first use with the model.
await build({ ...common, entryPoints: [join(web, 'src/engine/ml.worker.ts')], outfile: join(out, 'ml-worker.js'), format: 'esm', platform: 'browser', external: ['onnxruntime-node', 'sharp', 'fs', 'path', 'url'] });
// onnxruntime-web single-threaded SIMD runtime (MIT) for Silero VAD; loaded only by the analysis worker.
const ortDist = join(web, 'node_modules/onnxruntime-web/dist');
mkdirSync(join(out, 'ort'), { recursive: true });
for (const f of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) cpSync(join(ortDist, f), join(out, 'ort', f));
// The ONNX runtime that transformers.js itself uses (its own pinned onnxruntime-web build, MIT): shipped with the
// app so speech recognition and translation work offline (the library would load it from a CDN otherwise).
const tfOrt = join(web, 'node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist');
const tfOrtDir = existsSync(tfOrt) ? tfOrt : ortDist;
mkdirSync(join(out, 'ort-ml'), { recursive: true });
for (const f of readdirSync(tfOrtDir).filter(f => /^ort-wasm-simd-threaded(\.asyncify)?\.(mjs|wasm)$/.test(f))) cpSync(join(tfOrtDir, f), join(out, 'ort-ml', f));
cpSync(join(web, 'public'), out, { recursive: true });
const swPath = join(out, 'sw.js');
if (existsSync(swPath)) writeFileSync(swPath, readFileSync(swPath, 'utf8').replace('__BUILD__', Date.now().toString(36)));
writeFileSync(join(out, 'build-info.json'), JSON.stringify({ version: pkg.version, builtAt: new Date().toISOString(), wasm: existsSync(join(out, 'ib_engine.wasm')) }, null, 1));
if (existsSync(join(root, 'tests/e2e/out/report.json')) || existsSync(join(root, 'docs/previews'))) await import('./make_report.mjs');
console.log('dist ready:', out);
