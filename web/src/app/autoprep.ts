// Automatic project preparation and automatic take processing.
// Everything here is heuristic (no ML): results are suggestions marked in the
// project (origin 'vad', notes, "Speaker N" characters) and fully editable.
import { store, runtime, edit, getVideoUrl, saveNow, getDb, computePeaks, toast, getMediaBlob, setStep, AnalysisStep, storeMedia } from './store';
import { byId, Project, uid, MediaAsset, ID, ProjectSettings } from '../core/model';
import { mixToMono, firstOnset, VadRegion } from '../core/vad';
import { alignCuesToSpeech, detectSceneCuts } from '../core/autoanalysis';
import { assessTake, bestTake, TakeIssue } from '../core/takeqc';
import { estimateRoom, roomToReverb } from '../core/room';
import { FX } from '../engine/fxparams';
import { encodeWav } from '../core/wav';
import { msToSamples } from '../core/time';
import * as E from '../core/edit';
import type { Analysis } from '../engine/wasm';
import { originalReference } from './process';
import { startAnalysis, AnalysisJob, startSceneScan, startAudioDecode, startSeparation, startSeparationLong } from './analysisClient';
import { DEFAULT_POLICY, ProcessingPolicy } from './device';

export let currentJob: AnalysisJob | null = null;
/** 16 kHz mono of a long film's sound, decoded once during analysis; reused for speech recognition. */
export let longAudio16k: { projectId: string; mediaId: string; x16: Float32Array; offset: number } | null = null;
/** Running scene scan; set .cancelled = true to stop it (Analysis → Cancel / Skip). */
export let sceneScan: SceneSignal | null = null;
export interface SceneSignal { cancelled: boolean; paused?: boolean }
interface Ctl { pause(): void; resume(): void; cancel(): void }
const audioJobs = new Set<Ctl>(), videoJobs = new Set<Ctl>();
export function pauseAuto() { currentJob?.pause(); if (sceneScan) sceneScan.paused = true; [...audioJobs, ...videoJobs].forEach(j => j.pause()); }
export function resumeAuto() { currentJob?.resume(); if (sceneScan) sceneScan.paused = false; [...audioJobs, ...videoJobs].forEach(j => j.resume()); }
export function skipSceneScan() { if (sceneScan) sceneScan.cancelled = true; videoJobs.forEach(j => j.cancel()); }
export function cancelAuto() { cancelRequested = true; currentJob?.cancel(); if (sceneScan) sceneScan.cancelled = true; [...audioJobs, ...videoJobs].forEach(j => j.cancel()); }
async function tracked<T>(set: Set<Ctl>, job: Ctl & { promise: Promise<T> }): Promise<T> { set.add(job); try { return await job.promise; } finally { set.delete(job); } }
let cancelRequested = false;
export let policy: ProcessingPolicy = { ...DEFAULT_POLICY };
export function setPolicy(p: ProcessingPolicy) { policy = p; }

export interface AutoPrepOptions { cues: boolean; align: boolean; speakers: 'auto' | 'off' | number; scenes: boolean }
export const DEFAULT_AUTOPREP: AutoPrepOptions = { cues: true, align: true, speakers: 'auto', scenes: true };

export interface AutoProcessSettings { enabled: boolean; declick: boolean; denoise: boolean; align: boolean; matchEq: boolean; normalize: boolean; duck: boolean; fit: boolean; room: boolean }
export const DEFAULT_AUTOPROCESS: AutoProcessSettings = { enabled: true, declick: true, denoise: true, align: true, matchEq: false, normalize: true, duck: true, fit: true, room: true };
export const autoProcessSettings = (s: ProjectSettings): AutoProcessSettings => ({ ...DEFAULT_AUTOPROCESS, ...(s.autoProcess ?? {}) });

export interface AutoPrepReport {
  ms: number; speechRegions: VadRegion[]; cuesCreated: number; cuesAligned: number;
  speakers: { k: number; silhouette: number; assigned: number }; sceneCuts: number[];
  original?: Analysis; log: string[]; regionSpeaker: number[]; engine?: 'silero' | 'energy';
}

function originalPcm(p: Project): { mono: Float32Array; offset: number } | null {
  const orig = p.clips.find(c => byId(p.tracks, c.trackId)?.kind === 'original');
  const pcm = orig && runtime.pcm.get(orig.mediaId);
  if (!orig || !pcm) return null;
  return { mono: mixToMono(pcm).subarray(orig.srcOffset, orig.srcOffset + orig.length), offset: orig.start };
}


