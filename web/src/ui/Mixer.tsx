import { useEffect, useRef, useState } from 'preact/hooks';
import { store, useStore, edit, runtime, toast } from '../app/store';
import * as E from '../core/edit';
import { byId, Track, Project, projectEnd } from '../core/model';
import { FX, FX_PRESETS, applyPreset, EQ_TYPES, fxDefaults } from '../engine/fxparams';
import { chainResponseDb } from '../core/biquad';
import { renderProject } from '../engine/render';
import { Btn, Panel, Slider, Knob, Meter, Select, fmtDb, Badge } from './widgets';
import { t } from './i18n';
import { LOUDNESS_PROFILES } from '../core/qc';
import { AutoMode, AutoPass, AutoPt, mergePass, valueAt, AUTO_MIN_DB, AUTO_MAX_DB, PAN_LANE, VOLUME_LANE } from '../core/autowrite';

/** One automation pass per track and lane while playing: control moves are written into the curve (one undo step). */
type LaneId = 'vol' | 'pan';
interface Session { trackId: string; lane: LaneId; base: AutoPt[]; pass: AutoPass; seg: AutoPt[] | null; lastCommit: number }
const sessions = new Map<string, Session>();
let sessionTimer: ReturnType<typeof setInterval> | null = null;
const keyOf = (trackId: string, lane: LaneId) => trackId + ':' + lane;
/** Current curve of a lane as {pos, db} points (pan values are carried in `db`). */
function laneCurve(tr: Track, lane: LaneId): AutoPt[] {
  if (lane === 'vol') return tr.automation ?? [];
  return tr.panAutomation?.length ? tr.panAutomation.map(p => ({ pos: p.pos, db: p.pan })) : [{ pos: 0, db: tr.pan }];
}
function commit(s: Session, end: number) {
  const p = store.state.project; if (!p) return;
  const pts = mergePass(s.base, { ...s.pass, end }, p.sampleRate, s.lane === 'pan' ? PAN_LANE : VOLUME_LANE);
  edit(s.lane === 'pan' ? 'Write pan automation' : 'Write automation', d => {
    if (s.lane === 'pan') E.setPanAutomation(d, s.trackId, pts.map(x => ({ pos: x.pos, pan: x.db }))); else E.setAutomation(d, s.trackId, pts);
  }, 'autowrite:' + s.trackId + ':' + s.lane + ':' + s.pass.start);
  s.lastCommit = performance.now();
}
function ensureTimer() {
  if (sessionTimer) return;
  sessionTimer = setInterval(() => {
    for (const [k, s] of [...sessions]) {
      if (!runtime.playing) { commit(s, Math.max(s.pass.start, s.pass.end)); sessions.delete(k); toast(t(s.lane === 'pan' ? 'Pan automation written' : 'Volume automation written'), 'ok', 3000); continue; }
      s.pass.end = Math.round(runtime.audiblePosition);
      if (s.pass.mode !== 'touch' || s.seg) commit(s, s.pass.end);
    }
    if (!sessions.size && sessionTimer) { clearInterval(sessionTimer); sessionTimer = null; }
  }, 150);
}
function autoTouch(tr: Track, lane: LaneId, mode: Exclude<AutoMode, 'off'>, v: number) {
  if (!runtime.playing) { toast(t('Start playback, then move the control to write automation'), 'info', 4000); return; }
  const pos = Math.round(runtime.audiblePosition);
  let s = sessions.get(keyOf(tr.id, lane));
  if (!s) { s = { trackId: tr.id, lane, base: [...laneCurve(tr, lane)], pass: { mode, start: pos, end: pos, startDb: v, segments: [] }, seg: null, lastCommit: 0 }; sessions.set(keyOf(tr.id, lane), s); }
  if (!s.seg) { s.seg = [{ pos, db: v }]; s.pass.segments.push(s.seg); }
  ensureTimer();
}
function autoMove(tr: Track, lane: LaneId, mode: Exclude<AutoMode, 'off'>, v: number) {
  let s = sessions.get(keyOf(tr.id, lane));
  if (!s?.seg) { autoTouch(tr, lane, mode, v); s = sessions.get(keyOf(tr.id, lane)); if (!s?.seg) return; }
  s.seg.push({ pos: Math.round(runtime.audiblePosition), db: v });
  if (performance.now() - s.lastCommit > 80) commit(s, Math.round(runtime.audiblePosition));
}
function autoRelease(tr: Track, lane: LaneId) { const s = sessions.get(keyOf(tr.id, lane)); if (s) { s.seg = null; if (s.pass.mode === 'touch') commit(s, Math.round(runtime.audiblePosition)); } }
/** Value under the playhead (follows the curve while the control is not held). */
function useLaneValue(tr: Track, lane: LaneId): [number, (v: number) => void] {
  const [v, setV] = useState(() => valueAt(laneCurve(tr, lane), runtime.position));
  useEffect(() => { const h = setInterval(() => {
    const s = sessions.get(keyOf(tr.id, lane));
    const cur = byId(store.state.project?.tracks ?? [], tr.id);
    if (cur && !s?.seg && !(s && s.pass.mode !== 'touch')) setV(valueAt(laneCurve(cur, lane), runtime.audiblePosition));
  }, 100); return () => clearInterval(h); }, [tr.id, lane]);
  return [v, setV];
}

