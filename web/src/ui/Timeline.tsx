import { useEffect, useRef, useState } from 'preact/hooks';
import { store, useStore, edit, runtime, peaks, computePeaks, seek, toast, saveNow, getDb } from '../app/store';
import * as E from '../core/edit';
import { byId, Clip, Project, projectEnd, uid, MediaAsset } from '../core/model';
import { samplesToTimecode, FPS, msToSamples, formatClock, samplesToMs } from '../core/time';
import { useSize } from './hooks';
import { Btn, Panel, Slider, Toggle, Empty, fmtDb } from './widgets';
import { t } from './i18n';
import { encodeWav } from '../core/wav';
import type { Analysis } from '../engine/wasm';

const RULER = 24, CUELANE = 28, TOP = RULER + CUELANE;
type Drag =
  | { kind: 'seek' }
  | { kind: 'move'; clipId: string; dx: number; startPos: number; trackY: number }
  | { kind: 'trimL' | 'trimR'; clipId: string }
  | { kind: 'cue' | 'cueL' | 'cueR'; cueId: string; grab: number; len: number }
  | { kind: 'pan'; x0: number; scroll0: number };

function trackRows(p: Project, compact: boolean) {
  let y = TOP;
  return p.tracks.map(tr => { const h = compact ? 58 : (tr.height ?? 70); const r = { tr, y, h }; y += h; return r; });
}