/** Sample the reference video and return scene-cut times (seconds).
 *  Primary mode plays the video muted at up to 16x and grabs tiny frames as it goes: sequential
 *  decoding is many times cheaper than seeking (each seek re-decodes from the previous keyframe),
 *  so a 1-hour film takes ~4 min instead of tens of minutes. If playback stalls (background tab,
 *  autoplay refused) it continues by seeking, with a timeout per seek so it can never hang. */
export async function scanSceneCuts(url: string, duration: number, onProgress?: (f: number, etaSec?: number) => void, signal?: SceneSignal): Promise<number[]> {
  const fps = duration > 300 ? 1 : duration > 60 ? 2 : 4;
  const step = 1 / fps;
  const v = document.createElement('video');
  v.muted = true; v.preload = 'auto'; v.playsInline = true; v.src = url;
  await new Promise<void>((res, rej) => {
    const to = setTimeout(() => rej(new Error('video did not load in 20 s')), 20000);
    v.onloadeddata = () => { clearTimeout(to); res(); };
    v.onerror = () => { clearTimeout(to); rej(new Error('video not decodable')); };
  });
  const c = document.createElement('canvas'); c.width = 8; c.height = 4;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  const sigs: Float32Array[] = [], times: number[] = [];
  const grab = (t: number) => {
    g.drawImage(v, 0, 0, 8, 4);
    const d = g.getImageData(0, 0, 8, 4).data;
    const sg = new Float32Array(96); for (let k = 0, j = 0; k < d.length; k += 4) { sg[j++] = d[k] / 255; sg[j++] = d[k + 1] / 255; sg[j++] = d[k + 2] / 255; }
    sigs.push(sg); times.push(t);
  };
  const t0 = performance.now();
  const report = (t: number) => { const f = Math.min(1, t / duration); const el = (performance.now() - t0) / 1000; onProgress?.(f, f > 0.02 ? el / f - el : undefined); };
  const end = duration - 0.05;
  let last = -Infinity;

  // 1) fast sequential pass
  try {
    v.playbackRate = duration > 300 ? 16 : duration > 60 ? 8 : 4;
    await v.play();
    await new Promise<void>(resolve => {
      let stallSince = performance.now(), lastT = v.currentTime;
      const id = setInterval(() => {
        const t = v.currentTime;
        if (signal?.cancelled || v.ended || t >= end) { clearInterval(id); resolve(); return; }
        if (signal?.paused) { if (!v.paused) v.pause(); stallSince = performance.now(); return; }
        if (v.paused) v.play().catch(() => {});
        if (t > lastT) { stallSince = performance.now(); lastT = t; }
        else if (performance.now() - stallSince > 4000) { clearInterval(id); resolve(); return; }   // stalled → seek mode
        if (t - last >= step * 0.9) { grab(t); last = t; report(t); }
      }, 40);
    });
  } catch { /* autoplay refused → seek mode */ }
  v.pause();

  // 2) seek mode for whatever is left (also the fallback when playback is not allowed)
  for (let t = Math.max(step / 2, last + step); t < end && !signal?.cancelled; t += step) {
    while (signal?.paused && !signal.cancelled) await new Promise(r => setTimeout(r, 200));
    const ok = await new Promise<boolean>(res => {
      const to = setTimeout(() => { v.removeEventListener('seeked', h); res(false); }, 3000);
      const h = () => { clearTimeout(to); v.removeEventListener('seeked', h); res(true); };
      v.addEventListener('seeked', h); v.currentTime = t;
    });
    if (ok) grab(t);
    report(t);
  }
  v.removeAttribute('src'); v.load();
  return detectSceneCuts(sigs, times).map(x => Math.max(0, x - 0.5 / fps));
}

const fmtEta = (s?: number) => s === undefined ? '' : s < 60 ? ` (~${Math.max(1, Math.round(s))} s)` : ` (~${Math.round(s / 60)} min)`;

