// Usage: node scripts/set-version.mjs 0.6.0 ["release notes"]
// version.json is the single source of truth; this keeps every package.json in step.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const [v, notes] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(v ?? '')) { console.error('version must look like 1.2.3'); process.exit(1); }
const [maj, min, pat] = v.split('-')[0].split('.').map(Number);
if (min > 99 || pat > 99) { console.error('minor/patch must be <= 99 (Android versionCode = major*10000+minor*100+patch)'); process.exit(1); }
const vj = JSON.parse(readFileSync(join(root, 'version.json'), 'utf8'));
vj.version = v; if (notes) vj.notes = notes;
writeFileSync(join(root, 'version.json'), JSON.stringify(vj, null, 2) + '\n');
for (const p of ['web/package.json', 'desktop/package.json', 'mobile/package.json']) {
  const f = join(root, p); const j = JSON.parse(readFileSync(f, 'utf8')); j.version = v;
  writeFileSync(f, JSON.stringify(j, null, 2) + '\n');
}
console.log(`version ${v} (Android versionCode ${maj * 10000 + min * 100 + pat})`);