export function Timeline({ compact = false }: { compact?: boolean }) {
  const p = useStore(s => s.project)!;
  const zoom = useStore(s => s.zoom);
  const scroll = useStore(s => s.scroll);
  const sel = useStore(s => s.sel);
  const theme = useStore(s => s.theme);
  const peaksV = useStore(s => s.peaksV);
  const [wrapRef, size] = useSize<HTMLDivElement>();
  const cv = useRef<HTMLCanvasElement>(null);
  const ov = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  const rate = p.sampleRate;
  const rows = trackRows(p, compact);
  const height = Math.max(TOP + 40, (rows.at(-1)?.y ?? TOP) + (rows.at(-1)?.h ?? 0) + 4);
  const xOf = (pos: number) => ((pos - scroll) / rate) * zoom;
  const posOf = (x: number) => scroll + (x / zoom) * rate;

  // static layer
  useEffect(() => {
    const c = cv.current; if (!c || !size.w) return;
    const dpr = devicePixelRatio || 1;
    c.width = size.w * dpr; c.height = height * dpr; c.style.height = height + 'px';
    const g = c.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(c); const col = (n: string) => css.getPropertyValue(n).trim();
    g.fillStyle = col('--surface'); g.fillRect(0, 0, size.w, height);
    // ruler
    const f = FPS[p.fps];
    const secPerPx = 1 / zoom;
    const steps = [0.04, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
    const step = steps.find(s => s / secPerPx >= 80) ?? 600;
    g.fillStyle = col('--elevated'); g.fillRect(0, 0, size.w, RULER);
    g.font = '11px ' + col('--mono'); g.textBaseline = 'middle';
    const t0 = Math.floor(scroll / rate / step) * step;
    for (let s = t0; xOf(s * rate) < size.w; s += step) {
      const x = Math.round(xOf(s * rate)) + 0.5;
      g.fillStyle = col('--border'); g.fillRect(x, 0, 1, height);
      g.fillStyle = col('--text2'); g.fillText(step < 1 ? samplesToTimecode(Math.round(s * rate), rate, f) : formatClock(Math.round(s * rate), rate).replace(/\.000$/, ''), x + 4, RULER / 2);
    }
    // grid between tracks
    g.fillStyle = col('--grid');
    // cue lane
    g.fillStyle = col('--bg'); g.fillRect(0, RULER, size.w, CUELANE);
    for (const cue of p.cues) {
      const a = xOf(cue.start), b = xOf(cue.end);
      if (b < 0 || a > size.w) continue;
      const ch = byId(p.characters, cue.characterId);
      const c1 = ch?.color ?? col('--accent');
      g.fillStyle = c1 + (sel.cueId === cue.id ? 'aa' : '55'); g.fillRect(a, RULER + 3, Math.max(2, b - a), CUELANE - 6);
      g.fillStyle = col('--text'); g.font = '11px ' + col('--font');
      g.save(); g.beginPath(); g.rect(a, RULER, b - a, CUELANE); g.clip();
      g.fillText(`${String(cue.number).padStart(3, '0')} ${ch?.name ?? ''}: ${cue.approved || cue.adapted || cue.translation || cue.original}`, a + 4, RULER + CUELANE / 2);
      g.restore();
      if (sel.cueId === cue.id) { g.strokeStyle = col('--accent'); g.lineWidth = 2; g.strokeRect(a + 1, RULER + 3, b - a - 2, CUELANE - 6); }
    }
    for (const m of p.markers) { const x = xOf(m.pos); g.fillStyle = m.color; g.fillRect(x, 0, 2, height); g.fillText(m.name, x + 4, 8); }
    // tracks
    const spp = rate / zoom;
    for (const { tr, y, h } of rows) {
      g.fillStyle = sel.trackId === tr.id ? col('--elevated') : col('--surface'); g.fillRect(0, y, size.w, h);
      g.fillStyle = col('--border'); g.fillRect(0, y + h - 1, size.w, 1);
      for (const c of p.clips.filter(x => x.trackId === tr.id)) {
        const a = xOf(c.start), b = xOf(c.start + c.length);
        if (b < 0 || a > size.w) continue;
        const color = c.color ?? tr.color;
        g.globalAlpha = c.muted ? 0.35 : 1;
        g.fillStyle = col('--clip'); g.fillRect(a, y + 2, b - a, h - 5);
        g.fillStyle = color; g.fillRect(a, y + 2, b - a, 3);
        const pk = peaks.get(c.mediaId, spp);
        if (pk) {
          const gain = Math.pow(10, c.gainDb / 20);
          const mid = y + 2 + (h - 5) / 2, amp = (h - 9) / 2;
          g.fillStyle = col('--wave');
          const xa = Math.max(0, Math.floor(a)), xb = Math.min(size.w, Math.ceil(b));
          for (let x = xa; x < xb; x++) {
            const s0 = c.srcOffset + (posOf(x) - c.start), s1 = s0 + spp;
            let i0 = Math.floor(s0 / pk.spp), i1 = Math.max(i0 + 1, Math.floor(s1 / pk.spp));
            let mn = 0, mx = 0;
            for (let i = Math.max(0, i0); i < i1 && 2 * i + 1 < pk.data.length; i++) { if (pk.data[2 * i] < mn) mn = pk.data[2 * i]; if (pk.data[2 * i + 1] > mx) mx = pk.data[2 * i + 1]; }
            const top = mid - Math.min(1, mx * gain) * amp, bot = mid - Math.max(-1, mn * gain) * amp;
            g.fillRect(x, top, 1, Math.max(1, bot - top));
          }
        }
        // fades
        g.strokeStyle = col('--text'); g.lineWidth = 1;
        if (c.fadeIn > 0) { g.beginPath(); g.moveTo(a, y + h - 4); g.lineTo(xOf(c.start + c.fadeIn), y + 5); g.stroke(); }
        if (c.fadeOut > 0) { g.beginPath(); g.moveTo(xOf(c.start + c.length - c.fadeOut), y + 5); g.lineTo(b, y + h - 4); g.stroke(); }
        g.fillStyle = col('--text'); g.font = '11px ' + col('--font');
        g.save(); g.beginPath(); g.rect(a, y, b - a, h); g.clip(); g.fillText(c.name + (c.muted ? ' (muted)' : ''), a + 4, y + 13); g.restore();
        if (sel.clipId === c.id) { g.strokeStyle = col('--accent'); g.lineWidth = 2; g.strokeRect(a + 1, y + 2, b - a - 2, h - 5); }
        g.globalAlpha = 1;
      }
      if (tr.automation?.length) {
        const yOf = (db: number) => y + 6 + (Math.min(0, Math.max(-24, db)) / -24) * (h - 14);
        g.strokeStyle = col('--warn'); g.lineWidth = 2; g.beginPath();
        g.moveTo(0, yOf(tr.automation[0].db));
        for (const pt of tr.automation) g.lineTo(xOf(pt.pos), yOf(pt.db));
        g.lineTo(size.w, yOf(tr.automation[tr.automation.length - 1].db));
        g.stroke();
        g.fillStyle = col('--warn');
        for (const pt of tr.automation) { const x = xOf(pt.pos); if (x >= -4 && x <= size.w + 4) g.fillRect(x - 2, yOf(pt.db) - 2, 4, 4); }
      }
    }
  }, [p, zoom, scroll, size.w, height, sel, theme, compact, peaksV]);

  // playhead layer
  useEffect(() => runtime.subscribe(s => {
    const c = ov.current; if (!c || !size.w) return;
    const dpr = devicePixelRatio || 1;
    if (c.width !== size.w * dpr || c.height !== height * dpr) { c.width = size.w * dpr; c.height = height * dpr; c.style.height = height + 'px'; }
    const g = c.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, size.w, height);
    const st = store.state;
    const x = ((s.pos - st.scroll) / rate) * st.zoom;
    g.fillStyle = s.recording ? '#d75b60' : '#f1f3f5'; g.fillRect(Math.round(x), 0, 2, height);
    // auto-follow while playing
    if (s.playing && (x > size.w * 0.9 || x < 0)) store.set({ scroll: Math.max(0, s.pos - (size.w * 0.1 / st.zoom) * rate) });
  }), [size.w, height, rate]);

  const hit = (x: number, y: number) => {
    if (y < RULER) return { area: 'ruler' as const };
    if (y < TOP) {
      const pos = posOf(x);
      for (const cue of p.cues) {
        const a = xOf(cue.start), b = xOf(cue.end);
        if (x >= a - 5 && x <= b + 5) return { area: 'cue' as const, cue, edge: Math.abs(x - a) < 6 ? 'L' : Math.abs(x - b) < 6 ? 'R' : '' , pos };
      }
      return { area: 'cuelane' as const, pos };
    }
    const row = rows.find(r => y >= r.y && y < r.y + r.h);
    if (!row) return { area: 'none' as const };
    for (const c of [...p.clips].reverse()) {
      if (c.trackId !== row.tr.id) continue;
      const a = xOf(c.start), b = xOf(c.start + c.length);
      if (x >= a && x <= b) return { area: 'clip' as const, clip: c, row, edge: x - a < 7 ? 'L' : b - x < 7 ? 'R' : '' };
    }
    return { area: 'track' as const, row };
  };

  const onDown = (e: PointerEvent) => {
    const c = cv.current!; c.setPointerCapture(e.pointerId);
    const r = c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    const h = hit(x, y);
    if (e.button === 1 || (e.button === 0 && e.altKey)) { drag.current = { kind: 'pan', x0: x, scroll0: scroll }; return; }
    if (h.area === 'ruler' || h.area === 'cuelane') { drag.current = { kind: 'seek' }; seek(E.snap(p, posOf(x))); return; }
    if (h.area === 'cue') {
      store.set({ sel: { ...sel, cueId: h.cue.id } });
      drag.current = { kind: h.edge === 'L' ? 'cueL' : h.edge === 'R' ? 'cueR' : 'cue', cueId: h.cue.id, grab: posOf(x) - h.cue.start, len: h.cue.end - h.cue.start };
      return;
    }
    if (h.area === 'clip') {
      store.set({ sel: { ...sel, clipId: h.clip.id, trackId: h.clip.trackId } });
      if (h.row.tr.locked) return;
      if (h.edge === 'L') drag.current = { kind: 'trimL', clipId: h.clip.id };
      else if (h.edge === 'R') drag.current = { kind: 'trimR', clipId: h.clip.id };
      else drag.current = { kind: 'move', clipId: h.clip.id, dx: posOf(x) - h.clip.start, startPos: h.clip.start, trackY: y };
      return;
    }
    if (h.area === 'track') { store.set({ sel: { ...sel, trackId: h.row.tr.id, clipId: undefined } }); seek(E.snap(p, posOf(x))); drag.current = { kind: 'seek' }; }
  };
  const onMove = (e: PointerEvent) => {
    const c = cv.current!; const r = c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    const d = drag.current;
    if (!d) { const h = hit(x, y); c.style.cursor = (h.area === 'clip' || h.area === 'cue') && h.edge ? 'ew-resize' : h.area === 'clip' ? 'grab' : 'default'; return; }
    const pos = posOf(x);
    const pr = store.state.project!;
    if (d.kind === 'seek') seek(Math.max(0, E.snap(pr, pos)));
    else if (d.kind === 'pan') store.set({ scroll: Math.max(0, d.scroll0 - ((x - d.x0) / zoom) * rate) });
    else if (d.kind === 'move') {
      const row = trackRows(pr, compact).find(rw => y >= rw.y && y < rw.y + rw.h);
      edit('Move clip', dr => E.moveClip(dr, d.clipId, E.snap(dr, pos - d.dx), row?.tr.id), 'move:' + d.clipId);
    }
    else if (d.kind === 'trimL') edit('Trim clip', dr => E.trimClipStart(dr, d.clipId, E.snap(dr, pos)), 'trim:' + d.clipId);
    else if (d.kind === 'trimR') edit('Trim clip', dr => E.trimClipEnd(dr, d.clipId, E.snap(dr, pos)), 'trim:' + d.clipId);
    else if (d.kind === 'cue') edit('Move cue', dr => { const s = Math.max(0, E.snap(dr, pos - d.grab)); E.updateCue(dr, d.cueId, { start: s, end: s + d.len }); }, 'cue:' + d.cueId);
    else if (d.kind === 'cueL') edit('Retime cue', dr => { const cue = byId(dr.cues, d.cueId)!; E.updateCue(dr, d.cueId, { start: Math.min(cue.end - 480, Math.max(0, E.snap(dr, pos))) }); }, 'cue:' + d.cueId);
    else if (d.kind === 'cueR') edit('Retime cue', dr => { const cue = byId(dr.cues, d.cueId)!; E.updateCue(dr, d.cueId, { end: Math.max(cue.start + 480, E.snap(dr, pos)) }); }, 'cue:' + d.cueId);
  };
  const onUp = () => { drag.current = null; };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const r = cv.current!.getBoundingClientRect(); const x = e.clientX - r.left;
    if (e.ctrlKey || e.metaKey) {
      const at = posOf(x);
      const z = Math.max(2, Math.min(4000, zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
      store.set({ zoom: z, scroll: Math.max(0, at - (x / z) * rate) });
    } else store.set({ scroll: Math.max(0, scroll + ((e.deltaX || e.deltaY) / zoom) * rate) });
  };

  return (
    <div>
      <TimelineBar compact={compact} width={size.w} />
      <div class="tl" style={{ minHeight: compact ? '160px' : '260px' }}>
        <div class="heads">
          <div class="ruler-head small muted">{t('Tracks')} <span class="spacer" /> <Btn small icon title={t('Add track')} onClick={() => edit('Add track', d => { E.addTrack(d, `Track ${d.tracks.length + 1}`); })}>+</Btn></div>
          {rows.map(({ tr, h }) => (
            <div class={`head ${sel.trackId === tr.id ? 'sel' : ''}`} style={{ '--h': h + 'px', '--c': tr.color }} onClick={() => store.set({ sel: { ...sel, trackId: tr.id } })}>
              <input class="nm" value={tr.name} aria-label={t('Track name')} onChange={e => edit('Rename track', d => E.updateTrack(d, tr.id, { name: (e.target as HTMLInputElement).value }))} onKeyDown={e => e.stopPropagation()} />
              <div class="row" style={{ gap: '3px' }}>
                <Btn small class="m" pressed={tr.mute} title={t('Mute')} onClick={() => edit('Mute', d => E.updateTrack(d, tr.id, { mute: !tr.mute }))}>M</Btn>
                <Btn small class="s" pressed={tr.solo} title={t('Solo')} onClick={() => edit('Solo', d => E.updateTrack(d, tr.id, { solo: !tr.solo }))}>S</Btn>
                {!compact && <Btn small pressed={tr.locked} title={t('Lock')} onClick={() => edit('Lock', d => E.updateTrack(d, tr.id, { locked: !tr.locked }))}>🔒</Btn>}
                <span class="muted small mono">{fmtDb(tr.gainDb)}</span>
              </div>
            </div>
          ))}
        </div>
        <div class="tl-wrap" ref={wrapRef}>
          <canvas ref={cv} data-testid="timeline" onPointerDown={onDown as any} onPointerMove={onMove as any} onPointerUp={onUp} onWheel={onWheel as any} onDblClick={() => { const pr = store.state.project!; if (sel.clipId) { const c = byId(pr.clips, sel.clipId); if (c) seek(c.start); } }} />
          <canvas ref={ov} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} />
        </div>
      </div>
      {!compact && <ClipInspector />}
    </div>
  );
}