export async function autoPrepare(opts: AutoPrepOptions = DEFAULT_AUTOPREP, onProgress?: (s: string) => void): Promise<AutoPrepReport> {
  const p = store.state.project; const w = runtime.wasm;
  if (!p || !w) throw new Error('No project');
  const t0 = performance.now();
  const rep: AutoPrepReport = { ms: 0, speechRegions: [], cuesCreated: 0, cuesAligned: 0, speakers: { k: 0, silhouette: 0, assigned: 0 }, sceneCuts: [], log: [], regionSpeaker: [] };
  const r = p.sampleRate;
  const orig = originalPcm(p);
  const vblob = p.video ? await getMediaBlob(p.video.mediaId) : undefined;
  const vm = p.video && byId(p.media, p.video.mediaId);
  const steps: AnalysisStep[] = [{ id: 'import', state: 'done' }];
  if (!orig && vblob) steps.push({ id: 'decode', state: 'wait' });
  steps.push({ id: 'speech', state: 'wait' });
  if (opts.speakers !== 'off') steps.push({ id: 'voices', state: 'wait' });
  if (opts.scenes && vm) steps.push({ id: 'scenes', state: 'wait' });
  steps.push({ id: 'cues', state: 'wait' });
  store.set({ steps });
  type Cluster = { k: number; silhouette: number; labels: number[] };
  let found = null as Cluster | null;
  // Speech/voices (background worker) and scene cuts (video decoder) are independent: run them at the same time.
  const prog: { audio?: string; video?: string } = {};
  const show = () => onProgress?.([prog.audio, prog.video].filter(Boolean).join(' · '));
  const sceneSignal: SceneSignal = { cancelled: false };
  cancelRequested = false;
  const pct = (f: number) => `${Math.round(f * 100)}%`;
  const audioTask = (async () => {
    // Source of speech analysis: the engine's PCM (videos up to 20 min, audio files), otherwise a
    // streaming WebCodecs decode of the video's audio track to 16 kHz (long films, low memory).
    let src: { mono: Float32Array; rate: number; offset: number } | null = orig ? { mono: orig.mono, rate: r, offset: orig.offset } : null;
    if (!src && vblob && p.video) {
      prog.audio = 'Decoding audio'; show();
      try {
        setStep('decode', 'run', 0);
        const x16 = await tracked(audioJobs, startAudioDecode(vblob, (stage, f) => { prog.audio = `${stage} ${pct(f)}`; show(); setStep('decode', 'run', f); }));
        setStep('decode', x16?.length ? 'done' : 'error');
        if (x16?.length) { src = { mono: x16, rate: 16000, offset: p.video.offset }; longAudio16k = { projectId: p.id, mediaId: p.video.mediaId, x16, offset: p.video.offset }; rep.log.push(`Audio decoded from the video file (${(x16.length / 16000 / 60).toFixed(1)} min, streaming)`); }
      } catch (e) { if ((e as Error).name === 'AbortError') throw e; rep.log.push(`Audio decode failed: ${(e as Error).message}`); }
    }
    if (!src) { rep.log.push('No Original track audio — speech/voice analysis skipped'); prog.audio = undefined; show(); setStep('speech', 'skip', undefined, 'no audio'); setStep('voices', 'skip'); return; }
    setStep('speech', 'run', 0);
    prog.audio = 'Analysing original audio'; show();
    await new Promise(res => setTimeout(res, 0));
    rep.original = w.analyze([src.mono], src.rate);
    currentJob = startAnalysis(src.mono, src.rate, { engine: policy.engine, speakers: opts.speakers }, (stage, f) => {
      prog.audio = `${stage} ${pct(f)}`; show();
      if (stage === 'Resampling') setStep('speech', 'run', 0.05 * f);
      else if (stage.startsWith('Speech detection')) setStep('speech', 'run', 0.05 + 0.95 * f);
      else if (stage === 'Voice features') { setStep('speech', 'done'); setStep('voices', 'run', f); }
    });
    try {
      const res = await currentJob.promise;
      const k = r / src.rate;   // analysis rate -> project samples
      rep.speechRegions = res.regions.map(x => ({ ...x, start: Math.round(x.start * k) + src!.offset, end: Math.round(x.end * k) + src!.offset }));
      rep.log.push(`${rep.speechRegions.length} speech regions (${res.engine === 'silero' ? 'Silero VAD v5' : 'energy VAD'}, ${(res.ms / 1000).toFixed(1)} s in background, ${res.workers} parallel worker${res.workers > 1 ? 's' : ''}; ${Object.entries(res.stageMs).map(([n, v]) => `${n} ${(v / 1000).toFixed(1)} s`).join(', ')})`);
      if (res.engineNote) rep.log.push(res.engineNote);
      rep.engine = res.engine;
      if (opts.speakers !== 'off') found = { k: res.k, silhouette: res.silhouette, labels: res.labels };
      setStep('speech', 'done', 1, `${rep.speechRegions.length}`); setStep('voices', 'done', 1, `${res.k}`);
    } catch (e) { sceneSignal.cancelled = true; setStep('speech', 'error'); throw e; }
    finally { currentJob = null; prog.audio = undefined; show(); }
  })();

  let sceneTimes: number[] = [];
  const vmedia = p.video && byId(p.media, p.video.mediaId);
  const vurl = p.video && getVideoUrl(p.video.mediaId);
  const videoTask = (async () => {
    if (!(opts.scenes && vmedia && vurl)) return;
    prog.video = 'Scanning video for scene cuts'; show();
    setStep('scenes', 'run', 0);
    try {
      // Fast path: keyframes only, decoded with WebCodecs in a worker. Null -> this file/browser
      // needs the playback scan (WebM/MKV, no WebCodecs, unsupported codec).
      let fast: number[] | null = null;
      if (vblob) {
        const t1 = performance.now();
        try { fast = await tracked(videoJobs, startSceneScan(vblob, (_s, f) => { prog.video = `Scanning video ${pct(f)}`; show(); setStep('scenes', 'run', f); })); }
        catch (e) { if ((e as Error).name === 'AbortError') { rep.log.push('Scene scan stopped'); return; } rep.log.push(`Keyframe scan failed (${(e as Error).message}); playback scan used`); }
        if (fast) rep.log.push(`${fast.length} scene cuts (keyframe scan, ${((performance.now() - t1) / 1000).toFixed(1)} s)`);
      }
      if (fast) { sceneTimes = fast; return; }
      sceneTimes = await scanSceneCuts(vurl, vmedia.durationSec, (f, eta) => { prog.video = `Scanning video ${pct(f)}${fmtEta(eta)}`; show(); setStep('scenes', 'run', f); }, sceneSignal);
      rep.log.push(sceneSignal.cancelled ? 'Scene scan stopped' : `${sceneTimes.length} scene cuts (playback scan)`);
    } catch (e) { rep.log.push(`Scene scan skipped: ${(e as Error).message}`); }
    finally { prog.video = undefined; show(); setStep('scenes', sceneSignal.cancelled && !sceneTimes.length ? 'skip' : 'done', 1, `${sceneTimes.length}`); }
  })();
  sceneScan = sceneSignal;
  try { await Promise.all([audioTask, videoTask]); }
  finally { sceneSignal.cancelled = true; sceneScan = null; }
  const cluster = found;
  if (cancelRequested) throw new DOMException('Analysis cancelled', 'AbortError');
  // The user may have opened another project while analysis ran in the background.
  if (store.state.project?.id !== p.id) throw new Error('project changed during analysis; results discarded');
  rep.sceneCuts = sceneTimes;

  rep.regionSpeaker = cluster?.labels ?? [];
  if (cluster) rep.speakers = { k: cluster.k, silhouette: cluster.silhouette, assigned: 0 };

  edit('Auto-prepare project', d => {
    const regions = rep.speechRegions;
    if (opts.cues && regions.length && !d.cues.length) {
      for (const [i, reg] of regions.entries()) E.addCue(d, reg.start, reg.end, { origin: 'vad', confidence: reg.confidence, notes: `Auto: speech region, confidence ${(reg.confidence * 100).toFixed(0)}%${cluster && cluster.labels[i] >= 0 ? `, voice ${cluster.labels[i] + 1}` : ''}` });
      rep.cuesCreated = regions.length;
    } else if (opts.align && regions.length) {
      const free = d.cues.filter(c => !d.takes.some(t => t.cueId === c.id));
      const res = alignCuesToSpeech(free, regions, msToSamples(400, r), msToSamples(120, r));
      free.forEach((c, i) => { if (res[i].matched) { c.start = res[i].start; c.end = res[i].end; rep.cuesAligned++; } });
      E.renumberCues(d);
    }
    if (cluster && cluster.k > 0) {
      const chars: ID[] = [];
      for (let s = 0; s < cluster.k; s++) {
        const name = `Speaker ${s + 1}`;
        const ex = d.characters.find(c => c.name === name);
        chars.push((ex ?? E.addCharacter(d, name, { notes: 'Auto-detected voice cluster (pitch/timbre heuristic) — rename or merge' })).id);
      }
      for (const c of d.cues) {
        if (c.characterId) continue;
        let best = -1, bo = 0;
        regions.forEach((reg, i) => { const o = Math.min(c.end, reg.end) - Math.max(c.start, reg.start); if (o > bo && cluster.labels[i] >= 0) { bo = o; best = cluster.labels[i]; } });
        if (best >= 0) { c.characterId = chars[best]; E.ensureCharacterTrack(d, c.characterId); rep.speakers.assigned++; }
      }
    }
    if (sceneTimes.length) {
      d.markers = d.markers.filter(m => !m.name.startsWith('Scene '));
      sceneTimes.forEach((t, i) => E.addMarker(d, Math.round(t * r) + (d.video?.offset ?? 0), `Scene ${i + 2}`));
    }
    d.analysis = { engine: rep.engine, at: new Date().toISOString(), speechRegions: regions.map(x => [x.start, x.end]), regionSpeaker: rep.regionSpeaker, sceneCuts: sceneTimes, original: rep.original ? { lufs: rep.original.integratedLufs, tp: rep.original.truePeakDb, noise: rep.original.noiseFloorDb, lra: rep.original.lra } : undefined, speakers: rep.speakers };
  });
  await saveNow();
  rep.ms = performance.now() - t0;
  setStep('cues', 'done', 1, `${rep.cuesCreated || rep.cuesAligned}`);
  console.info(`[autoprep] ${(rep.ms / 1000).toFixed(1)} s: ${rep.log.join(" | ")}`);
  import('./diagnostics').then(d => d.noteTiming('auto-prepare', rep.ms, rep.log.join(' | ').replace(/\(([^)]*\.(mp4|mov|wav))\)/gi, ''))).catch(() => {});
  return rep;
}

