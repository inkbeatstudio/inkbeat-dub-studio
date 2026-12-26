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
import { processClip, fitRatio, originalReference } from '../app/process';

const RULER = 24, CUELANE = 28, TOP = RULER + CUELANE;
type Drag =
  | { kind: 'seek' }
  | { kind: 'move'; clipId: string; dx: number; startPos: number; trackY: number }
  | { kind: 'trimL' | 'trimR'; clipId: string }
  | { kind: 'cue' | 'cueL' | 'cueR'; cueId: string; grab: number; len: number }
  | { kind: 'pan'; x0: number; scroll0: number }
  | { kind: 'slip'; clipId: string; x0: number }
  | { kind: 'auto'; trackId: string; index: number; rowY: number; h: number };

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
      if (tr.panAutomation?.length) {
        // Pan curve: dashed, left at the top of the row, right at the bottom, centre in the middle.
        const pa = tr.panAutomation, yOf = (v: number) => y + h / 2 + Math.max(-1, Math.min(1, v)) * (h / 2 - 7);
        g.save(); g.setLineDash([4, 3]); g.strokeStyle = col('--accent'); g.lineWidth = 1.5; g.beginPath();
        g.moveTo(0, yOf(pa[0].pan));
        for (const pt of pa) g.lineTo(xOf(pt.pos), yOf(pt.pan));
        g.lineTo(size.w, yOf(pa[pa.length - 1].pan));
        g.stroke(); g.restore();
        g.fillStyle = col('--accent'); g.font = '9px ' + col('--font'); g.fillText('L', 2, y + 12); g.fillText('R', 2, y + h - 4);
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
    if (store.state.autoEdit && (h.area === 'clip' || h.area === 'track')) {
      const row = h.row; const tr = row.tr;
      const dbOf = (yy: number) => Math.max(-24, Math.min(0, -24 * (yy - row.y - 6) / (row.h - 14)));
      const yOf = (db: number) => row.y + 6 + (Math.min(0, Math.max(-24, db)) / -24) * (row.h - 14);
      const idx = (tr.automation ?? []).findIndex(pt => Math.abs(xOf(pt.pos) - x) < 7 && Math.abs(yOf(pt.db) - y) < 7);
      if (idx >= 0 && e.detail >= 2) { edit('Delete automation point', d => E.deleteAutomationPoint(d, tr.id, idx)); return; }
      if (idx >= 0) { drag.current = { kind: 'auto', trackId: tr.id, index: idx, rowY: row.y, h: row.h }; return; }
      let ni = 0;
      edit('Add automation point', d => { ni = E.addAutomationPoint(d, tr.id, E.snap(d, posOf(x)), Math.round(dbOf(y) * 10) / 10); });
      drag.current = { kind: 'auto', trackId: tr.id, index: ni, rowY: row.y, h: row.h };
      return;
    }
    if (h.area === 'clip') {
      store.set({ sel: { ...sel, clipId: h.clip.id, trackId: h.clip.trackId } });
      if (h.row.tr.locked) return;
      if (e.shiftKey && !h.edge) { drag.current = { kind: 'slip', clipId: h.clip.id, x0: x }; return; }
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
    else if (d.kind === 'slip') { const delta = -((x - d.x0) / zoom) * rate; d.x0 = x; edit('Slip clip', dr => E.slipClip(dr, d.clipId, delta), 'slip:' + d.clipId); }
    else if (d.kind === 'auto') { const db = Math.max(-24, Math.min(0, -24 * (y - d.rowY - 6) / (d.h - 14))); edit('Move automation point', dr => E.moveAutomationPoint(dr, d.trackId, d.index, E.snap(dr, pos), Math.round(db * 10) / 10), `auto:${d.trackId}:${d.index}`); }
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
  const autoEdit = useStore(s => s.autoEdit);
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
      <Btn small kind="danger" disabled={!sel.clipId} title={t('Delete and close the gap on this track (Shift+Delete)')} onClick={() => rippleDeleteSelected()}>⇤ {t('Ripple delete')}</Btn>
      <Btn small pressed={autoEdit} data-testid="auto-edit" title={t('Click to add points, drag to move, double-click to delete (0…−24 dB)')} onClick={() => store.set({ autoEdit: !autoEdit })}>〰 {t('Edit automation')}</Btn>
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
export function rippleDeleteSelected() {
  const sel = store.state.sel;
  if (sel.clipId) { edit('Ripple delete', d => { E.rippleDelete(d, sel.clipId!); }); store.set({ sel: { ...sel, clipId: undefined } }); }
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
  if (!clip) return <Panel class="inspector" title={t('Clip')}><Empty>{t('Select a clip on the timeline. Drag to move (also across tracks), drag edges to trim, Shift+drag to slip, S to split, Delete to remove, Shift+Delete to ripple, Ctrl+Z to undo.')}</Empty></Panel>;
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
  const run = async (label: string, suffix: string, note: string, fn: (seg: Float32Array[], rate: number) => Float32Array[]) => {
    try { store.set({ busy: t(label) + '…' }); if (await processClip(clip.id, label, suffix, note, fn)) toast(`${t(label)}: ${t('processed copy created; original media kept (undo restores it).')}`, 'ok', 6000); }
    catch (e) { toast((e as Error).message, 'error'); } finally { store.set({ busy: undefined }); }
  };
  const w = runtime.wasm!;
  const denoise = () => run('Denoise', 'DN', `Spectral denoise: profile first ${noiseMs} ms, max reduction ${reduction} dB`, seg => { const nl = Math.min(seg[0].length, msToSamples(noiseMs, p.sampleRate)); return seg.map(ch => w.denoise(ch, 0, nl, reduction, 1.5)); });
  const dehum = (f0: number) => run('Dehum', `HUM${f0}`, `Notches at ${f0} Hz × 8 harmonics`, (seg, r) => seg.map(ch => w.dehum(ch, r, f0, 8, 30).out));
  const declick = () => { let n = 0; run('Declick', 'DC', 'Impulse detector (6× local residual) + Hermite repair', seg => seg.map(ch => { const r = w.declick(ch, 6, 64); n += r.clicks; return r.out; })).then(() => toast(`${n} ${t('clicks repaired')}`, 'info')); };
  const stretch = (ratio: number) => run('Time-stretch', `TS${Math.round(ratio * 100)}`, `WSOLA time-stretch ×${ratio.toFixed(3)}`, seg => seg.map(ch => w.timeStretch(ch, Math.max(1, Math.round(ch.length * ratio)))));
  const pitch = (semi: number) => run('Pitch shift', `P${semi > 0 ? '+' : ''}${semi}`, `Pitch shift ${semi} semitones (duration kept)`, seg => seg.map(ch => w.pitchShift(ch, semi)));
  const fit = fitRatio(p, clip.id);
  const matchEq = () => { const ref = originalReference(p, clip.id); if (!ref) { toast(t('Needs Original-track audio (≥ 0.1 s) under the cue or clip'), 'warn'); return; } run('Match EQ', 'MEQ', 'Match EQ to original (1/3-octave, ±12 dB, level-neutral)', (seg, r) => seg.map(ch => w.matchEq(ch, ref, r, 12).out)); };
  const dereverb = (rt: number) => run('Dereverb', `DR${rt}`, `Late-reverb suppression, RT60 ${rt} s, max 12 dB`, (seg, r) => seg.map(ch => w.dereverb(ch, r, rt, 12)));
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
      <div class="grid2" style={{ marginTop: '10px' }}>
        <div class="col small">
          <b>{t('Repair & timing')}</b>
          <div class="row">
            <Btn small onClick={() => dehum(50)}>{t('Dehum')} 50 Hz</Btn><Btn small onClick={() => dehum(60)}>{t('Dehum')} 60 Hz</Btn>
            <Btn small onClick={declick}>{t('Declick')}</Btn>
          </div>
          <div class="row">
            <Btn small title={t('Shape this clip’s tone towards the original dialogue under the same cue')} onClick={matchEq}>{t('Match EQ to original')}</Btn>
            <span class="muted">{t('Dereverb')}:</span>{[0.4, 0.8, 1.5].map(rt => <Btn small onClick={() => dereverb(rt)}>RT60 {rt}s</Btn>)}
          </div>
          <div class="row">
            <span class="muted">{t('Time-stretch')}:</span>
            {[0.9, 0.95, 1.05, 1.1].map(r => <Btn small onClick={() => stretch(r)}>×{r}</Btn>)}
            {fit && <Btn small kind="primary" disabled={fit.ratio < 0.75 || fit.ratio > 1.33} title={t('Fit take audio from cue start to clip end into the cue duration (0.75–1.33×)')} onClick={() => stretch(fit.ratio)}>{t('Fit to cue')} ×{fit.ratio.toFixed(2)}</Btn>}
          </div>
          <div class="row">
            <span class="muted">{t('Pitch')}:</span>
            {[-3, -1, 1, 3].map(sm => <Btn small onClick={() => pitch(sm)}>{sm > 0 ? '+' : ''}{sm} st</Btn>)}
          </div>
          <div class="muted">{t('All operations create a processed copy (WSOLA stretch/pitch can add artefacts on large ratios).')}</div>
        </div>
        <Spectrogram clip={clip} />
      </div>
    </Panel>
  );
}

function Spectrogram({ clip }: { clip: Clip }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!on) return;
    const c = ref.current; const w = runtime.wasm; const pcm = runtime.pcm.get(clip.mediaId);
    if (!c || !w || !pcm) return;
    const seg = pcm[0].subarray(clip.srcOffset, clip.srcOffset + clip.length);
    const sp = w.spectrogram(seg, 1024, Math.min(800, c.clientWidth || 600));
    if (!sp.frames) return;
    c.width = sp.frames; c.height = 256;
    const g = c.getContext('2d')!; const img = g.createImageData(sp.frames, 256);
    for (let x = 0; x < sp.frames; x++) for (let y = 0; y < 256; y++) {
      const bin = Math.floor(Math.pow(sp.bins, (255 - y) / 255)) - 1;  // log frequency axis
      const db = sp.data[x * sp.bins + Math.max(0, bin)];
      const v = Math.max(0, Math.min(1, (db + 100) / 90));
      const o = (y * sp.frames + x) * 4;
      img.data[o] = Math.round(255 * Math.min(1, v * 1.6)); img.data[o + 1] = Math.round(255 * Math.max(0, v * 1.4 - 0.4)); img.data[o + 2] = Math.round(255 * Math.max(0, 0.6 - v) * (v > 0.05 ? 1 : 0.3)); img.data[o + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  }, [on, clip.id, clip.mediaId, clip.srcOffset, clip.length]);
  return <div class="col small"><div class="row"><b>{t('Spectrogram')}</b><Btn small pressed={on} onClick={() => setOn(!on)}>{on ? t('Hide') : t('Show')}</Btn></div>
    {on && <canvas ref={ref} data-testid="spectrogram" style={{ width: '100%', height: '160px', imageRendering: 'pixelated', borderRadius: '6px', border: '1px solid var(--border)' }} />}
    {on && <div class="muted">{t('Log frequency axis 20 Hz–24 kHz, −100…−10 dBFS')}</div>}</div>;
}
