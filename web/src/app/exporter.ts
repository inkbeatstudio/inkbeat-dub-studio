// Export actions: WAV/BWF mix, stems, selection, subtitles, cue sheets,
// REAPER package, project archive, actor package. Every audio file is decoded
// back and checked before success is reported.
import { store, runtime, toast, getDb } from './store';
import { normaliseInPlace } from '../core/loudness';
import { LOUDNESS_PROFILES } from '../core/qc';
import { renderProject, encodeVerified, RenderResult } from '../engine/render';
import { Project, byId, projectEnd } from '../core/model';
import { toSRT, toVTT, toASS, toCSV } from '../core/subtitles';
import { subtitlesFromCues } from '../core/edit';
import { createZip, ZipEntryIn } from '../core/zip';
import { toRPP, mediaFileName } from '../core/rpp';
import { buildArchive, buildActorPackage } from '../core/archive';
import { actorScriptHtml, ScriptLabels, EN_LABELS } from '../core/actorscript';
import { t as tr } from '../ui/i18n';
import { encodeWav, WavFormat } from '../core/wav';
import { downloadBytes } from './media';
import { samplesToTimecode, FPS } from '../core/time';
import type { Analysis } from '../engine/wasm';

export interface LoudnessReport { profile: string; target: number; before: number; after: number; truePeakDb: number; gainDb: number; limited: boolean }
export interface ExportReport { files: { name: string; size: number; checks: string[]; verified: boolean }[]; analysis?: Analysis; renderMs?: number; realtimeFactor?: number; loudness?: LoudnessReport }

const slug = (s: string) => s.replace(/[^\p{L}\p{N}_ -]/gu, '_').replace(/\s+/g, '_').slice(0, 60) || 'project';

export function exportRange(p: Project, which: 'project' | 'cue' | 'loop', cueId?: string): [number, number] {
  if (which === 'cue' && cueId) { const c = byId(p.cues, cueId); if (c) return [c.start, c.end]; }
  return [0, Math.max(projectEnd(p), p.sampleRate)];
}

export async function exportAudio(opts: { range: [number, number]; format: WavFormat; stems: boolean; mix: boolean; download?: boolean }): Promise<ExportReport> {
  const p = store.state.project; const w = runtime.wasm;
  if (!p || !w) throw new Error('No project');
  const [start, end] = opts.range;
  const report: ExportReport = { files: [] };
  const entries: ZipEntryIn[] = [];
  const base = slug(p.name);
  const prof = LOUDNESS_PROFILES.find(x => x.id === p.settings.loudnessProfile) ?? LOUDNESS_PROFILES[0];
  const normalise = p.settings.normalizeExport !== false;
  const run = (name: string, soloTrackId?: string): RenderResult => {
    store.set({ busy: `Rendering ${name}…` });
    const r = renderProject(w, p, id => runtime.pcm.get(id), start, end, { soloTrackId });
    // The full mix is brought to the delivery loudness (stems keep their relative levels untouched).
    if (normalise && !soloTrackId) {
      const n = normaliseInPlace(r.channels as [Float32Array, Float32Array], p.sampleRate, prof.targetLufs, prof.maxTruePeak);
      report.loudness = { profile: prof.name, target: prof.targetLufs, ...n };
      r.analysis = w.analyze(r.channels, p.sampleRate);
    }
    const f = encodeVerified(r.channels, p.sampleRate, opts.format, start, `${p.name} — ${name}`);
    const expected = end - start;
    const durationOk = f.frames === expected;
    f.checks.push(durationOk ? `duration matches timeline (${expected} samples)` : `duration ${f.frames} != timeline ${expected}`);
    const fname = `${base}_${slug(name)}.wav`;
    entries.push({ name: fname, data: f.bytes });
    report.files.push({ name: fname, size: f.bytes.length, checks: f.checks, verified: f.verified && durationOk });
    return r;
  };
  try {
    if (opts.mix) {
      const r = run('mix');
      report.analysis = r.analysis; report.renderMs = r.ms;
      report.realtimeFactor = ((end - start) / p.sampleRate) / (r.ms / 1000);
    }
    if (opts.stems) for (const t of p.tracks) if (p.clips.some(c => c.trackId === t.id)) run(`stem_${t.name}`, t.id);
  } finally { store.set({ busy: undefined }); }
  if (opts.download !== false) {
    if (entries.length === 1) downloadBytes(entries[0].data as Uint8Array, entries[0].name, 'audio/wav');
    else if (entries.length) downloadBytes(createZip(entries), `${base}_audio.zip`, 'application/zip');
  }
  return report;
}

export function exportSubtitles(fmt: 'srt' | 'vtt' | 'ass', source: 'subtitles' | 'cues', field: 'best' | 'original' | 'translation' | 'adapted' | 'approved' = 'best') {
  const p = store.state.project; if (!p) return;
  const subs = source === 'subtitles' ? p.subtitles : subtitlesFromCues(p, field);
  if (!subs.length) { toast('Nothing to export', 'warn'); return; }
  const v = byId(p.media, p.video?.mediaId);
  const text = fmt === 'srt' ? toSRT(subs, p.sampleRate) : fmt === 'vtt' ? toVTT(subs, p.sampleRate) : toASS(subs, p.sampleRate, p.name, undefined, v?.width || 1920, v?.height || 1080);
  downloadBytes(text, `${slug(p.name)}_${source}${field !== 'best' ? '_' + field : ''}.${fmt}`, 'text/plain;charset=utf-8');
  return text;
}