// ---- automatic processing of a new take -------------------------------------
export async function autoProcessTake(takeId: ID): Promise<string[]> {
  const p = store.state.project; const w = runtime.wasm; const db = getDb();
  if (!p || !w || !db) return [];
  const cfg = autoProcessSettings(p.settings);
  if (!cfg.enabled) return [];
  const tk = byId(p.takes, takeId); const clip = tk && byId(p.clips, tk.clipId); const cue = tk && byId(p.cues, tk.cueId);
  const pcm = clip && runtime.pcm.get(clip.mediaId);
  if (!tk || !clip || !cue || !pcm) return [];
  const r = p.sampleRate, log: string[] = [];
  let chs: Float32Array[] = pcm.map(ch => ch.slice(clip.srcOffset, clip.srcOffset + clip.length));
  let changed = false;
  if (cfg.declick) { let n = 0; chs = chs.map(ch => { const x = w.declick(ch, 8, 48); n += x.clicks; return x.out; }); if (n) { changed = true; log.push(`declick: ${n}`); } }
  // Noise profile = recorded pre-roll before the cue starts (actor is silent there).
  const preLen = Math.min(Math.max(0, cue.start - clip.start), Math.round(1.5 * r)) - Math.round(0.15 * r);
  if (cfg.denoise && preLen >= 4096) {
    const a = w.analyze(chs.map(ch => ch.subarray(0, preLen)), r);
    if (a.rmsDb > -58) { try { chs = chs.map(ch => w.denoise(ch, 0, preLen, 12, 1.3)); changed = true; log.push(`denoise (pre-roll noise ${a.rmsDb.toFixed(1)} dBFS)`); } catch { /* too short */ } }
    else log.push(`denoise skipped (quiet pre-roll ${a.rmsDb.toFixed(1)} dBFS)`);
  }
  if (cfg.matchEq) { const ref = originalReference(p, clip.id); if (ref) { try { chs = chs.map(ch => w.matchEq(ch, ref, r, 9).out); changed = true; log.push('match EQ'); } catch { /* short */ } } }
  let shift = 0;
  if (cfg.align) {
    const on = firstOnset(chs[0], r);
    if (on !== null) { const d = cue.start - (clip.start + on); if (Math.abs(d) <= 0.5 * r && Math.abs(d) > 0.005 * r) { shift = d; log.push(`aligned ${(d / r * 1000).toFixed(0)} ms`); } }
  }
  // Room match: give the dry recording the reverb of the original dialogue in this scene.
  if (cfg.room) {
    const room = await roomForCue(p, cue);
    if (room) {
      const fx = w.fxDefaults();
      fx[FX.REV_ON] = 1; fx[FX.REV_SIZE] = room.size; fx[FX.REV_DAMP] = room.damp; fx[FX.REV_MIX] = room.mix; fx[FX.REV_PRE] = 8;
      try { chs = w.processFx(fx, chs.length === 1 ? [chs[0], chs[0]] : chs, r); changed = true; log.push(`room match (scene T60 ≈ ${room.t60.toFixed(2)} s, mix ${(room.mix * 100).toFixed(0)} %)`); } catch { /* keep dry */ }
    }
  }
  let gain: number | undefined;
  if (cfg.normalize) { const a = w.analyze(chs, r); if (a.peakDb > -60) { gain = -1 - a.peakDb; log.push(`gain ${gain.toFixed(1)} dB`); } }
  let asset: MediaAsset | undefined;
  if (changed) {
    const bytes = encodeWav(chs, r, 'float32', { description: 'Auto-processed take' });
    const src = byId(p.media, clip.mediaId);
    asset = { id: uid(), name: `${(src?.name ?? 'take').replace(/\.[^.]+$/, '')}_auto.wav`, kind: 'audio', mime: 'audio/wav', size: bytes.length, sampleRate: r, channels: chs.length, frames: chs[0].length, durationSec: chs[0].length / r, source: 'process', parentId: clip.mediaId, createdAt: new Date().toISOString(), note: `Auto-process: ${log.join(', ')}` };
    await db.putMedia(asset.id, new Blob([bytes as BlobPart], { type: 'audio/wav' }));
    runtime.setPcm(asset.id, chs); computePeaks(asset.id, chs);
  }
  if (!asset && !shift && gain === undefined) return log;
  edit('Auto-process take', d => {
    const c = byId(d.clips, clip.id)!;
    if (asset) { E.addMedia(d, asset); c.mediaId = asset.id; c.srcOffset = 0; c.length = asset.frames; const t = byId(d.takes, takeId); if (t) t.mediaId = asset.id; }
    if (shift) E.moveClip(d, c.id, c.start + shift);
    if (gain !== undefined) E.setClipProps(d, c.id, { gainDb: gain });
    if (cfg.duck) { const o = d.tracks.find(t => t.kind === 'original'); if (o) E.setAutomation(d, o.id, E.duckingPoints(d, o.id)); }
  });
  if (cfg.duck) log.push('original ducked');
  await saveNow();
  return log;
}

