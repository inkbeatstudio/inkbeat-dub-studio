// Every local module the app loads must be packaged (a missing one crashes the installed app at start).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const files = require('../package.json').build.files;

test('every local require of main.js and preload.js is in build.files', () => {
  const seen = new Set();
  const visit = (f) => {
    if (seen.has(f)) return; seen.add(f);
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    for (const m of src.matchAll(/require\(\s*['"]\.\/([^'"]+)['"]\s*\)/g)) visit(m[1].endsWith('.js') ? m[1] : m[1] + '.js');
  };
  visit('main.js'); visit('preload.js');
  for (const f of seen) assert.ok(files.includes(f), `${f} is loaded by the app but missing from build.files`);
});