function TimelineBar({ compact, width }: { compact: boolean; width: number }) {
  const p = useStore(s => s.project)!;
  const sel = useStore(s => s.sel);
  const zoom = useStore(s => s.zoom);
  const fit = () => { const end = Math.max(projectEnd(p), p.sampleRate * 10); store.set({ zoom: Math.max(2, (width - 20) / (end / p.sampleRate)), scroll: 0 }); };
  return (
    <div class="tlbar">
      <Btn small onClick={() => store.set({ zoom: Math.min(4000, zoom * 1.5) })} title={t('Zoom in (Ctrl+wheel)')}>＋</Btn>
      <Btn small onClick={() => store.set({ zoom: Math.max(2, zoom / 1.5) })} title={t('Zoom out')}>－</Btn>
      <Btn small onClick={fit}>{t('Fit')}</Btn>
      <Btn small title={t('Split at playhead (S)')} onClick={() => splitSelected()}>✂ {t('Split')}</Btn>
      <Btn small disabled={!sel.clipId} onClick={() => sel.clipId && edit('Duplicate clip', d => { E.duplicateClip(d, sel.clipId!); })}>⧉ {t('Duplicate')}</Btn>
      <Btn small kind="danger" disabled={!sel.clipId} onClick={() => deleteSelected()}>🗑 {t('Delete')}</Btn>
      <Toggle label={t('Snap')} value={p.settings.snap} onChange={v => edit('Snap', d => { d.settings.snap = v; })} />
      {!compact && <Btn small onClick={() => edit('Add marker', d => E.addMarker(d, Math.round(runtime.position), `M${d.markers.length + 1}`))}>⚑ {t('Marker')}</Btn>}
      <span class="muted small">{Math.round(zoom)} px/s</span>
    </div>
  );
}

