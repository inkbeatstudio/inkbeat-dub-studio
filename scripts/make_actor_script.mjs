// Builds a real actor script (the same code the app uses) for a small Ukrainian demo project.
// Usage: node scripts/make_actor_script.mjs out.html
import { build } from '../web/node_modules/esbuild/lib/main.js';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const out = process.argv[2] || 'actor_script.html';
const dir = mkdtempSync(join(tmpdir(), 'ib-script-'));
const entry = join(dir, 'entry.ts');
const src = resolve('web/src/core');
writeFileSync(entry, `
import { createProject } from ${JSON.stringify(src + '/model')};
import * as E from ${JSON.stringify(src + '/edit')};
import { actorScriptHtml } from ${JSON.stringify(src + '/actorscript')};
export function make() {
  const p = createProject('Епізод 01');
  const aki = E.addCharacter(p, 'Акі'); const mei = E.addCharacter(p, 'Мей');
  E.addCue(p, 0, 96000, { original: 'We can still change everything.', translation: 'Ми ще можемо все змінити.', characterId: aki.id });
  E.addCue(p, 144000, 240000, { original: 'Wait, I am coming with you.', translation: 'Зачекай, я йду з тобою.', characterId: mei.id, notes: 'Пошепки' });
  return actorScriptHtml(p, mei.id, undefined, 'uk');
}`);
const bundle = join(dir, 'bundle.mjs');
await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: bundle, logLevel: 'error' });
const { make } = await import(pathToFileURL(bundle).href);
writeFileSync(out, make());
console.log('written', out);
