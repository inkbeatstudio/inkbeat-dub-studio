// Project archive (.inkbeat.zip) and offline actor package.
// Manifest records schema version, file list, sizes and CRC32 for integrity.
import { Project, migrateProject, byId, cueText } from './model';
import { createZip, readZip, crc32, ZipEntryIn } from './zip';
import { toSRT, toCSV } from './subtitles';
import { subtitlesFromCues } from './edit';
import { samplesToTimecode, FPS } from './time';
import { actorScriptHtml, ScriptLabels, EN_LABELS } from './actorscript';

export const ARCHIVE_FORMAT = 'inkbeat-project';
export const ARCHIVE_VERSION = 1;

export interface ArchiveManifest {
  format: string; version: number; schema: number; app: string; createdAt: string; projectId: string; name: string;
  files: { path: string; size: number; crc32: number; mediaId?: string }[];
}

const safeName = (s: string) => s.replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 80) || 'file';
export const mediaPath = (id: string, name: string) => `media/${id}/${safeName(name)}`;

export function buildArchive(p: Project, media: Map<string, Uint8Array>, extra: ZipEntryIn[] = []): Uint8Array {
  const entries: ZipEntryIn[] = [];
  const files: ArchiveManifest['files'] = [];
  const projectJson = new TextEncoder().encode(JSON.stringify(p, null, 1));
  entries.push({ name: 'project.json', data: projectJson });
  files.push({ path: 'project.json', size: projectJson.length, crc32: crc32(projectJson) });
  for (const m of p.media) {
    const data = media.get(m.id);
    if (!data) continue; // missing media are recorded as absent; relink later
    const path = mediaPath(m.id, m.name);
    entries.push({ name: path, data });
    files.push({ path, size: data.length, crc32: crc32(data), mediaId: m.id });
  }
  for (const e of extra) entries.push(e);
  const manifest: ArchiveManifest = { format: ARCHIVE_FORMAT, version: ARCHIVE_VERSION, schema: p.schema, app: 'INKBEAT DUB STUDIO web workbench', createdAt: new Date().toISOString(), projectId: p.id, name: p.name, files };
  entries.unshift({ name: 'manifest.json', data: JSON.stringify(manifest, null, 1) });
  return createZip(entries);
}

export interface ParsedArchive { project: Project; media: Map<string, Uint8Array>; missing: string[]; manifest: ArchiveManifest }

export async function parseArchive(zip: Uint8Array): Promise<ParsedArchive> {
  const files = await readZip(zip);
  const mf = files.get('manifest.json');
  if (!mf) throw new Error('Not an INKBEAT archive (manifest.json missing)');
  const manifest = JSON.parse(new TextDecoder().decode(mf)) as ArchiveManifest;
  if (manifest.format !== ARCHIVE_FORMAT) throw new Error('Unknown archive format');
  if (manifest.version > ARCHIVE_VERSION) throw new Error('Archive was created by a newer version');
  for (const f of manifest.files) {
    const d = files.get(f.path);
    if (!d) continue;
    if (d.length !== f.size || crc32(d) !== f.crc32) throw new Error(`Integrity check failed: ${f.path}`);
  }
  const pj = files.get('project.json');
  if (!pj) throw new Error('project.json missing');
  const project = migrateProject(JSON.parse(new TextDecoder().decode(pj)));
  const media = new Map<string, Uint8Array>();
  const missing: string[] = [];
  for (const m of project.media) {
    const d = files.get(mediaPath(m.id, m.name));
    if (d) media.set(m.id, d); else missing.push(m.id);
  }
  return { project, media, missing, manifest };
}

/** Offline actor package: script, cue sheet, subtitles, optional reference media. */
export function buildActorPackage(p: Project, characterId: string | undefined, refMedia: Map<string, Uint8Array>, labels: ScriptLabels = EN_LABELS, lang = 'en'): Uint8Array {
  const f = FPS[p.fps];
  const ch = byId(p.characters, characterId);
  const cues = p.cues.filter(c => !characterId || c.characterId === characterId);
  const rows: unknown[][] = [['cue_id', 'number', 'timecode_in', 'timecode_out', 'character', 'line', 'original', 'emotion', 'notes', 'status']];
  for (const c of cues) rows.push([c.id, c.number, samplesToTimecode(c.start, p.sampleRate, f), samplesToTimecode(c.end, p.sampleRate, f), byId(p.characters, c.characterId)?.name ?? '', cueText(c), c.original, c.emotion, c.notes, c.status]);
  const script = cues.map(c => `#${String(c.number).padStart(3, '0')}  ${samplesToTimecode(c.start, p.sampleRate, f)}  ${byId(p.characters, c.characterId)?.name ?? '—'}\n${cueText(c)}${c.emotion ? `\n(${c.emotion})` : ''}${c.notes ? `\nNote: ${c.notes}` : ''}\n`).join('\n');
  const sub = { ...p, cues };
  const entries: ZipEntryIn[] = [
    { name: 'README.txt', data: `INKBEAT actor package\nProject: ${p.name}\nCharacter: ${ch?.name ?? 'all'}\nCues: ${cues.length}\nscript.html opens in any browser; print it or save it as PDF.\nRecord each cue as a separate WAV named <number>_<cue_id>.wav (48 kHz, 24-bit) and return the folder as a ZIP.\nStable cue IDs allow re-import into the project.\n` },
    { name: 'cues.csv', data: toCSV(rows) },
    { name: 'script.txt', data: script },
    { name: 'script.html', data: actorScriptHtml(p, characterId, labels, lang) },
    { name: 'cues.srt', data: toSRT(subtitlesFromCues(sub as Project), p.sampleRate, true) },
    { name: 'package.json', data: JSON.stringify({ format: 'inkbeat-actor-package', version: 1, projectId: p.id, characterId, cueIds: cues.map(c => c.id), sampleRate: p.sampleRate, fps: p.fps }) },
  ];
  for (const [id, data] of refMedia) { const m = byId(p.media, id); if (m) entries.push({ name: `reference/${safeName(m.name)}`, data }); }
  return createZip(entries);
}

/** Match returned actor takes "<number>_<cueId>.wav" to cues by stable ID. */
export function matchReturnedTakes(p: Project, names: string[]): { name: string; cueId?: string }[] {
  return names.map(n => {
    const base = n.split('/').pop() ?? n;
    const cue = p.cues.find(c => base.includes(c.id)) ?? p.cues.find(c => base.startsWith(String(c.number).padStart(3, '0') + '_'));
    return { name: n, cueId: cue?.id };
  });
}
