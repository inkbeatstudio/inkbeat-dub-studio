// Simple mode: three steps (Video → Voice-over → Finished video), everything else automatic.
// A first-time user only has to drop a video; projects, analysis, cues and voices are created for them.
import { useEffect, useState } from 'preact/hooks';
import { store, useStore, importFiles, openProject, finishTour, setUi, AnalysisStep, Workspace, toast, runAutoPrepare, edit } from '../app/store';
import { pickFiles, downloadBytes } from '../app/media';
import { exportVideo, videoExportSupported } from '../app/videoexport';
import { exportAudio, exportRange, exportSubtitles } from '../app/exporter';
import { Btn, Spinner, ProgressRing, ProgressBar, AsyncBtn } from './widgets';
import { t } from './i18n';
import { TaskControls } from './BackgroundTask';
import { getKeys, keyName } from '../app/keymap';

const ACCEPT = 'video/*,audio/*,.srt,.vtt,.ass,.ssa,.mkv,.mov';
const chooseAndImport = async () => { const f = await pickFiles(ACCEPT, true); if (f.length) await importFiles(f); };

// ---------- stepper (replaces the 16 tabs in simple mode) ----------
const STEPS: [Workspace, string, string][] = [['home', '1', 'Video'], ['studio', '2', 'Voice-over'], ['export', '3', 'Finished video']];
export function Stepper() {
  const ws = useStore(s => s.workspace);
  const p = useStore(s => s.project);
  const hasCues = !!p?.cues.length;
  const takes = p?.takes.length ?? 0;
  const done = (k: Workspace) => k === 'home' ? hasCues : k === 'studio' ? takes > 0 : false;
  return (
    <nav class="stepper" aria-label={t('Steps')}>
      {STEPS.map(([k, n, label], i) => {
        const locked = k !== 'home' && !p;
        return <>
          {i > 0 && <span class={`stepper-line ${done(STEPS[i - 1][0]) ? 'on' : ''}`} aria-hidden="true" />}
          <button class={`stepper-step ${ws === k ? 'cur' : ''} ${done(k) ? 'done' : ''}`} data-testid={`step-${k}`} disabled={locked} aria-current={ws === k ? 'step' : undefined}
            title={locked ? t('Add a video first') : ''} onClick={() => store.set({ workspace: k })}>
            <span class="stepper-num">{done(k) ? '✓' : n}</span><span class="stepper-label">{t(label)}</span>
          </button>
        </>;
      })}
    </nav>
  );
}

// ---------- first-run tour ----------
const TOUR: [string, string, string][] = [
  ['🎬', 'Add a video', 'Drop a film or episode into the window. The program finds the lines, the voices and the scene changes by itself.'],
  ['🎙', 'Record your voice', 'Pick a line and press the red button. Speak while the video plays; the text runs on the band below it.'],
  ['✨', 'Get the finished video', 'One button saves the video with your voice-over. Your work is saved automatically all the time.'],
];
export function Tour() {
  const show = useStore(s => s.tour);
  const [i, setI] = useState(0);
  if (!show) return null;
  const [icon, title, text] = TOUR[i];
  return (
    <div class="tour-backdrop" role="dialog" aria-modal="true" aria-labelledby="tour-title" data-testid="tour">
      <div class="tour-card" key={i}>
        <div class="tour-icon" aria-hidden="true">{icon}</div>
        <div class="tour-kicker">{t('Welcome to INKBEAT DUB STUDIO')} · {i + 1}/{TOUR.length}</div>
        <h2 id="tour-title">{t(title)}</h2>
        <p>{t(text)}</p>
        <div class="tour-dots" aria-hidden="true">{TOUR.map((_, k) => <span class={k === i ? 'on' : ''} />)}</div>
        <div class="row tour-actions">
          <Btn onClick={finishTour} data-testid="tour-skip">{t('Skip')}</Btn>
          <span class="spacer" />
          {i > 0 && <Btn onClick={() => setI(i - 1)}>← {t('Back')}</Btn>}
          {i < TOUR.length - 1 ? <Btn kind="primary" onClick={() => setI(i + 1)} data-testid="tour-next">{t('Next')} →</Btn>
            : <Btn kind="primary" onClick={finishTour} data-testid="tour-start">{t('Start')}</Btn>}
        </div>
      </div>
    </div>
  );
}

