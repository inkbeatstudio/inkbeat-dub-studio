// Macro execution: per target clip, chain all audio steps in memory, store one
// processed media per clip, then apply every project change in a single edit
// (one undo step). Audio steps run in the shared C++ engine (wasm).
import { store, runtime, edit, saveNow, getDb, computePeaks } from './store';
import { Macro, planMacro } from '../core/macros';
import { byId, uid, MediaAsset } from '../core/model';
import { encodeWav } from '../core/wav';
import { msToSamples } from '../core/time';
import { applyPreset, FX_PRESETS } from '../engine/fxparams';
import { runQc } from '../core/qc';
import { fitRatio, originalReference } from './process';
import * as E from '../core/edit';

export interface MacroRunReport { processed: number; skipped: string[]; gainChanges: number; presets: number; qcIssues?: number; ms: number; log: string[] }

export async function runMacro(m: Macro, onProgress?: (s: string) => void): Promise<MacroRunReport> {
  const p = store.state.project; const w = runtime.wasm; const db = getDb();
  if (!p || !w || !db) throw new Error('No project');
  const plan = planMacro(p, m, store.state.sel);
  if (plan.errors.length) throw new Error(plan.errors.join('; '));
  const t0 = performance.now();
  const rep: MacroRunReport = { processed: 0, skipped: [], gainChanges: 0, presets: 0, ms: 0, log: [] };
  const newMedia: { clipId: string; asset: MediaAsset }[] = [];
  const gains = new Map<string, number>();
  const presetTracks = new Map<string, string>();
  for (const [i, tg] of plan.targets.entries()) {
    if (tg.issues.includes('track locked') || tg.issues.includes('media missing')) { rep.skipped.push(`${tg.name}: ${tg.issues.join(', ')}`); continue; }
    const clip = byId(p.clips, tg.clipId)!;
    const pcm = runtime.pcm.get(clip.mediaId);
    if (!pcm) { rep.skipped.push(`${tg.name}: audio not loaded`); continue; }
    onProgress?.(`${i + 1}/${plan.targets.length} ${tg.name}`);
    let chs: Float32Array[] = pcm.map(ch => ch.slice(clip.srcOffset, clip.srcOffset + clip.length));
    let changedAudio = false;
    for (const s of m.steps) {
      if (s.type === 'dehum') { chs = chs.map(ch => w.dehum(ch, p.sampleRate, s.f0, 8, 30).out); changedAudio = true; rep.log.push(`${tg.name}: dehum ${s.f0} Hz`); }
      else if (s.type === 'declick') { let n = 0; chs = chs.map(ch => { const r = w.declick(ch, s.threshold, 64); n += r.clicks; return r.out; }); changedAudio = true; rep.log.push(`${tg.name}: declick ${n} clicks`); }
      else if (s.type === 'denoise') {
        const nl = Math.min(chs[0].length, msToSamples(s.noiseMs, p.sampleRate));
        try { chs = chs.map(ch => w.denoise(ch, 0, nl, s.reductionDb, 1.5)); changedAudio = true; rep.log.push(`${tg.name}: denoise`); }
        catch (e) { rep.log.push(`${tg.name}: denoise skipped (${(e as Error).message})`); }
      }
      else if (s.type === 'fit-to-cue') {
        const f = fitRatio(p, clip.id);
        if (!f) rep.log.push(`${tg.name}: not a take, fit skipped`);
        else if (f.ratio < 0.75 || f.ratio > 1.33) rep.log.push(`${tg.name}: ratio ×${f.ratio.toFixed(2)} outside 0.75–1.33, skipped`);
        else { chs = chs.map(ch => w.timeStretch(ch, Math.round(ch.length * f.ratio))); changedAudio = true; rep.log.push(`${tg.name}: stretched ×${f.ratio.toFixed(3)}`); }
      }
      else if (s.type === 'dereverb') {
        try { chs = chs.map(ch => w.dereverb(ch, p.sampleRate, s.rt60, s.reductionDb)); changedAudio = true; rep.log.push(`${tg.name}: dereverb RT60 ${s.rt60}`); }
        catch (e) { rep.log.push(`${tg.name}: dereverb skipped (${(e as Error).message})`); }
      }
      else if (s.type === 'match-eq') {
        const ref = originalReference(p, clip.id);
        if (!ref) rep.log.push(`${tg.name}: no Original reference, match EQ skipped`);
        else { try { chs = chs.map(ch => w.matchEq(ch, ref, p.sampleRate, 12).out); changedAudio = true; rep.log.push(`${tg.name}: match EQ`); } catch (e) { rep.log.push(`${tg.name}: match EQ skipped (${(e as Error).message})`); } }
      }
      else if (s.type === 'normalize') {
        const a = w.analyze(chs, p.sampleRate);
        if (a.peakDb > -150) { gains.set(clip.id, s.peakDb - a.peakDb); rep.log.push(`${tg.name}: gain ${(s.peakDb - a.peakDb).toFixed(2)} dB`); }
      }
      else if (s.type === 'preset') presetTracks.set(clip.trackId, s.presetId);
    }
    if (changedAudio) {
      const bytes = encodeWav(chs, p.sampleRate, 'float32', { description: `Macro ${m.name}` });
      const src = byId(p.media, clip.mediaId);
      const asset: MediaAsset = { id: uid(), name: `${(src?.name ?? 'clip').replace(/\.[^.]+$/, '')}_macro.wav`, kind: 'audio', mime: 'audio/wav', size: bytes.length, sampleRate: p.sampleRate, channels: chs.length, frames: chs[0].length, durationSec: chs[0].length / p.sampleRate, source: 'process', parentId: clip.mediaId, createdAt: new Date().toISOString(), note: `Macro “${m.name}”: ${m.steps.map(s => s.type).join(' → ')}` };
      await db.putMedia(asset.id, new Blob([bytes as BlobPart], { type: 'audio/wav' }));
      runtime.setPcm(asset.id, chs); computePeaks(asset.id, chs);
      newMedia.push({ clipId: clip.id, asset });
    }
  }
  edit(`Macro: ${m.name}`, d => {
    for (const { clipId, asset } of newMedia) {
      E.addMedia(d, asset);
      const c = byId(d.clips, clipId)!;
      c.mediaId = asset.id; c.srcOffset = 0; c.length = asset.frames;
      c.fadeIn = Math.min(c.fadeIn, c.length); c.fadeOut = Math.min(c.fadeOut, c.length);
      for (const tk of d.takes) if (tk.clipId === c.id) tk.mediaId = asset.id;
    }
    for (const [cid, g] of gains) E.setClipProps(d, cid, { gainDb: g });
    for (const [tid, pid] of presetTracks) { const t = byId(d.tracks, tid); const pr = FX_PRESETS.find(x => x.id === pid); if (t && pr) t.fx = applyPreset(pr); }
  });
  rep.processed = newMedia.length; rep.gainChanges = gains.size; rep.presets = presetTracks.size;
  if (m.steps.some(s => s.type === 'qc')) rep.qcIssues = runQc(store.state.project!).length;
  await saveNow();
  rep.ms = performance.now() - t0;
  return rep;
}
