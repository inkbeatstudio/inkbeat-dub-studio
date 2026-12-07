// Generates dist/report.html: test results, capability matrix, screenshots.
// Run after tests: node scripts/make_report.mjs
import { build } from '../web/node_modules/esbuild/lib/main.js';
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const tmp = join(tmpdir(), `inkbeat-cap-${Date.now()}.mjs`);
await build({ entryPoints: [join(root, 'web/src/app/capabilities.ts')], outfile: tmp, bundle: true, format: 'esm', platform: 'node', logLevel: 'error' });
const { CAPABILITIES } = await import(pathToFileURL(tmp).href);

const e2ePath = join(root, 'tests/e2e/out/report.json');
const e2e = existsSync(e2ePath) ? JSON.parse(readFileSync(e2ePath, 'utf8')) : null;
const logPath = join(root, 'tests/logs/run_tests.log');
const log = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
const nativeLine = (log.match(/\d+% tests passed.*$/m) || ['native: not run'])[0];
const vitestLine = (log.match(/Tests\s+\d+ passed.*$/m) || ['vitest: not run'])[0];

mkdirSync(join(dist, 'previews'), { recursive: true });
const shots = existsSync(join(root, 'docs/previews')) ? readdirSync(join(root, 'docs/previews')).filter(f => f.endsWith('.png')).sort() : [];
for (const f of shots) copyFileSync(join(root, 'docs/previews', f), join(dist, 'previews', f));

const badge = s => ({ real: '#62b88a', partial: '#d6a36c', native: '#6c9bd6', demo: '#e2b35c', unavailable: '#d75b60' }[s] || '#9ca5b1');
const html = `<!doctype html><html lang="uk"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>INKBEAT DUB STUDIO — звіт</title>
<style>body{background:#101216;color:#f1f3f5;font:14px/1.45 system-ui,sans-serif;margin:0;padding:24px;max-width:1200px;margin:auto}a{color:#d6a36c}h1 b{color:#d6a36c}
section{background:#191d23;border:1px solid #303640;border-radius:10px;padding:16px;margin:14px 0}table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #262b33;padding:5px;text-align:left;vertical-align:top}
.b{font-size:11px;font-weight:700;border:1px solid;border-radius:99px;padding:1px 7px;white-space:nowrap}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px}.g img{width:100%;border:1px solid #303640;border-radius:6px}
.pass{color:#62b88a}.fail{color:#d75b60}.muted{color:#9ca5b1}code{background:#232830;padding:1px 5px;border-radius:4px}</style>
<h1>INKBEAT <b>DUB STUDIO</b> — звіт Workbench</h1>
<p><a href="index.html">▶ Відкрити застосунок</a> · <a href="index.html?demo=1">▶ Демо-проєкт</a> · Згенеровано ${esc(new Date().toISOString())}</p>
<section><h2>Тести (фактичні результати)</h2>
<ul><li>Native C++ (CTest): <code>${esc(nativeLine)}</code></li><li>Web unit (vitest): <code>${esc(vitestLine)}</code></li>
<li>Browser E2E: ${e2e ? `<b class="${e2e.failed ? 'fail' : 'pass'}">${e2e.passed} passed, ${e2e.failed} failed</b> — ${esc(e2e.browser)}, ${esc(e2e.when)}` : 'not run'}</li></ul>
${e2e ? `<table><tr><th>E2E крок</th><th>Статус</th><th>Деталі</th></tr>${e2e.results.map(r => `<tr><td>${esc(r.name)}</td><td class="${r.status}">${r.status.toUpperCase()}</td><td class="muted">${esc(r.detail)}</td></tr>`).join('')}</table>` : ''}
<p class="muted">Мікрофон у E2E — фейковий пристрій Chrome (simulated input). Вимірювання стосуються середовища тестування, не телефона. Повний звіт: planning/TEST_REPORT.md.</p></section>
<section><h2>Матриця можливостей</h2><table><tr><th>Область</th><th>Функція</th><th>Статус</th><th>Примітки</th></tr>
${CAPABILITIES.map(c => `<tr><td>${esc(c.area)}</td><td>${esc(c.feature)}</td><td><span class="b" style="color:${badge(c.status)}">${esc(c.status.toUpperCase())}</span></td><td class="muted">${esc(c.note)}</td></tr>`).join('')}</table></section>
<section><h2>Знімки екрана</h2><div class="g">${shots.map(f => `<figure><a href="previews/${f}"><img src="previews/${f}" alt="${esc(f)}" loading="lazy"></a><figcaption class="muted">${esc(f)}</figcaption></figure>`).join('')}</div></section>
</html>`;
writeFileSync(join(dist, 'report.html'), html);
console.log(`report: ${join(dist, 'report.html')} (${shots.length} screenshots)`);