function AutoPan({ tr, mode }: { tr: Track; mode: Exclude<AutoMode, 'off'> }) {
  const [v, setV] = useLaneValue(tr, 'pan');
  return <Knob testid="auto-pan" label={`${t('Pan')} (${t('automation')})`} value={v} min={-1} max={1}
    onStart={x => autoTouch(tr, 'pan', mode, x)} onEnd={() => autoRelease(tr, 'pan')}
    onInput={x => { const r = Math.round(x * 100) / 100; setV(r); autoMove(tr, 'pan', mode, r); }} />;
}

function AutoFader({ tr, mode }: { tr: Track; mode: Exclude<AutoMode, 'off'> }) {
  const [v, setV] = useLaneValue(tr, 'vol');
  return <input class="vfader auto" type="range" min={AUTO_MIN_DB} max={AUTO_MAX_DB} step={0.1} value={v} data-testid="auto-fader" aria-label={`${tr.name} ${t('volume automation')}`}
    onPointerDown={e => autoTouch(tr, 'vol', mode, Number((e.target as HTMLInputElement).value))}
    onInput={e => { const db = Number((e.target as HTMLInputElement).value); setV(db); autoMove(tr, 'vol', mode, db); }}
    onPointerUp={() => autoRelease(tr, 'vol')} onPointerCancel={() => autoRelease(tr, 'vol')} onKeyUp={() => autoRelease(tr, 'vol')} />;
}

type Target = { kind: 'track'; id: string } | { kind: 'master' } | { kind: 'bus'; index: number };

function getFx(p: Project, tg: Target) { return tg.kind === 'master' ? p.master.fx : tg.kind === 'bus' ? p.buses[tg.index].fx : byId(p.tracks, tg.id)?.fx ?? fxDefaults(); }
function setFx(tg: Target, label: string, fn: (fx: number[]) => void, key?: string) {
  edit(label, d => { const fx = tg.kind === 'master' ? d.master.fx : tg.kind === 'bus' ? d.buses[tg.index].fx : byId(d.tracks, tg.id)!.fx; fn(fx); }, key);
}

