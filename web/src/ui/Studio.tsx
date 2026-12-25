import { useEffect, useRef, useState } from 'preact/hooks';
import { store, useStore, edit, runtime, startTake, stopTake, playRange, seek, importTakeFile, toast, getVideoUrl, openMic, alignTake, getMediaBlob } from '../app/store';
import * as E from '../core/edit';
import { byId, cueText, Cue, Project } from '../core/model';
import { samplesToTimecode, FPS, msToSamples, formatClock } from '../core/time';
import { useTransport } from './hooks';
import { Btn, Panel, Meter, Stars, TextIn, Select, Badge, Empty } from './widgets';
import { pickFiles } from '../app/media';
import { t } from './i18n';
import { Timeline } from './Timeline';
import { lengthCheck } from '../core/takeqc';
import { nextToRecord } from '../core/actorscript';
import { issueText, scoreClass } from './takeIssues';
import { thumbFor, ensureThumbs, onThumbs } from '../app/thumbs';

/** Object URL for a compressed audio media item (long-film background), loaded from storage. */
function useAltAudioUrl(id?: string): string | undefined {
  const [u, setU] = useState<string>();
  useEffect(() => {
    let url: string | undefined, dead = false;
    if (id) getMediaBlob(id).then(b => { if (b && !dead) { url = URL.createObjectURL(b); setU(url); } });
    else setU(undefined);
    return () => { dead = true; if (url) URL.revokeObjectURL(url); };
  }, [id]);
  return u;
}

export function currentCue(p: Project, pos: number): Cue | undefined {
  return p.cues.find(c => pos >= c.start && pos < c.end);
}

export function VideoPanel({ showCountdown = true }: { showCountdown?: boolean }) {
  const p = useStore(s => s.project)!;
  const url = useStore(s => s.videoUrl) ?? (p.video ? getVideoUrl(p.video.mediaId) : undefined);
  const rec = useStore(s => s.rec);
  const ref = useRef<HTMLVideoElement>(null);
  const element = p.video?.audioMode === 'element';
  const altUrl = useAltAudioUrl(element ? p.video?.altAudioId : undefined);
  const aref = useRef<HTMLAudioElement>(null);
  useEffect(() => { runtime.attachVideo(ref.current, p.video?.offset ?? 0, element && !altUrl, p.video?.volume ?? 1); return () => runtime.attachVideo(null); }, [url, p.video?.offset, element, altUrl, p.video?.volume]);
  useEffect(() => { runtime.attachAltAudio(altUrl ? aref.current : null, p.video?.volume ?? 1); return () => runtime.attachAltAudio(null); }, [altUrl, p.video?.volume]);
  const pos = useTransport(s => Math.floor(s.pos / 2400));  // 50 ms resolution for overlays
  const samplePos = pos * 2400;
  const recCue = rec.active ? byId(p.cues, rec.cueId) : undefined;
  const sub = p.cues.find(c => samplePos >= c.start && samplePos < c.end) ?? p.subtitles.find(s => samplePos >= s.start && samplePos < s.end);
  const text = sub ? ('original' in sub ? cueText(sub) : sub.text) : '';
  let count: number | null = null;
  if (showCountdown && recCue && p.settings.countdown) {
    const left = (recCue.start - samplePos) / p.sampleRate;
    if (left > 0 && left <= 3) count = Math.ceil(left);
  }
  return (
    <div class="videobox">
      {url ? <video ref={ref} src={url} playsInline preload="auto" aria-label={t('Video reference')} /> :
        <div class="novideo">{t('No video. Import a video file (MP4/WebM) by drag & drop or Import.')}<br /><small>{t('Recording works without video too.')}</small></div>}
      {altUrl && <audio ref={aref} src={altUrl} preload="auto" />}
      {text && <div class="subov" data-testid="subtitle-overlay">{text}</div>}
      {count !== null && <div class="countdown" data-testid="countdown" key={count}>{count}</div>}
      {rec.active && <div class="recdot">● REC</div>}
    </div>
  );
}