export function splitSelected() {
  const p = store.state.project; if (!p) return;
  const pos = Math.round(runtime.position);
  const sel = store.state.sel;
  edit('Split', d => {
    if (sel.clipId) { if (!E.splitClip(d, sel.clipId, pos)) throw new Error(t('Playhead is not inside the selected clip')); }
    else if (!E.splitAt(d, pos, sel.trackId)) throw new Error(t('No clip under the playhead'));
  });
}
export function deleteSelected() {
  const sel = store.state.sel;
  if (sel.clipId) { edit('Delete clip', d => E.deleteClip(d, sel.clipId!)); store.set({ sel: { ...sel, clipId: undefined } }); }
}

function ClipInspector() {
  const p = useStore(s => s.project)!;
  const sel = useStore(s => s.sel);
  const [an, setAn] = useState<Analysis | null>(null);
  const [noiseMs, setNoiseMs] = useState(500);
  const [reduction, setReduction] = useState(18);
  const clip = byId(p.clips, sel.clipId);
  useEffect(() => setAn(null), [sel.clipId]);
  if (!clip) return <Panel class="inspector" title={t('Clip')}><Empty>{t('Select a clip on the timeline. Drag to move (also across tracks), drag edges to trim, S to split, Delete to remove, Ctrl+Z to undo.')}</Empty></Panel>;
  const media = byId(p.media, clip.mediaId);
  const pcmOf = (c: Clip) => { const pcm = runtime.pcm.get(c.mediaId); if (!pcm) return null; return pcm.map(ch => ch.subarray(c.srcOffset, c.srcOffset + c.length)); };
  const analyze = () => { const seg = pcmOf(clip); if (!seg || !runtime.wasm) return toast(t('Media audio not loaded'), 'warn'); setAn(runtime.wasm.analyze(seg, p.sampleRate)); };
  const normalize = () => {
    const seg = pcmOf(clip); if (!seg || !runtime.wasm) return;
    const a = runtime.wasm.analyze(seg, p.sampleRate);
    if (a.peakDb < -150) return toast(t('Clip is silent'), 'warn');
    edit('Normalize clip (gain)', d => E.setClipProps(d, clip.id, { gainDb: -1 - a.peakDb }));
    toast(`${t('Clip gain set to')} ${(-1 - a.peakDb).toFixed(2)} dB (${t('peak → -1 dBFS, non-destructive')})`, 'ok');
  };
  const denoise = async () => {
    const seg = pcmOf(clip); const w = runtime.wasm; const db = getDb();
    if (!seg || !w || !db) return;
    const nl = Math.min(seg[0].length, msToSamples(noiseMs, p.sampleRate));
    try {
      store.set({ busy: t('Denoising…') });
      const out = seg.map(ch => w.denoise(ch.slice(), 0, nl, reduction, 1.5));
      const bytes = encodeWav(out, p.sampleRate, 'float32', { description: `Denoised copy of ${media?.name}` });
      const asset: MediaAsset = { id: uid(), name: `${(media?.name ?? 'clip').replace(/\.[^.]+$/, '')}_denoise.wav`, kind: 'audio', mime: 'audio/wav', size: bytes.length, sampleRate: p.sampleRate, channels: out.length, frames: out[0].length, durationSec: out[0].length / p.sampleRate, source: 'process', parentId: clip.mediaId, createdAt: new Date().toISOString(), note: `Spectral denoise: profile first ${noiseMs} ms, max reduction ${reduction} dB` };
      await db.putMedia(asset.id, new Blob([bytes as BlobPart], { type: 'audio/wav' }));
      runtime.setPcm(asset.id, out); computePeaks(asset.id, out);
      edit('Denoise clip (new processed copy)', d => { E.addMedia(d, asset); const c = byId(d.clips, clip.id)!; c.mediaId = asset.id; c.srcOffset = 0; c.name = c.name + ' [DN]'; for (const tk of d.takes) if (tk.clipId === c.id) tk.mediaId = tk.mediaId; });
      await saveNow();
      toast(t('Denoised copy created; original media kept (undo restores it).'), 'ok', 7000);
    } catch (e) { toast((e as Error).message, 'error'); } finally { store.set({ busy: undefined }); }
  };
  return (
    <Panel class="inspector" title={`${t('Clip')}: ${clip.name}`} extra={<span class="muted small mono">{formatClock(clip.start, p.sampleRate)} · {formatClock(clip.length, p.sampleRate)}</span>}>
      <div class="grid3">
        <div class="col">
          <Slider label={t('Gain')} value={clip.gainDb} min={-48} max={24} step={0.1} unit=" dB" onInput={v => edit('Clip gain', d => E.setClipProps(d, clip.id, { gainDb: v }), 'cg:' + clip.id)} />
          <Slider label={t('Fade in')} value={samplesToMs(clip.fadeIn, p.sampleRate)} min={0} max={Math.min(5000, samplesToMs(clip.length, p.sampleRate))} step={1} unit=" ms" onInput={v => edit('Fade in', d => E.setClipProps(d, clip.id, { fadeIn: msToSamples(v, d.sampleRate) }), 'fi:' + clip.id)} />
          <Slider label={t('Fade out')} value={samplesToMs(clip.fadeOut, p.sampleRate)} min={0} max={Math.min(5000, samplesToMs(clip.length, p.sampleRate))} step={1} unit=" ms" onInput={v => edit('Fade out', d => E.setClipProps(d, clip.id, { fadeOut: msToSamples(v, d.sampleRate) }), 'fo:' + clip.id)} />
          <Toggle label={t('Mute clip')} value={clip.muted} onChange={v => edit('Mute clip', d => E.setClipProps(d, clip.id, { muted: v }))} />
        </div>
        <div class="col small">
          <div class="muted">{t('Media')}: {media?.name ?? t('missing')} {media?.source === 'process' && <span class="badge partial">{t('processed copy')}</span>}</div>
          <div class="muted">{media ? `${media.sampleRate} Hz · ${media.channels} ch · ${formatClock(media.frames, p.sampleRate)}` : ''} {media?.note ? `· ${media.note}` : ''}</div>
          <div class="row"><Btn small onClick={analyze}>{t('Analyze')}</Btn><Btn small onClick={normalize}>{t('Normalize to -1 dBFS')}</Btn></div>
          {an && <div class="grid2 mono" data-testid="clip-analysis">
            <span>Peak {an.peakDb.toFixed(1)} dBFS</span><span>TP {an.truePeakDb.toFixed(1)} dBTP</span>
            <span>RMS {an.rmsDb.toFixed(1)} dBFS</span><span>LUFS {an.integratedLufs < -150 ? '—' : an.integratedLufs.toFixed(1)}</span>
            <span>{t('Noise floor')} {an.noiseFloorDb.toFixed(1)}</span><span>{t('Clipped')} {an.clippedSamples}</span>
            <span>DC {an.dcOffset.toExponential(1)}</span><span>Crest {an.crestDb.toFixed(1)} dB</span>
          </div>}
        </div>
        <div class="col small">
          <b>{t('Spectral denoise')}</b>
          <Slider label={t('Noise profile')} value={noiseMs} min={50} max={3000} step={10} unit=" ms" onInput={setNoiseMs} />
          <Slider label={t('Max reduction')} value={reduction} min={3} max={40} step={1} unit=" dB" onInput={setReduction} />
          <div class="muted">{t('Learns noise from the first part of the clip (must contain only noise). Creates a new processed media; the original stays untouched.')}</div>
          <Btn small onClick={denoise}>{t('Denoise → new copy')}</Btn>
        </div>
      </div>
    </Panel>
  );
}