function Strip({ tr, index, selected }: { tr: Track; index: number; selected: boolean }) {
  const mode: AutoMode = store.state.autoModes?.[tr.id] ?? 'off';
  return (
    <div class={`strip ${selected ? 'sel' : ''}`} style={{ '--c': tr.color }} data-testid={`strip-${index}`}>
      <div class="nm" title={tr.name}>{tr.name}</div>
      <Btn small kind={tr.fx[FX.BYPASS] > 0.5 ? '' : 'primary'} onClick={() => store.set({ sel: { ...store.state.sel, fxTrack: tr.id, trackId: tr.id } })}>FX {countFx(tr.fx)}</Btn>
      {mode === 'off'
        ? <Knob label={t('Pan')} value={tr.pan} min={-1} max={1} onInput={v => edit('Pan', d => E.updateTrack(d, tr.id, { pan: Math.round(v * 100) / 100 }), 'pan:' + tr.id)} />
        : <AutoPan tr={tr} mode={mode} />}
      <span class="small mono muted">{tr.panAutomation?.length ? '〰' : tr.pan === 0 ? 'C' : tr.pan < 0 ? `L${Math.round(-tr.pan * 100)}` : `R${Math.round(tr.pan * 100)}`}</span>
      <div class="fadercol">
        {mode === 'off'
          ? <input class="vfader" type="range" min={-60} max={12} step={0.1} value={tr.gainDb} aria-label={`${tr.name} ${t('volume')}`}
              onInput={e => edit('Track volume', d => E.updateTrack(d, tr.id, { gainDb: Number((e.target as HTMLInputElement).value) }), 'vol:' + tr.id)}
              onDblClick={() => edit('Track volume', d => E.updateTrack(d, tr.id, { gainDb: 0 }))} />
          : <AutoFader tr={tr} mode={mode} />}
        <Meter vertical get={s => (s.meters ? Math.max(s.meters[index * 4], s.meters[index * 4 + 1]) : 0)} />
      </div>
      <span class="mono small">{mode === 'off' ? `${fmtDb(tr.gainDb)} dB` : `〰 ${t('auto')}`}</span>
      <select class="small" data-testid={`auto-mode-${index}`} value={mode} title={t('Automation of volume (fader) and pan (knob): Touch writes while you hold the control, Latch keeps the last value until stop, Write overwrites the whole pass')}
        onChange={e => store.set({ autoModes: { ...(store.state.autoModes ?? {}), [tr.id]: (e.target as HTMLSelectElement).value as AutoMode } })}>
        <option value="off">{t('Fader')}</option><option value="touch">Touch</option><option value="latch">Latch</option><option value="write">Write</option>
      </select>
      <div class="row" style={{ gap: '3px', justifyContent: 'center' }}>
        <Btn small class="m" pressed={tr.mute} onClick={() => edit('Mute', d => E.updateTrack(d, tr.id, { mute: !tr.mute }))}>M</Btn>
        <Btn small class="s" pressed={tr.solo} onClick={() => edit('Solo', d => E.updateTrack(d, tr.id, { solo: !tr.solo }))}>S</Btn>
        <Btn small pressed={tr.phase} title={t('Phase invert')} onClick={() => edit('Phase', d => E.updateTrack(d, tr.id, { phase: !tr.phase }))}>Ø</Btn>
      </div>
      <GrReadout index={index} />
      <div class="row" style={{ gap: '4px', justifyContent: 'center' }}>
        {[0, 1].map(b => { const v = tr.sends?.[b] ?? -120; return <div style={{ textAlign: 'center' }}>
          <Knob size={30} label={`${t('Send')} ${'AB'[b]}`} value={Math.max(-60, v)} min={-60} max={6} onInput={nv => edit('Send level', d => { const x = byId(d.tracks, tr.id)!; const sd: [number, number] = [...(x.sends ?? [-120, -120])] as [number, number]; sd[b] = nv <= -59.5 ? -120 : Math.round(nv * 10) / 10; x.sends = sd; }, `send:${tr.id}:${b}`)} />
          <div class="small mono muted">{'AB'[b]} {v <= -96 ? 'off' : v.toFixed(0)}</div></div>; })}
      </div>
      {tr.kind !== 'dialogue' && <Btn small title={t('Duck this track under dialogue takes (volume automation)')} onClick={() => edit('Auto-duck', d => E.setAutomation(d, tr.id, E.duckingPoints(d, tr.id)))}>{t('Duck')}</Btn>}
      {tr.automation?.length ? <Btn small kind="danger" title={t('Clear volume automation')} onClick={() => edit('Clear automation', d => E.setAutomation(d, tr.id, []))}>{t('auto')} ✕</Btn> : null}
      {tr.panAutomation?.length ? <Btn small kind="danger" data-testid="clear-pan-auto" title={t('Clear pan automation')} onClick={() => edit('Clear pan automation', d => E.setPanAutomation(d, tr.id, []))}>{t('Pan')} 〰 ✕</Btn> : null}
    </div>
  );
}

function GrReadout({ index }: { index: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => runtime.subscribe(s => { if (ref.current && s.meters) { const gr = s.meters[index * 4 + 3]; ref.current.textContent = gr < -0.1 ? `GR ${gr.toFixed(1)}` : 'GR 0'; } }), []);
  return <span ref={ref} class="small mono muted">GR 0</span>;
}