/** Rythmo band: cue text scrolls right-to-left across a fixed sync bar; text width = cue duration. */
export function RythmoBand() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => runtime.subscribe(s => {
    const c = ref.current; const p = store.state.project;
    if (!c || !p) return;
    const dpr = devicePixelRatio || 1;
    const w = c.clientWidth, h = c.clientHeight;
    if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(c);
    g.fillStyle = css.getPropertyValue('--bg') || '#101216'; g.fillRect(0, 0, w, h);
    const pxPerSec = 160, bar = w * 0.25, rate = p.sampleRate;
    const x0 = (pos: number) => bar + ((pos - s.pos) / rate) * pxPerSec;
    for (const cue of p.cues) {
      const a = x0(cue.start), b = x0(cue.end);
      if (b < 0 || a > w) continue;
      const ch = byId(p.characters, cue.characterId);
      g.fillStyle = (ch?.color ?? '#d6a36c') + '33'; g.fillRect(a, 6, b - a, h - 12);
      g.fillStyle = ch?.color ?? '#d6a36c'; g.fillRect(a, 6, 2, h - 12);
      const txt = cueText(cue) || '…';
      g.save(); g.beginPath(); g.rect(a, 0, b - a, h); g.clip();
      g.font = `600 ${Math.round(h * 0.42)}px system-ui, sans-serif`;
      const tw = g.measureText(txt).width;
      const sx = Math.max(0.3, Math.min(3, (b - a - 8) / Math.max(1, tw)));
      g.translate(a + 4, h * 0.66); g.scale(sx, 1);
      g.fillStyle = css.getPropertyValue('--text') || '#fff'; g.fillText(txt, 0, 0);
      g.restore();
    }
    g.fillStyle = css.getPropertyValue('--err') || '#d75b60'; g.fillRect(bar - 1, 0, 3, h);
  }), []);
  return <canvas ref={ref} class="rythmo" aria-label={t('Rythmo band')} />;
}

