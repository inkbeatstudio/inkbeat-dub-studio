// Downloads the models that ship inside the desktop installers (bundle: true in web/src/core/model-files.json)
// into desktop/bundled-models/hf/<repo>/resolve/main/<file>, the layout the app's model server reads.
// Writes MANIFEST.json (size + SHA-256 of every file) and THIRD_PARTY_MODELS.txt (licenses, sources).
// Usage: node scripts/fetch_models.mjs [outDir]
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const out = resolve(process.argv[2] || 'desktop/bundled-models');
const { modules } = JSON.parse(readFileSync('web/src/core/model-files.json', 'utf8'));
const bundled = modules.filter(m => m.bundle);

const sha256 = (file) => new Promise((res, rej) => { const h = createHash('sha256'); createReadStream(file).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });

async function download(url, dest) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const r = await fetch(url, { redirect: 'follow' });
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
      mkdirSync(dirname(dest), { recursive: true });
      await pipeline(Readable.fromWeb(r.body), createWriteStream(dest + '.part'));
      const expected = Number(r.headers.get('content-length')) || 0;
      const got = statSync(dest + '.part').size;
      if (expected && got !== expected) throw new Error(`size ${got} != ${expected}`);
      if (!got) throw new Error('empty file');
      renameSync(dest + '.part', dest);
      return;
    } catch (e) {
      console.warn(`  ${url}: attempt ${attempt} failed: ${e.message}`);
      if (attempt === 4) throw e;
      await new Promise(r => setTimeout(r, 3000 * attempt));
    }
  }
}

const manifest = { generated: new Date().toISOString(), files: [] };
let total = 0;
for (const m of bundled) {
  console.log(`${m.id} (${m.repo})`);
  for (const f of m.files) {
    const rel = `${m.repo}/resolve/main/${f}`;
    const dest = join(out, 'hf', ...rel.split('/'));
    if (!existsSync(dest) || statSync(dest).size === 0) await download(`https://huggingface.co/${rel}`, dest);
    const size = statSync(dest).size; total += size;
    manifest.files.push({ module: m.id, path: rel, size, sha256: await sha256(dest) });
    console.log(`  ${f}  ${(size / 1048576).toFixed(1)} MB`);
  }
}
writeFileSync(join(out, 'MANIFEST.json'), JSON.stringify(manifest, null, 2));
writeFileSync(join(out, 'THIRD_PARTY_MODELS.txt'), [
  'Models shipped with INKBEAT DUB STUDIO (unmodified ONNX exports from the Hugging Face hub).', '',
  ...bundled.map(m => `${m.id}\n  files: https://huggingface.co/${m.repo}\n  original model: ${m.source}\n  license: ${m.license}\n`),
  'Apache License 2.0: https://www.apache.org/licenses/LICENSE-2.0', '',
  'Not shipped (downloaded by the app from the hub at first start):',
  ...modules.filter(m => !m.bundle).map(m => `  ${m.id} — ${m.license}`), '',
].join('\n'));
console.log(`bundled models: ${bundled.length} modules, ${manifest.files.length} files, ${(total / 1048576).toFixed(0)} MB`);