const countFx = (fx: number[]) => [FX.HP_ON, FX.LP_ON, FX.EQ1_ON, FX.EQ2_ON, FX.EQ3_ON, FX.EQ4_ON, FX.GATE_ON, FX.DS_ON, FX.COMP_ON, FX.SAT_ON, FX.DLY_ON, FX.REV_ON, FX.LIM_ON, FX.DC_ON].filter(i => fx[i] > 0.5).length || '';

export function Mixer() {
  const p = useStore(s => s.project)!;
  const sel = useStore(s => s.sel);
  const nT = p.tracks.length;
  const busTarget: Target | null = sel.fxTrack === 'busA' ? { kind: 'bus', index: 0 } : sel.fxTrack === 'busB' ? { kind: 'bus', index: 1 } : null;
  const target: Target = busTarget ? busTarget : sel.fxTrack === 'master' || !sel.fxTrack || !byId(p.tracks, sel.fxTrack) ? (sel.fxTrack === 'master' ? { kind: 'master' } : p.tracks[0] ? { kind: 'track', id: p.tracks[0].id } : { kind: 'master' }) : { kind: 'track', id: sel.fxTrack };
  return (
    <div class="col">
      <div class="mixer">
        {p.tracks.map((tr, i) => <Strip tr={tr} index={i} selected={target.kind === 'track' && target.id === tr.id} />)}
        {p.buses.map((b, bi) => (
          <div class={`strip ${target.kind === 'bus' && target.index === bi ? 'sel' : ''}`} style={{ '--c': 'var(--info)' }} data-testid={`bus-${bi}`}>
            <div class="nm" title={b.name}>{b.name}</div>
            <Btn small kind="primary" onClick={() => store.set({ sel: { ...sel, fxTrack: bi ? 'busB' : 'busA' } })}>FX {countFx(b.fx)}</Btn>
            <div style={{ height: '62px' }} />
            <div class="fadercol">
              <input class="vfader" type="range" min={-60} max={12} step={0.1} value={b.gainDb} aria-label={`${b.name} ${t('volume')}`} onInput={e => edit('Bus volume', d => { d.buses[bi].gainDb = Number((e.target as HTMLInputElement).value); }, 'bus' + bi)} />
              <Meter vertical get={s => (s.meters ? Math.max(s.meters[100 + bi * 2], s.meters[101 + bi * 2]) : 0)} />
            </div>
            <span class="mono small">{fmtDb(b.gainDb)} dB</span>
          </div>
        ))}
        <div class={`strip ${target.kind === 'master' ? 'sel' : ''}`} style={{ '--c': 'var(--text)' }}>
          <div class="nm">MASTER</div>
          <Btn small kind="primary" onClick={() => store.set({ sel: { ...sel, fxTrack: 'master' } })}>FX {countFx(p.master.fx)}</Btn>
          <div style={{ height: '62px' }} />
          <div class="fadercol">
            <input class="vfader" type="range" min={-60} max={12} step={0.1} value={p.master.gainDb} aria-label={t('Master volume')} onInput={e => edit('Master volume', d => { d.master.gainDb = Number((e.target as HTMLInputElement).value); }, 'mvol')} />
            <Meter vertical get={s => (s.meters ? s.meters[24 * 4] : 0)} />
            <Meter vertical get={s => (s.meters ? s.meters[24 * 4 + 1] : 0)} />
          </div>
          <span class="mono small">{fmtDb(p.master.gainDb)} dB</span>
        </div>
        {!nT && <div class="muted" style={{ padding: '20px' }}>{t('No tracks yet.')}</div>}
      </div>
      <FxEditor target={target} />
    </div>
  );
}