function TakeList({ cue }: { cue: Cue }) {
  const p = useStore(s => s.project)!;
  const takes = p.takes.filter(tk => tk.cueId === cue.id);
  if (!takes.length) return <div class="muted small">{t('No takes yet')}</div>;
  return (
    <div class="takes" data-testid="takes">
      {takes.map(tk => {
        const clip = byId(p.clips, tk.clipId);
        const media = byId(p.media, tk.mediaId);
        return (
          <div class={`take ${cue.selectedTakeId === tk.id ? 'sel' : ''}`}>
            <Btn small pressed={cue.selectedTakeId === tk.id} title={t('Use this take (comp)')} onClick={() => edit('Select take', d => E.selectTake(d, cue.id, tk.id))}>T{tk.number}</Btn>
            <Btn small icon title={t('Fit to the line (time-stretch, pitch kept)')} data-testid="fit-take" onClick={async () => { const { fitTakeToCue, assessAndPick } = await import('../app/autoprep'); const f = await fitTakeToCue(tk.id); if (f) { await assessAndPick(tk.id); toast(`↔ ×${f.factor.toFixed(3)}`, 'ok'); } else toast(t('Already fits the line'), 'info'); }}>↔</Btn>
            {tk.qc && <span class={`qc-score ${scoreClass(tk.qc.score)}`} title={tk.qc.issues.map(issueText).join(' · ') || t('fits the line, clean sound')} data-testid="take-score">{tk.qc.score}</span>}
            <div class="small">
              {tk.qc && tk.qc.issues.length > 0 && <div class="qc-issues">{tk.qc.issues.slice(0, 2).map(i => <span class={`qc-issue sev${i.severity}`}>{issueText(i)}</span>)}</div>}
              <Stars value={tk.rating} onChange={v => edit('Rate take', d => E.setTakeProps(d, tk.id, { rating: v }))} />
              <span class="muted"> {media ? formatClock(media.frames, p.sampleRate) : '—'} · {tk.input === 'simulated' ? <span class="demo-label">SIMULATED INPUT</span> : t(tk.input)} {tk.status !== 'new' ? '· ' + t(tk.status) : ''}</span>
            </div>
            <div class="row" style={{ gap: '4px' }}>
              <Btn small icon title={t('Play take')} onClick={() => clip && playRange(clip.start, clip.start + clip.length)}>▶</Btn>
              <Btn small icon title={t('Align speech onset to cue start')} onClick={() => alignTake(tk.id)}>⇤</Btn>
              <Btn small icon title={t('Approve')} onClick={() => edit('Approve take', d => E.setTakeProps(d, tk.id, { status: 'approved' }))}>✓</Btn>
              <Btn small icon title={t('Reject')} onClick={() => edit('Reject take', d => E.setTakeProps(d, tk.id, { status: 'rejected' }))}>✕</Btn>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Shown before recording: warns when the line is likely too long to say within the cue. */
const hiddenHints = new Set<string>();
function LengthHint({ text, sec }: { text: string; sec: number }) {
  const [, bump] = useState(0);
  const w = text ? lengthCheck(text, sec) : null;
  if (!w || hiddenHints.has(text)) return null;
  return <div class="len-hint" data-testid="length-hint" role="note"><button class="toast-x" aria-label={t('Close')} onClick={() => { hiddenHints.add(text); bump(x => x + 1); }}>✕</button>⏱ {t('This line probably does not fit')}: ~{w.needSec.toFixed(1)} {t('s')} {t('of speech for')} {sec.toFixed(1)} {t('s')} — {t('shorten it by about')} {w.shortenPct}% {t('(write the shorter version in “Adapted line”)')}</div>;
}

export function CueCard() {
  const p = useStore(s => s.project)!;
  const sel = useStore(s => s.sel);
  const rec = useStore(s => s.rec);
  const mic = useStore(s => s.mic);
  const followPos = useTransport(s => (s.playing ? currentCue(store.state.project!, s.pos)?.id : undefined));
  const cue = byId(p.cues, rec.active ? rec.cueId : sel.cueId ?? followPos) ?? p.cues[0];
  const f = FPS[p.fps];
  if (!cue) return <Panel title={t('Cue')}><Empty>{t('No cues yet. Add a cue at the playhead, import subtitles, or use “Suggest cues” in Script.')}<div style={{ marginTop: '10px' }}><Btn kind="primary" onClick={() => addCueAtPlayhead()}>{t('Add cue at playhead')}</Btn></div></Empty></Panel>;
  const ch = byId(p.characters, cue.characterId);
  const go = (dir: 1 | -1) => { const n = E.nextCue(p, cue.id, dir); if (n) { store.set({ sel: { ...sel, cueId: n.id } }); seek(Math.max(0, n.start - msToSamples(p.settings.preRollMs, p.sampleRate))); } };
  const preroll = msToSamples(p.settings.preRollMs, p.sampleRate);
  return (
    <Panel class="cuecard" title={`${t('Cue')} ${String(cue.number).padStart(3, '0')}`} extra={<span class="mono small">{samplesToTimecode(cue.start, p.sampleRate, f)} → {samplesToTimecode(cue.end, p.sampleRate, f)}</span>}>
      <div class="row">
        <span class={`st ${cue.status}`} /> <span class="muted small">{t(cue.status)}</span>
        <div style={{ minWidth: '140px' }}>
          <Select label={t('Character')} value={cue.characterId ?? ''} options={[['', t('— character —')], ...p.characters.map(c => [c.id, c.name] as [string, string])]} onChange={v => edit('Assign character', d => E.updateCue(d, cue.id, { characterId: v || undefined }))} />
        </div>
        {ch?.actor && <span class="muted small">{t('Actor')}: {ch.actor}</span>}
        {cue.emotion && <span class="badge partial">{cue.emotion}</span>}
      </div>
      <div class="line" data-testid="cue-line" style={{ color: ch?.color }}>{cueText(cue) || <span class="muted">{t('(no text)')}</span>}</div>
      {cue.original && cueText(cue) !== cue.original && <div class="orig">{t('Original')}: {cue.original}</div>}
      <LengthHint text={cueText(cue)} sec={(cue.end - cue.start) / p.sampleRate} />
      <div class="grid2" style={{ marginTop: '8px' }}>
        <TextIn value={cue.adapted} placeholder={t('Adapted line (lip-sync)')} onCommit={v => edit('Edit adapted', d => E.updateCue(d, cue.id, { adapted: v }))} />
        <TextIn value={cue.notes} placeholder={t('Director notes')} onCommit={v => edit('Edit notes', d => E.updateCue(d, cue.id, { notes: v }))} />
      </div>
      <div class="row" style={{ marginTop: '10px' }}>
        <Btn icon title={t('Previous cue')} onClick={() => go(-1)}>⏮</Btn>
        <Btn title={t('Play cue with pre-roll')} onClick={() => playRange(cue.start - preroll, cue.end + msToSamples(p.settings.postRollMs, p.sampleRate))}>▶ {t('Cue')}</Btn>
        <Btn pressed={p.settings.loopCue} title={t('Loop cue')} onClick={() => { edit('Loop cue', d => { d.settings.loopCue = !d.settings.loopCue; }); runtime.setLoop(!p.settings.loopCue ? { start: Math.max(0, cue.start - preroll), end: cue.end + msToSamples(p.settings.postRollMs, p.sampleRate) } : null); }}>⟲</Btn>
        {!rec.active
          ? <Btn kind="rec" data-testid="rec" title={t('Record take (R)')} onClick={() => startTake(cue.id)}>● {t('REC')}</Btn>
          : <Btn kind="rec" class="on" data-testid="stop-rec" onClick={() => stopTake()}>■ {t('STOP')}</Btn>}
        <Btn icon title={t('Next cue')} onClick={() => go(1)}>⏭</Btn>
        <span class="spacer" />
        <label class="small row" style={{ gap: '4px' }} title={t('Record all lines of')}>{t('Record all lines of')}
          <select data-testid="record-for" value={store.state.recordFor ?? ''} onChange={e => { const v = (e.target as HTMLSelectElement).value || undefined; store.set({ recordFor: v }); if (v) { const n = nextToRecord(p, -1, v); if (n) { store.set({ sel: { ...store.state.sel, cueId: n.id } }); toast(t('Next line of {name} is selected').replace('{name}', byId(p.characters, v)?.name ?? ''), 'info'); } } }}>
            <option value="">{t('any character')}</option>{p.characters.map(c => <option value={c.id}>{c.name}</option>)}
          </select></label>
        <Btn small title={t('Import a WAV/audio file as a take')} onClick={async () => { const [f2] = await pickFiles('audio/*,.wav'); if (f2) importTakeFile(cue.id, f2); }}>⤒ {t('Import take')}</Btn>
      </div>
      <div class="row small" style={{ marginTop: '8px' }}>
        {mic.open
          ? <><span class="muted">{t('Input')}: {mic.label}</span>{mic.simulated && <Badge kind="demo" />}<div style={{ flex: 1, minWidth: '80px' }}><Meter get={s => s.inputPeak} /></div></>
          : <><span class="muted">{mic.error ? mic.error : t('Microphone closed')}</span><Btn small onClick={() => openMic()}>{t('Open microphone')}</Btn></>}
      </div>
      <h3 style={{ marginTop: '12px' }}>{t('Takes')}</h3>
      <TakeList cue={cue} />
    </Panel>
  );
}

export function addCueAtPlayhead() {
  const p = store.state.project; if (!p) return;
  const pos = Math.round(runtime.position);
  const s = E.snap(p, pos);
  let created: string | undefined;
  edit('Add cue', d => { created = E.addCue(d, s, s + 2 * d.sampleRate, { characterId: store.state.sel.cueId ? byId(d.cues, store.state.sel.cueId)?.characterId : undefined }).id; });
  if (created) store.set({ sel: { ...store.state.sel, cueId: created } });
}

export function CueList() {
  const p = useStore(s => s.project)!;
  const [, bump] = useState(0);
  const bg = useStore(s => s.bgTask);
  useEffect(() => onThumbs(() => bump(x => x + 1)), []);
  useEffect(() => { if (!bg) ensureThumbs(); }, [p.cues.length, p.video?.mediaId, bg]);
  const sel = useStore(s => s.sel);
  const [filter, setFilter] = useState('');
  const playing = useTransport(s => (s.playing ? currentCue(store.state.project!, s.pos)?.id : undefined));
  const list = p.cues.filter(c => !filter || c.characterId === filter);
  const done = p.cues.filter(c => c.status === 'approved').length;
  return (
    <Panel title={`${t('Cues')} (${done}/${p.cues.length} ${t('approved')})`} extra={<Btn small onClick={addCueAtPlayhead}>+ {t('Cue')}</Btn>}>
      <Select label={t('Filter by character')} value={filter} options={[['', t('All characters')], ...p.characters.map(c => [c.id, c.name] as [string, string])]} onChange={setFilter} />
      <div class="cuelist" style={{ marginTop: '6px', maxHeight: '42vh' }}>
        {list.map(c => {
          const ch = byId(p.characters, c.characterId);
          return (
            <div class={`cueitem ${sel.cueId === c.id ? 'sel' : ''}`} style={playing === c.id ? { background: 'var(--elevated)' } : undefined} onClick={() => { store.set({ sel: { ...sel, cueId: c.id } }); seek(Math.max(0, c.start - msToSamples(p.settings.preRollMs, p.sampleRate))); }}>
              <span class="n">{String(c.number).padStart(3, '0')}</span>
              {p.video && (() => { const u = thumbFor(p.video!.mediaId, Math.max(0, (c.start - p.video!.offset) / p.sampleRate)); return u ? <img class="cue-thumb" src={u} alt="" loading="lazy" /> : <span class="cue-thumb skeleton" aria-hidden="true" />; })()}
              <div style={{ minWidth: 0 }}>
                <div class="small" style={{ color: ch?.color ?? 'var(--text2)' }}>{ch?.name ?? '—'} <span class="muted mono">{formatClock(c.start, p.sampleRate)}</span></div>
                <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cueText(c) || <span class="muted">…</span>}</div>
              </div>
              <span class={`st ${c.status}`} title={t(c.status)} />
            </div>
          );
        })}
        {!list.length && <div class="muted small">{t('No cues')}</div>}
      </div>
    </Panel>
  );
}

export function Studio() {
  const simple = useStore(s => s.ui === 'simple');
  return (
    <div class="studio">
      <div class="col">
        <VideoPanel />
        <RythmoBand />
        <CueCard />
      </div>
      <div class="col">
        <CueList />
        {!simple && <SyncPanel />}
      </div>
      <div class="bottom"><Timeline compact /></div>
    </div>
  );
}

function SyncPanel() {
  const p = useStore(s => s.project)!;
  const [d, setD] = useState(runtime.drift);
  useEffect(() => { const id = setInterval(() => setD({ ...runtime.drift }), 500); return () => clearInterval(id); }, []);
  return (
    <Panel title={t('Sync & latency')}>
      <div class="small muted">{t('Audio is the master clock (AudioWorklet sample counter); video follows.')}</div>
      <div class="grid2 small" style={{ marginTop: '6px' }}>
        <div>{t('A/V drift mean')}: <b class="mono">{d.samples ? d.meanMs.toFixed(1) + ' ms' : '—'}</b></div>
        <div>{t('A/V drift max')}: <b class="mono">{d.samples > 30 ? d.maxMs.toFixed(1) + ' ms' : '—'}</b></div>
        <div>{t('Hard resyncs')}: <b class="mono">{d.hardSeeks}</b></div>
        <div>{t('Output latency')}: <b class="mono">{(runtime.outputLatencySec * 1000).toFixed(1)} ms</b></div>
        <div>{t('Take latency comp.')}: <b class="mono">{p.settings.latencyMs.toFixed(1)} ms</b></div>
        <div>{t('Pre-roll')}: <b class="mono">{p.settings.preRollMs} ms</b></div>
      </div>
      <div class="small muted" style={{ marginTop: '6px' }}>{t('Measured on this PC/browser only; not a phone measurement.')}</div>
    </Panel>
  );
}

export { toast };