/** Score a take (fit, level, clipping, noise, cut start/end) and make the best take of its cue the
 *  selected one, unless the user already approved another take. Returns the score and issues. */
export async function assessAndPick(takeId: ID): Promise<{ score: number; issues: TakeIssue[]; best: boolean } | null> {
  const p = store.state.project; const w = runtime.wasm;
  const tk = p && byId(p.takes, takeId); const clip = tk && byId(p.clips, tk.clipId); const cue = tk && byId(p.cues, tk.cueId);
  const pcm = clip && runtime.pcm.get(clip.mediaId);
  if (!p || !w || !tk || !clip || !cue || !pcm) return null;
  const mono = mixToMono(pcm).subarray(clip.srcOffset, clip.srcOffset + clip.length);
  const clipped = w.analyze([mono], p.sampleRate).clippedSamples;
  const q = assessTake(mono, p.sampleRate, cue.start - clip.start, cue.end - cue.start, clipped);
  let best = false;
  edit('Take quality check', d => {
    const t = byId(d.takes, takeId); if (!t) return;
    t.qc = { score: q.score, issues: q.issues };
    const c = byId(d.cues, cue.id); if (!c) return;
    const sel = byId(d.takes, c.selectedTakeId);
    if (sel?.status === 'approved' && sel.id !== takeId) return;
    const b = bestTake(d.takes.filter(x => x.cueId === c.id && x.status !== 'rejected'));
    if (b) { E.selectTake(d, c.id, b.id); best = b.id === takeId; }
  });
  return { score: q.score, issues: q.issues, best };
}