// ---------- analysis checklist ----------
const STEP_LABEL: Record<AnalysisStep['id'], string> = {
  import: 'Opening the video', decode: 'Unpacking the sound', speech: 'Finding speech', voices: 'Telling voices apart', scenes: 'Finding scene changes', cues: 'Creating lines to record',
};
export function StepList({ steps }: { steps: AnalysisStep[] }) {
  return (
    <ol class="steplist" data-testid="steplist">
      {steps.map(s => (
        <li class={`steplist-item ${s.state}`} data-step={s.id}>
          <span class="steplist-icon" aria-hidden="true">{s.state === 'done' ? <span class="check">✓</span> : s.state === 'run' ? (s.f !== undefined ? <ProgressRing f={s.f} size={22} /> : <Spinner size={18} />) : s.state === 'error' ? '!' : s.state === 'skip' ? '–' : '○'}</span>
          <span class="steplist-label">{t(STEP_LABEL[s.id])}{s.state === 'run' && s.id === 'import' && s.note ? <span class="muted"> · {s.note}</span> : null}</span>
          <span class="steplist-val mono">{s.state === 'run' && s.f !== undefined ? `${Math.round(s.f * 100)}%` : s.state === 'done' && s.note && s.id !== 'import' ? s.note : s.state === 'skip' ? t('skipped') : ''}</span>
        </li>
      ))}
    </ol>
  );
}

// ---------- step 1: video ----------
export function SimpleHome() {
  const p = useStore(s => s.project);
  const projects = useStore(s => s.projects);
  const steps = useStore(s => s.steps);
  const bg = useStore(s => s.bgTask);
  const last = useStore(s => s.lastAuto);
  const importing = useStore(s => s.importing);
  const [over, setOver] = useState(false);
  const running = !!bg || steps.some(s => s.state === 'run');

  const Drop = ({ big }: { big: boolean }) => (
    <div class={`dropzone ${big ? 'big' : ''} ${over ? 'over' : ''}`} data-testid="dropzone"
      onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); e.stopPropagation(); setOver(false); const f = Array.from(e.dataTransfer?.files ?? []); if (f.length) importFiles(f); }}>
      <div class="dropzone-icon" aria-hidden="true"><span>🎬</span></div>
      <div class="dropzone-title">{t('Drop a video here')}</div>
      <div class="muted">{t('or')}</div>
      <Btn kind="primary" class="big-btn" data-testid="choose-video" disabled={importing} onClick={chooseAndImport}>{t('Choose a video')}</Btn>
      <div class="small muted">{t('MP4, MOV or WebM. You can add subtitles (SRT) at the same time — they become the lines.')}</div>
    </div>
  );

  if (!p) return (
    <div class="simple-home">
      <div class="hero">
        <h1>{t('Dub a video in three steps')}</h1>
        <p class="muted">{t('Everything is prepared automatically. You only record your voice.')}</p>
      </div>
      <Drop big />
      {projects.length > 0 && <section class="recent">
        <h3>{t('Continue a project')}</h3>
        <div class="recent-grid">
          {projects.slice(0, 6).map(pr => (
            <button class="recent-card" onClick={() => openProject(pr.id)} data-testid="recent-project">
              <span class="recent-name">{pr.name}</span>
              <span class="small muted">{new Date(pr.modifiedAt).toLocaleString()}</span>
            </button>
          ))}
        </div>
      </section>}
    </div>
  );

  const hasVideo = !!p.video;
  const fresh = last && last.projectId === p.id;
  return (
    <div class="simple-home">
      {!hasVideo && !running && <><div class="hero"><h1>{p.name}</h1><p class="muted">{t('Add the video you want to dub.')}</p></div><Drop big /></>}
      {(running || steps.length > 1) && <section class="card prep" data-testid="prep-card">
        <div class="prep-head">
          {running ? <Spinner size={28} /> : <span class="prep-done" aria-hidden="true">✓</span>}
          <div>
            <h2>{running ? t('Preparing your project…') : t('Your project is ready')}</h2>
            <div class="muted small">{running ? t('You can already look around — this runs in the background.') : fresh ? `${t('Took')} ${last!.sec.toFixed(0)} ${t('s')}` : ''}</div>
          </div>
        </div>
        <StepList steps={steps.length ? steps : []} />
        {running && <ProgressBar f={overall(steps)} />}
        {running && bg && <div class="prep-ctl"><TaskControls task={bg} /></div>}
      </section>}
      {hasVideo && !running && p.cues.length > 0 && <TextAssist />}
      {hasVideo && !running && <VoiceRemoval />}
      {hasVideo && !running && <section class="card result" data-testid="result-card">
        <div class="result-stats">
          <div><b class="big-num">{p.cues.length}</b><span>{t('lines')}</span></div>
          <div><b class="big-num">{Math.max(p.characters.length, fresh ? last!.voices : 0)}</b><span>{t('voices')}</span></div>
          <div><b class="big-num">{p.analysis?.sceneCuts?.length ?? 0}</b><span>{t('scenes')}</span></div>
        </div>
        {p.cues.length
          ? <Btn kind="primary" class="big-btn" data-testid="go-record" onClick={() => store.set({ workspace: 'studio' })}>🎙 {t('Start the voice-over')} →</Btn>
          : <div class="hint">{t('No speech was found. Add subtitles (SRT) to get lines, or run the analysis again.')}
              <div class="row" style={{ marginTop: '8px' }}><Btn onClick={chooseAndImport}>{t('Add subtitles')}</Btn><Btn onClick={() => runAutoPrepare()}>{t('Analyse again')}</Btn></div></div>}
        <div class="row small muted" style={{ marginTop: '10px', gap: '14px' }}>
          <a href="#" onClick={e => { e.preventDefault(); chooseAndImport(); }}>{t('Add subtitles or another file')}</a>
          <a href="#" onClick={e => { e.preventDefault(); store.set({ workspace: 'projects', ui: 'expert' }); }}>{t('Other projects')}</a>
        </div>
      </section>}
    </div>
  );
}