export function exportCueSheet() {
  const p = store.state.project; if (!p) return;
  const f = FPS[p.fps];
  const rows: unknown[][] = [['cue_id', 'number', 'tc_in', 'tc_out', 'start_samples', 'end_samples', 'character', 'actor', 'original', 'translation', 'adapted', 'approved', 'emotion', 'notes', 'status', 'takes', 'selected_take']];
  for (const c of p.cues) {
    const ch = byId(p.characters, c.characterId);
    rows.push([c.id, c.number, samplesToTimecode(c.start, p.sampleRate, f), samplesToTimecode(c.end, p.sampleRate, f), c.start, c.end, ch?.name ?? '', ch?.actor ?? '', c.original, c.translation, c.adapted, c.approved, c.emotion, c.notes, c.status, p.takes.filter(t => t.cueId === c.id).length, byId(p.takes, c.selectedTakeId)?.number ?? '']);
  }
  downloadBytes('﻿' + toCSV(rows), `${slug(p.name)}_cues.csv`, 'text/csv;charset=utf-8');
  downloadBytes(JSON.stringify({ schema: p.schema, project: p.name, sampleRate: p.sampleRate, fps: p.fps, cues: p.cues, characters: p.characters }, null, 1), `${slug(p.name)}_cues.json`, 'application/json');
}

/** REAPER package: .RPP + WAV for each referenced media (decoded PCM). */
export async function exportReaper(): Promise<ExportReport> {
  const p = store.state.project; if (!p) throw new Error('No project');
  const entries: ZipEntryIn[] = [{ name: `${slug(p.name)}.RPP`, data: toRPP(p) }];
  const report: ExportReport = { files: [] };
  const used = new Set(p.clips.map(c => c.mediaId));
  for (const id of used) {
    const pcm = runtime.pcm.get(id);
    if (!pcm) { report.files.push({ name: mediaFileName(p, id), size: 0, checks: ['media PCM not loaded — skipped'], verified: false }); continue; }
    const f = encodeVerified(pcm, p.sampleRate, 'pcm24');
    entries.push({ name: mediaFileName(p, id), data: f.bytes });
    report.files.push({ name: mediaFileName(p, id), size: f.bytes.length, checks: f.checks, verified: f.verified });
  }
  entries.push({ name: 'COMPATIBILITY.txt', data: 'Generated by INKBEAT DUB STUDIO.\nIncluded: tracks, names, colours, volume/pan, mute/solo, phase, items with position/length/source offset, item gain, fades, mute, markers (cues as regions).\nNot included: INKBEAT FX chains (render processed stems via Export > Stems), automation, takes beyond the selected comp (other takes are muted items).\nNot yet opened in REAPER by the developer — please report issues.\n' });
  downloadBytes(createZip(entries), `${slug(p.name)}_reaper.zip`, 'application/zip');
  return report;
}

export async function exportArchive() {
  const p = store.state.project; const db = getDb();
  if (!p || !db) return;
  store.set({ busy: 'Building archive…' });
  try {
    const media = new Map<string, Uint8Array>();
    for (const m of p.media) { const b = await db.getMedia(m.id); if (b) media.set(m.id, new Uint8Array(await b.arrayBuffer())); }
    const z = buildArchive(p, media);
    downloadBytes(z, `${slug(p.name)}.inkbeat.zip`, 'application/zip');
    toast(`Archive exported (${(z.length / 1e6).toFixed(1)} MB, ${media.size}/${p.media.length} media)`, 'ok');
  } finally { store.set({ busy: undefined }); }
}

export async function exportActor(characterId?: string, includeTakes = false) {
  const p = store.state.project; const db = getDb();
  if (!p || !db) return;
  const ref = new Map<string, Uint8Array>();
  if (includeTakes) {
    const ids = new Set(p.takes.filter(t => !characterId || byId(p.cues, t.cueId)?.characterId === characterId).map(t => t.mediaId));
    for (const id of ids) { const b = await db.getMedia(id); if (b) ref.set(id, new Uint8Array(await b.arrayBuffer())); }
  }
  const z = buildActorPackage(p, characterId, ref, scriptLabels(), store.state.lang === 'en' ? 'en' : 'uk');
  downloadBytes(z, `${slug(p.name)}_${slug(byId(p.characters, characterId)?.name ?? 'all')}_actor.zip`, 'application/zip');
}

function scriptLabels(): ScriptLabels {
  const o: any = {}; for (const [k, v] of Object.entries(EN_LABELS)) o[k] = tr(v); return o as ScriptLabels;
}

/** Actor script as PDF: the desktop app writes a real PDF; browsers and Android open the print dialog ("Save as PDF"). */
export async function exportActorPdf(characterId?: string): Promise<'pdf' | 'print' | undefined> {
  const p = store.state.project; if (!p) return;
  const html = actorScriptHtml(p, characterId, scriptLabels(), store.state.lang === 'en' ? 'en' : 'uk');
  const name = `${slug(p.name)}_${slug(byId(p.characters, characterId)?.name ?? 'all')}_script`;
  const d = (globalThis as any).inkbeatDesktop;
  if (d?.printPdf) {
    const bytes: Uint8Array | null = await d.printPdf(html);
    if (bytes) { downloadBytes(new Uint8Array(bytes), name + '.pdf', 'application/pdf'); toast(tr('Script saved as PDF'), 'ok'); return 'pdf'; }
  }
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  f.setAttribute('data-testid', 'print-frame');
  f.srcdoc = html;
  document.body.appendChild(f);
  await new Promise<void>(r => { f.onload = () => r(); });
  if (!(globalThis as any).__inkbeatNoPrint) { f.contentWindow?.focus(); f.contentWindow?.print(); }
  setTimeout(() => f.remove(), 60000);
  return 'print';
}

/** Render selected take clip through its track FX into a new processed media (non-destructive). */
export function wavBytes(chs: Float32Array[], rate: number) { return encodeWav(chs, rate, 'pcm24'); }