/** Make a background track without the original voices (Spleeter, background worker) and mute the
 *  Original track, so the mix becomes background + your dub. The Original stays in the project. */
export async function removeOriginalVoices(onProgress?: (stage: string, f: number) => void): Promise<string> {
  const p = store.state.project; const db = getDb();
  if (!p || !db) throw new Error('No project');
  const orig = p.clips.find(c => byId(p.tracks, c.trackId)?.kind === 'original');
  const pcm = orig && runtime.pcm.get(orig.mediaId);
  if ((!orig || !pcm) && p.video?.audioMode === 'element') {
    // Long film: processed in parts in a worker, result kept as a compressed audio file that plays
    // instead of the film's own sound (editor and export).
    const blob = await getMediaBlob(p.video.mediaId);
    if (!blob) throw new Error('The video file is not available — open it again (Media → Relink).');
    const res = await tracked(audioJobs, startSeparationLong(blob, onProgress));
    const vm = byId(p.media, p.video.mediaId);
    const asset: MediaAsset = { id: uid(), name: `${(vm?.name ?? 'film').replace(/\.[^.]+$/, '')}_background.m4a`, kind: 'audio', mime: 'audio/mp4', size: res.blob.size, sampleRate: 48000, channels: 2, frames: 0, durationSec: res.seconds, source: 'process', parentId: p.video.mediaId, createdAt: new Date().toISOString(), note: `Spleeter 2-stems, processed in parts (${res.codec}); plays instead of the film's sound` };
    await storeMedia(asset, res.blob);
    edit('Remove original voices', d => { E.addMedia(d, asset); if (d.video) d.video.altAudioId = asset.id; });
    await saveNow();
    return asset.id;
  }
  if (!orig || !pcm) throw new Error('The original sound is not loaded.');
  const L = pcm[0].subarray(orig.srcOffset, orig.srcOffset + orig.length), R = (pcm[1] ?? pcm[0]).subarray(orig.srcOffset, orig.srcOffset + orig.length);
  const job = startSeparation(L, R, p.sampleRate, onProgress);
  const [bl, br] = await tracked(audioJobs, job);
  const r = p.sampleRate;
  const bytes = encodeWav([bl, br], r, 'float32', { description: 'Background without original voices (Spleeter 2-stems)' });
  const src = byId(p.media, orig.mediaId);
  const asset: MediaAsset = { id: uid(), name: `${(src?.name ?? 'original').replace(/\.[^.]+$/, '')}_background.wav`, kind: 'audio', mime: 'audio/wav', size: bytes.length, sampleRate: r, channels: 2, frames: bl.length, durationSec: bl.length / r, source: 'process', parentId: orig.mediaId, createdAt: new Date().toISOString(), note: 'Spleeter 2-stems (Deezer, MIT) via sherpa-onnx ONNX export: voices removed' };
  await db.putMedia(asset.id, new Blob([bytes as BlobPart], { type: 'audio/wav' })).catch(() => {});
  runtime.setPcm(asset.id, [bl, br]); computePeaks(asset.id, [bl, br]);
  edit('Remove original voices', d => {
    E.addMedia(d, asset);
    let t = d.tracks.find(x => x.name === 'Background (no voices)');
    if (!t) { t = E.addTrack(d, 'Background (no voices)', 'music'); const i = d.tracks.indexOf(t); d.tracks.splice(i, 1); d.tracks.splice(1, 0, t); }
    d.clips = d.clips.filter(c => c.trackId !== t!.id);
    E.addClip(d, { trackId: t.id, mediaId: asset.id, name: asset.name, start: orig.start, srcOffset: 0, length: asset.frames, gainDb: 0, fadeIn: 0, fadeOut: 0, muted: false });
    const o = d.tracks.find(x => x.kind === 'original'); if (o) E.updateTrack(d, o.id, { mute: true });
  });
  await saveNow();
  return asset.id;
}