// ---------- optional: text of the lines (speech recognition + translation), one click ----------
type TStep = { label: string; state: 'wait' | 'run' | 'done' | 'error'; f?: number };
function TextAssist() {
  const p = useStore(s => s.project)!;
  const lang = useStore(s => s.lang);
  const [translate, setTranslate] = useState(lang === 'uk');
  const [model, setModel] = useState('whisper-tiny');
  useEffect(() => { Promise.all([import('../app/device'), import('../app/ml'), import('../app/appprefs')]).then(([d, ml, ap]) => { const a = ap.getAppPrefs(); setTranslate(t => t && a.translateAfterAsr); if (a.asrModel !== 'auto') setModel(a.asrModel); else d.detectDevice().then(x => setModel(ml.defaultAsr(x.tier))); }).catch(() => {}); }, []);
  const [steps, setSteps] = useState<TStep[] | null>(null);
  const [err, setErr] = useState('');
  const empty = p.cues.length > 0 && p.cues.every(c => !c.original.trim() && !c.translation.trim());
  if (!empty && !steps) return null;
  const run = async () => {
    const ml = await import('../app/ml');
    const asr = ml.MODEL_REGISTRY.find(m => m.id === model) ?? ml.MODEL_REGISTRY.find(m => m.id === 'whisper-tiny')!, mt = ml.MODEL_REGISTRY.find(m => m.task === 'translate')!;
    const have = await ml.consentedModels();
    const plan: [string, () => Promise<unknown>][] = [];
    const st: TStep[] = [];
    const upd = (i: number, x: Partial<TStep>) => { st[i] = { ...st[i], ...x }; setSteps([...st]); };
    const add = (label: string, fn: (on: (f: number) => void) => Promise<unknown>) => { const i = st.length; st.push({ label, state: 'wait' }); plan.push([label, async () => { upd(i, { state: 'run', f: 0 }); await fn(f => upd(i, { f })); upd(i, { state: 'done', f: 1 }); }]); };
    if (!have.includes(asr.id)) add('Downloading speech recognition (once)', on => ml.downloadModel(asr, (_s, f) => on(f)));
    add('Recognising the lines', on => ml.transcribeCues(asr, '', (_s, f) => on(f)));
    if (translate) {
      if (!have.includes(mt.id)) add('Downloading the translator (once)', on => ml.downloadModel(mt, (_s, f) => on(f)));
      add('Translating to Ukrainian', on => ml.translateCues(mt, (_s, f) => on(f)));
    }
    setSteps([...st]); setErr('');
    for (const [, fn] of plan) {
      try { await fn(); }
      catch (e) { const i = st.findIndex(x => x.state === 'run'); if (i >= 0) upd(i, { state: 'error' }); setErr((e as Error).message); return; }
    }
    toast(t('Text added to the lines. Please check it — automatic recognition makes mistakes.'), 'ok', 9000);
  };
  return (
    <section class="card" data-testid="text-assist">
      <h3 style={{ margin: '0 0 6px' }}>✨ {t('Get the text of the lines')}</h3>
      {!steps ? <>
        <div class="muted small">{t('The program can listen to the lines and write them down in their language (it is detected automatically) and translate English lines. The model downloads once and then works offline.')}</div>
        <label class="row small" style={{ marginTop: '8px', gap: '6px' }}>{t('Accuracy')}:
          <select data-testid="text-assist-model" value={model} onChange={e => setModel((e.target as HTMLSelectElement).value)}>
            <option value="whisper-tiny">{t('fast')} (~45 MB)</option><option value="whisper-base">{t('better')} (~80 MB)</option><option value="whisper-small">{t('best, slower')} (~250 MB)</option>
          </select></label>
        <label class="row small" style={{ marginTop: '8px', gap: '6px' }}><input type="checkbox" checked={translate} onChange={e => setTranslate((e.target as HTMLInputElement).checked)} /> {t('also translate English lines to Ukrainian')}</label>
        <div style={{ marginTop: '10px' }}><AsyncBtn kind="primary" data-testid="text-assist-run" onClick={run}>{t('Recognise the text')}</AsyncBtn></div>
      </> : <>
        <ol class="steplist">{steps.map(x => <li class={`steplist-item ${x.state}`}>
          <span class="steplist-icon">{x.state === 'done' ? <span class="check">✓</span> : x.state === 'run' ? <ProgressRing f={x.f ?? 0} size={22} /> : x.state === 'error' ? '!' : '○'}</span>
          <span class="steplist-label">{t(x.label)}</span><span class="steplist-val mono">{x.state === 'run' ? `${Math.round((x.f ?? 0) * 100)}%` : ''}</span></li>)}</ol>
        {err && <div class="hint" style={{ borderLeftColor: 'var(--err)' }}>{err}<div style={{ marginTop: '6px' }}><Btn small onClick={() => setSteps(null)}>{t('Back')}</Btn></div></div>}
      </>}
    </section>
  );
}