function EqCurve({ fx, fs }: { fx: number[]; fs: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const dpr = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
    c.width = w * dpr; c.height = h * dpr;
    const g = c.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(c);
    g.clearRect(0, 0, w, h);
    const fx2 = (x: number) => 20 * Math.pow(1000, x / w);
    const y = (db: number) => h / 2 - (db / 24) * (h / 2 - 6);
    g.strokeStyle = css.getPropertyValue('--grid'); g.lineWidth = 1; g.font = '10px sans-serif'; g.fillStyle = css.getPropertyValue('--text2');
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) { const x = (Math.log(f / 20) / Math.log(1000)) * w; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); g.fillText(f >= 1000 ? f / 1000 + 'k' : String(f), x + 2, h - 3); }
    for (const db of [-18, -12, -6, 0, 6, 12, 18]) { g.beginPath(); g.moveTo(0, y(db)); g.lineTo(w, y(db)); g.stroke(); if (db) g.fillText(`${db}`, 2, y(db) - 2); }
    g.strokeStyle = css.getPropertyValue('--accent'); g.lineWidth = 2; g.beginPath();
    for (let x = 0; x <= w; x++) { const d = Math.max(-30, Math.min(30, chainResponseDb(fx, fs, fx2(x)))); x ? g.lineTo(x, y(d)) : g.moveTo(x, y(d)); }
    g.stroke();
  }, [fx, fs]);
  return <canvas ref={ref} class="eqcanvas" aria-label={t('EQ response')} />;
}

function Mod({ title, on, onToggle, children }: { title: string; on: boolean; onToggle: (v: boolean) => void; children: any }) {
  return <div class={`fxmod ${on ? '' : 'off'}`}><h4><input type="checkbox" checked={on} onChange={e => onToggle((e.target as HTMLInputElement).checked)} aria-label={title} />{title}</h4>{children}</div>;
}