/** Make the speech of a take as long as its line (time-stretch, pitch kept, at most ±15 %) and line it
 *  up with the line start. Returns a short report, or null when nothing needed changing. */
export async function fitTakeToCue(takeId: ID, maxChange = 0.15): Promise<{ factor: number; clamped: boolean } | null> {
  const p = store.state.project; const w = runtime.wasm; const db = getDb();
  const tk = p && byId(p.takes, takeId); const clip = tk && byId(p.clips, tk.clipId); const cue = tk && byId(p.cues, tk.cueId);
  const pcm = clip && runtime.pcm.get(clip.mediaId);
  if (!p || !w || !tk || !clip || !cue || !pcm) return null;
  const r = p.sampleRate;
  const chs = pcm.map(c => c.subarray(clip.srcOffset, clip.srcOffset + clip.length));
  const q = assessTake(mixToMono(chs), r, cue.start - clip.start, cue.end - cue.start);
  const speech = q.speechEnd - q.speechStart;
  if (q.issues.some(i => i.code === 'silent') || speech < r * 0.2) return null;
  const want = (cue.end - cue.start) / speech;
  const factor = Math.max(1 - maxChange, Math.min(1 + maxChange, want));
  if (Math.abs(factor - 1) < 0.02 && Math.abs(q.speechStart - (cue.start - clip.start)) < r * 0.03) return null;
  const out = w.stretchStereo(chs[0], chs[1] ?? null, r, factor);
  const bytes = encodeWav(out, r, 'float32', { description: `Fitted to line (×${factor.toFixed(3)})` });
  const src = byId(p.media, clip.mediaId);
  const asset: MediaAsset = { id: uid(), name: `${(src?.name ?? 'take').replace(/\.[^.]+$/, '')}_fit.wav`, kind: 'audio', mime: 'audio/wav', size: bytes.length, sampleRate: r, channels: out.length, frames: out[0].length, durationSec: out[0].length / r, source: 'process', parentId: clip.mediaId, createdAt: new Date().toISOString(), note: `Time-stretched ×${factor.toFixed(3)} to fit the line (pitch kept)` };
  await db?.putMedia(asset.id, new Blob([bytes as BlobPart], { type: 'audio/wav' })).catch(() => {});
  runtime.setPcm(asset.id, out); computePeaks(asset.id, out);
  const newStart = cue.start - Math.round(q.speechStart * factor);
  edit('Fit take to line', d => {
    E.addMedia(d, asset);
    const c = byId(d.clips, clip.id); if (!c) return;
    c.mediaId = asset.id; c.srcOffset = 0; c.length = asset.frames;
    const t = byId(d.takes, takeId); if (t) t.mediaId = asset.id;
    E.moveClip(d, c.id, Math.max(0, newStart));
  });
  return { factor, clamped: factor !== want };
}