// ---------- optional: background without the original voices ----------
export function VoiceRemoval({ compact = false }: { compact?: boolean }) {
  const p = useStore(s => s.project)!;
  const [f, setF] = useState<number | null>(null);
  const [stage, setStage] = useState('');
  const [err, setErr] = useState('');
  const long = p.video?.audioMode === 'element';
  const done = long ? !!p.video?.altAudioId : p.tracks.some(x => x.name === 'Background (no voices)' && p.clips.some(c => c.trackId === x.id));
  const hasOrig = long || p.clips.some(c => p.tracks.find(x => x.id === c.trackId)?.kind === 'original');
  if (!hasOrig && !done) return null;
  const [t0, setT0] = useState(0);
  const eta = f !== null && f > 0.03 && t0 ? ((performance.now() - t0) / 1000) * (1 - f) / f : null;
  const run = async () => {
    setErr(''); setF(0); setT0(performance.now());
    store.set({ bgTask: 'Separating voices from the background' });
    try {
      const { removeOriginalVoices } = await import('../app/autoprep');
      await removeOriginalVoices((s2, x) => { setStage(s2); setF(x); store.set({ bgTask: `${s2} ${Math.round(x * 100)}%` }); });
      toast(t('Done: the original voices are removed. The original track is muted (unmute it in the mixer to compare).'), 'ok', 10000);
    } catch (e) { if ((e as Error).name !== 'AbortError') setErr((e as Error).message); }
    finally { setF(null); store.set({ bgTask: undefined }); }
  };
  return (
    <section class={compact ? '' : 'card'} data-testid="voice-removal">
      {!compact && <h3 style={{ margin: '0 0 6px' }}>🎚 {t('Background without the original voices')}</h3>}
      {done ? <div class="row small"><span class="check">✓</span> {long ? t('Ready: the background without voices plays instead of the film’s sound (in the editor and in the saved video).') : t('Ready: a “Background (no voices)” track replaces the original sound in your mix.')}
          {long && <Btn small onClick={() => edit('Restore the film sound', d => { if (d.video) d.video.altAudioId = undefined; })}>{t('Use the original sound again')}</Btn>}</div>
        : f !== null ? <div class="row" style={{ gap: '10px' }}><ProgressRing f={f} size={34} stroke={4} /><div><b>{t(stage || 'Preparing')}</b> <span class="mono small">{Math.round(f * 100)}%{eta !== null ? ` · ~${eta < 90 ? Math.round(eta) + ' ' + t('s') : Math.round(eta / 60) + ' ' + t('min')}` : ''}</span><div class="small muted">{t('Runs in the background; you can keep working.')}</div></div></div>
        : <>
          {!compact && <div class="muted small">{t('Removes the voices from the original sound and keeps music, steps and ambience, so only your voice-over is heard. The model downloads once (about 20–40 MB). Quality depends on the film; some voice residue or music loss is possible.')}</div>}
          <div style={{ marginTop: compact ? 0 : '10px' }}><Btn kind={compact ? '' : 'primary'} data-testid="voice-removal-run" onClick={run}>{t('Remove the original voices')}</Btn></div>
        </>}
      {err && <div class="hint" style={{ borderLeftColor: 'var(--err)', marginTop: '8px' }}>{err}</div>}
    </section>
  );
}