export function FxEditor({ target }: { target: Target }) {
  const p = useStore(s => s.project)!;
  const fx = getFx(p, target);
  const name = target.kind === 'master' ? 'MASTER' : target.kind === 'bus' ? p.buses[target.index].name : byId(p.tracks, target.id)?.name ?? '';
  const k = target.kind === 'master' ? 'master' : target.kind === 'bus' ? 'bus' + target.index : target.id;
  const set = (i: number, v: number) => setFx(target, 'FX parameter', f => { f[i] = v; }, `fx:${k}:${i}`);
  const on = (i: number) => fx[i] > 0.5;
  const tog = (i: number) => (v: boolean) => setFx(target, 'FX toggle', f => { f[i] = v ? 1 : 0; });
  const fs = p.sampleRate;
  const [ab, setAb] = useState<string>('');
  const matchLoudness = () => {
    if (!runtime.wasm || target.kind !== 'track') return;
    const end = Math.min(projectEnd(p), p.sampleRate * 60);
    if (end <= 0) return;
    const dry = structuredClone(p); byId(dry.tracks, target.id)!.fx[FX.BYPASS] = 1;
    const opts = { soloTrackId: target.id, ignoreMasterFx: true };
    const a = renderProject(runtime.wasm, dry, id => runtime.pcm.get(id), 0, end, opts).analysis;
    const b = renderProject(runtime.wasm, p, id => runtime.pcm.get(id), 0, end, opts).analysis;
    if (a.integratedLufs < -150 || b.integratedLufs < -150) { setAb(t('Not enough signal on this track to measure loudness.')); return; }
    const diff = a.integratedLufs - b.integratedLufs;
    setFx(target, 'Loudness-match FX', f => { f[FX.OUT_GAIN] = Math.max(-60, Math.min(24, f[FX.OUT_GAIN] + diff)); });
    setAb(`${t('Dry')} ${a.integratedLufs.toFixed(1)} LUFS, ${t('processed')} ${b.integratedLufs.toFixed(1)} LUFS → ${t('output gain')} ${diff >= 0 ? '+' : ''}${diff.toFixed(1)} dB`);
  };
  return (
    <Panel title={`FX — ${name}`} extra={<><Badge kind="real" /><span class="small muted">{t('C++ engine (wasm): same processing in preview and export')}</span></>}>
      <div class="row" style={{ marginBottom: '8px' }}>
        <div style={{ minWidth: '200px' }}>
          <Select label={t('Preset')} value="" options={[['', t('Load preset…')], ...FX_PRESETS.map(pr => [pr.id, `${pr.nameUa} / ${pr.name}`] as [string, string])]}
            onChange={id => { const pr = FX_PRESETS.find(x => x.id === id); if (pr) { setFx(target, `Preset ${pr.name}`, f => { const n = applyPreset(pr); n.forEach((v, i) => (f[i] = v)); }); toast(`${t('Preset')}: ${pr.name}`, 'ok'); } }} />
        </div>
        <Btn pressed={on(FX.BYPASS)} data-testid="fx-bypass" onClick={() => tog(FX.BYPASS)(!on(FX.BYPASS))}>{on(FX.BYPASS) ? 'A (bypass)' : 'B (FX on)'}</Btn>
        {target.kind === 'track' && <Btn onClick={matchLoudness} title={t('Measure dry vs processed loudness and compensate output gain for a fair A/B')}>{t('Loudness-match A/B')}</Btn>}
        <Btn onClick={() => setFx(target, 'Reset FX', f => fxDefaults().forEach((v, i) => (f[i] = v)))}>{t('Reset')}</Btn>
        <span class="small muted">{ab}</span>
      </div>
      <EqCurve fx={fx} fs={fs} />
      <div class="fx" style={{ marginTop: '8px' }}>
        <Mod title={t('High-pass')} on={on(FX.HP_ON)} onToggle={tog(FX.HP_ON)}><Slider label="Freq" value={fx[FX.HP_FREQ]} min={20} max={1000} step={1} unit=" Hz" onInput={v => set(FX.HP_FREQ, v)} /></Mod>
        <Mod title={t('Low-pass')} on={on(FX.LP_ON)} onToggle={tog(FX.LP_ON)}><Slider label="Freq" value={fx[FX.LP_FREQ]} min={1000} max={20000} step={10} unit=" Hz" onInput={v => set(FX.LP_FREQ, v)} /></Mod>
        {[0, 1, 2, 3].map(b => {
          const o = FX.EQ1_ON + b * 5;
          return <Mod title={`EQ ${b + 1}`} on={on(o)} onToggle={tog(o)}>
            <Select label="type" value={String(fx[o + 1])} options={EQ_TYPES.map((n, i) => [String(i), n] as [string, string])} onChange={v => set(o + 1, Number(v))} />
            <Slider label="Freq" value={fx[o + 2]} min={20} max={20000} step={1} unit=" Hz" onInput={v => set(o + 2, v)} />
            <Slider label="Gain" value={fx[o + 3]} min={-24} max={24} step={0.1} unit=" dB" onInput={v => set(o + 3, v)} />
            <Slider label="Q" value={fx[o + 4]} min={0.1} max={18} step={0.05} onInput={v => set(o + 4, v)} />
          </Mod>;
        })}
        <Mod title={t('Gate / expander')} on={on(FX.GATE_ON)} onToggle={tog(FX.GATE_ON)}>
          <Slider label="Threshold" value={fx[FX.GATE_THR]} min={-90} max={0} unit=" dB" onInput={v => set(FX.GATE_THR, v)} />
          <Slider label="Range" value={fx[FX.GATE_RANGE]} min={-80} max={0} unit=" dB" onInput={v => set(FX.GATE_RANGE, v)} />
          <Slider label="Hold" value={fx[FX.GATE_HOLD]} min={0} max={500} step={1} unit=" ms" onInput={v => set(FX.GATE_HOLD, v)} />
          <Slider label="Release" value={fx[FX.GATE_REL]} min={5} max={2000} step={1} unit=" ms" onInput={v => set(FX.GATE_REL, v)} />
        </Mod>
        <Mod title={t('De-esser')} on={on(FX.DS_ON)} onToggle={tog(FX.DS_ON)}>
          <Slider label="Freq" value={fx[FX.DS_FREQ]} min={2000} max={16000} step={10} unit=" Hz" onInput={v => set(FX.DS_FREQ, v)} />
          <Slider label="Threshold" value={fx[FX.DS_THR]} min={-60} max={0} unit=" dB" onInput={v => set(FX.DS_THR, v)} />
          <Slider label="Ratio" value={fx[FX.DS_RATIO]} min={1} max={20} onInput={v => set(FX.DS_RATIO, v)} />
        </Mod>
        <Mod title={t('Compressor')} on={on(FX.COMP_ON)} onToggle={tog(FX.COMP_ON)}>
          <Slider label="Threshold" value={fx[FX.COMP_THR]} min={-60} max={0} unit=" dB" onInput={v => set(FX.COMP_THR, v)} />
          <Slider label="Ratio" value={fx[FX.COMP_RATIO]} min={1} max={30} onInput={v => set(FX.COMP_RATIO, v)} />
          <Slider label="Attack" value={fx[FX.COMP_ATT]} min={0.1} max={200} unit=" ms" onInput={v => set(FX.COMP_ATT, v)} />
          <Slider label="Release" value={fx[FX.COMP_REL]} min={5} max={3000} step={1} unit=" ms" onInput={v => set(FX.COMP_REL, v)} />
          <Slider label="Knee" value={fx[FX.COMP_KNEE]} min={0} max={24} unit=" dB" onInput={v => set(FX.COMP_KNEE, v)} />
          <Slider label="Makeup" value={fx[FX.COMP_MAKEUP]} min={-12} max={24} unit=" dB" onInput={v => set(FX.COMP_MAKEUP, v)} />
        </Mod>
        <Mod title={t('Saturation')} on={on(FX.SAT_ON)} onToggle={tog(FX.SAT_ON)}>
          <Slider label="Drive" value={fx[FX.SAT_DRIVE]} min={0} max={36} unit=" dB" onInput={v => set(FX.SAT_DRIVE, v)} />
          <Slider label="Mix" value={fx[FX.SAT_MIX]} min={0} max={1} step={0.01} onInput={v => set(FX.SAT_MIX, v)} />
        </Mod>
        <Mod title={t('Delay')} on={on(FX.DLY_ON)} onToggle={tog(FX.DLY_ON)}>
          <Slider label="Time" value={fx[FX.DLY_TIME]} min={1} max={1990} step={1} unit=" ms" onInput={v => set(FX.DLY_TIME, v)} />
          <Slider label="Feedback" value={fx[FX.DLY_FB]} min={0} max={0.95} step={0.01} onInput={v => set(FX.DLY_FB, v)} />
          <Slider label="Mix" value={fx[FX.DLY_MIX]} min={0} max={1} step={0.01} onInput={v => set(FX.DLY_MIX, v)} />
        </Mod>
        <Mod title={t('Reverb')} on={on(FX.REV_ON)} onToggle={tog(FX.REV_ON)}>
          <Slider label="Size" value={fx[FX.REV_SIZE]} min={0} max={1} step={0.01} onInput={v => set(FX.REV_SIZE, v)} />
          <Slider label="Damp" value={fx[FX.REV_DAMP]} min={0} max={1} step={0.01} onInput={v => set(FX.REV_DAMP, v)} />
          <Slider label="Pre-delay" value={fx[FX.REV_PRE]} min={0} max={240} step={1} unit=" ms" onInput={v => set(FX.REV_PRE, v)} />
          <Slider label="Mix" value={fx[FX.REV_MIX]} min={0} max={1} step={0.01} onInput={v => set(FX.REV_MIX, v)} />
        </Mod>
        <Mod title={t('Limiter')} on={on(FX.LIM_ON)} onToggle={tog(FX.LIM_ON)}>
          <Slider label="Ceiling" value={fx[FX.LIM_CEIL]} min={-24} max={0} unit=" dB" onInput={v => set(FX.LIM_CEIL, v)} />
          <Slider label="Release" value={fx[FX.LIM_REL]} min={5} max={2000} step={1} unit=" ms" onInput={v => set(FX.LIM_REL, v)} />
        </Mod>
        <Mod title={t('Output / DC')} on={true} onToggle={() => {}}>
          <Slider label="Output" value={fx[FX.OUT_GAIN]} min={-60} max={24} unit=" dB" onInput={v => set(FX.OUT_GAIN, v)} />
          <label class="inline"><input type="checkbox" checked={on(FX.DC_ON)} onChange={e => tog(FX.DC_ON)((e.target as HTMLInputElement).checked)} />{t('DC removal')}</label>
        </Mod>
      </div>
      {target.kind === 'master' && <div class="small muted" style={{ marginTop: '8px' }}>{t('Loudness profile')}: {LOUDNESS_PROFILES.find(x => x.id === p.settings.loudnessProfile)?.note}</div>}
    </Panel>
  );
}