const roomCache = new Map<string, (ReturnType<typeof roomToReverb> & { t60: number }) | null>();
/** Reverb settings matching the original dialogue of the cue's scene (null = scene is dry / unclear). */
export async function roomForCue(p: Project, cue: { start: number; end: number }) {
  const an = p.analysis; const r = p.sampleRate;
  if (!an?.speechRegions?.length) return null;
  const voff = p.video?.offset ?? 0;
  const cuts = [0, ...(an.sceneCuts ?? []).map(t => voff + Math.round(t * r)), Number.MAX_SAFE_INTEGER].sort((a, b) => a - b);
  const i = cuts.findIndex((c, k) => cue.start >= c && cue.start < cuts[k + 1]);
  const [a, b] = [cuts[Math.max(0, i)], cuts[Math.max(0, i) + 1]];
  const key = `${p.id}:${a}`;
  if (roomCache.has(key)) return roomCache.get(key)!;
  // original dialogue: the engine's PCM (videos up to 20 min) or the 16 kHz audio of a long film
  let x: Float32Array | null = null, rate = r, base = 0;
  const oc = p.clips.find(c => byId(p.tracks, c.trackId)?.kind === 'original');
  const pcm = oc && runtime.pcm.get(oc.mediaId);
  if (oc && pcm) { x = mixToMono(pcm).subarray(oc.srcOffset, oc.srcOffset + oc.length); base = oc.start; }
  else if (longAudio16k?.projectId === p.id) { x = longAudio16k.x16; rate = 16000; base = longAudio16k.offset; }
  if (!x) return null;
  const k = rate / r;
  const regions = an.speechRegions.filter(([s0, e0]) => s0 >= a && e0 <= b).map(([s0, e0]) => [Math.round((s0 - base) * k), Math.round((e0 - base) * k)] as [number, number]).filter(([s0]) => s0 >= 0);
  const est = estimateRoom(x, rate, regions);
  const rev = est ? roomToReverb(est) : null;
  const out = rev && est ? { ...rev, t60: est.t60 } : null;
  roomCache.set(key, out);
  return out;
}

export { toast };