function overall(steps: AnalysisStep[]): number {
  const counted = steps.filter(s => s.state !== 'skip');
  if (!counted.length) return 0;
  return counted.reduce((a, s) => a + (s.state === 'done' ? 1 : s.state === 'run' ? (s.f ?? 0.3) : 0), 0) / counted.length;
}

// ---------- recording helper strip over the studio ----------
export function RecordHint() {
  const [hide, setHide] = useState(() => { try { return localStorage.getItem('inkbeat.recHint') === '0'; } catch { return false; } });
  const p = useStore(s => s.project);
  if (hide || !p) return null;
  const close = () => { setHide(true); try { localStorage.setItem('inkbeat.recHint', '0'); } catch { /* private mode */ } };
  return (
    <div class="rec-hint" data-testid="rec-hint">
      <span class="rec-hint-step"><b>1</b> {t('Pick a line in the list')}</span>
      <span class="rec-hint-step"><b>2</b> {t('Press')} <span class="kbd rec">●</span> {t('or the key')} <span class="kbd">{keyName(getKeys().record)}</span></span>
      <span class="rec-hint-step"><b>3</b> {t('Speak with the video; the countdown helps you start')}</span>
      <span class="rec-hint-step"><b>4</b> {t('Stop with')} <span class="kbd">■</span> / {keyName(getKeys().stop)}</span>
      <span class="spacer" />
      {p.takes.length > 0 && <Btn small kind="primary" onClick={() => store.set({ workspace: 'export' })}>{t('Finished?')} {t('Get the video')} →</Btn>}
      <Btn small icon title={t('Hide')} onClick={close}>✕</Btn>
    </div>
  );
}

/** Where the video goes decides how loud it should be (EBU R128 for TV, about -14 LUFS online). */
function LoudnessChoice() {
  const p = useStore(s => s.project)!;
  const on = p.settings.normalizeExport !== false;
  const opts: [string, string][] = [['streaming', t('YouTube / internet (−14 LUFS)')], ['ebu-r128', t('TV / cinema, EBU R128 (−23 LUFS)')], ['education', t('Course / e-learning (−18 LUFS)')], ['podcast', t('Podcast (−16 LUFS)')], ['off', t('Do not change the loudness')]];
  const val = on ? p.settings.loudnessProfile : 'off';
  return (
    <label class="row small" style={{ gap: '8px', marginTop: '8px' }}>
      🔊 {t('Loudness for')}
      <select data-testid="loudness-choice" value={val} onChange={e => { const v = (e.target as HTMLSelectElement).value; edit('Export loudness', d => { if (v === 'off') d.settings.normalizeExport = false; else { d.settings.normalizeExport = true; d.settings.loudnessProfile = v as typeof d.settings.loudnessProfile; } }); }}>
        {opts.map(([k, l]) => <option value={k}>{l}</option>)}
      </select>
    </label>
  );
}

// ---------- step 3: finished video ----------
export function SimpleExport() {
  const p = useStore(s => s.project)!;
  const [f, setF] = useState<number | null>(null);
  const [label, setLabel] = useState('');
  const [ctl, setCtl] = useState<AbortController | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const unsupported = videoExportSupported();
  const recorded = new Set(p.takes.map(x => x.cueId)).size;
  useEffect(() => () => ctl?.abort(), []);
  const safe = p.name.replace(/[^\p{L}\p{N}_ -]/gu, '_');
  const video = async () => {
    const ac = new AbortController(); setCtl(ac); setDone(null); setF(0);
    try {
      const r = await exportVideo({ burn: 'none', signal: ac.signal, fileName: `${safe}_dub.mp4`, onProgress: (x, l) => { setF(x); setLabel(l); } });
      if (!r.savedAs) downloadBytes(r.bytes, `${safe}_dub.mp4`, 'video/mp4');
      const how = r.mode === 'copy' ? ` ${t('The picture was copied without quality loss')} (${(r.ms / 1000).toFixed(0)} ${t('s')}).` : '';
      const lu = r.loudness ? ` ${t('Loudness')}: ${r.loudness.after.toFixed(1)} LUFS (${t('target')} ${r.loudness.target}), ${t('peak')} ${r.loudness.truePeakDb.toFixed(1)} dBTP ✓` : '';
      setDone((r.verified ? t('The video is saved.') : t('The video is saved, but the automatic check found a problem — open it to make sure.')) + (r.savedAs ? ` → ${r.savedAs}.` : '') + how + lu);
    } catch (e) { if ((e as Error).name !== 'AbortError') toast((e as Error).message, 'error'); }
    finally { setCtl(null); setF(null); }
  };
  const audio = async () => {
    setF(0); setLabel('Rendering audio');
    try { await exportAudio({ range: exportRange(p, 'project'), format: 'pcm24', mix: true, stems: false }); setDone(t('The sound is saved (WAV).')); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setF(null); }
  };
  return (
    <div class="simple-export">
      <div class="hero"><h1>{t('Your finished video')}</h1>
        <p class="muted">{recorded ? `${recorded} ${t('of')} ${p.cues.length} ${t('lines recorded')}` : t('Nothing recorded yet — you can still save the video with the original sound.')}</p></div>
      <section class="card export-main">
        {f !== null ? <div class="export-progress" data-testid="export-progress">
          <ProgressRing f={f} size={96} stroke={8} label={`${Math.round(f * 100)}%`} />
          <div><b>{t(label || 'Preparing')}</b><div class="muted small">{t('Keep the program open until it finishes.')}</div></div>
          {ctl && <Btn kind="danger" onClick={() => ctl.abort()}>{t('Cancel')}</Btn>}
        </div> : <>
          <Btn kind="primary" class="big-btn" data-testid="simple-export-video" disabled={!!unsupported || !p.video} onClick={video}>⤓ {t('Save the video with my voice-over')}</Btn>
          <LoudnessChoice />
          {unsupported && <div class="small muted">{unsupported}</div>}
          <div class="row" style={{ justifyContent: 'center', marginTop: '10px' }}>
            <Btn onClick={audio}>🎵 {t('Only the sound (WAV)')}</Btn>
            <Btn onClick={() => exportSubtitles('srt', 'cues')}>💬 {t('Subtitles (SRT)')}</Btn>
          </div>
        </>}
        {done && <div class="export-done" data-testid="export-done"><span class="check big">✓</span> {done}</div>}
      </section>
      <div class="small muted center">{t('More formats (stems, REAPER, actor packages):')} <a href="#" onClick={e => { e.preventDefault(); setUi('expert'); store.set({ workspace: 'export' }); }}>{t('all tools')}</a></div>
    </div>
  );
}
