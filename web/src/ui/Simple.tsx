import { useEffect, useState } from 'preact/hooks';
import { store, useStore, importFiles, openProject, finishTour, AnalysisStep, Workspace, toast, runAutoPrepare, edit, closeProject, undo, redo, historyInfo } from '../app/store';
import { openSheet } from './Sheet';
import { runQc, QcIssue } from '../core/qc';
import { formatClock } from '../core/time';
import type { Project } from '../core/model';
import { pickFiles, downloadBytes } from '../app/media';
import { exportVideo, videoExportSupported } from '../app/videoexport';
import { exportAudio, exportRange, exportSubtitles } from '../app/exporter';
import { Btn, Spinner, ProgressRing, ProgressBar, AsyncBtn } from './widgets';
import { t } from './i18n';
import { TaskControls } from './BackgroundTask';
import { getKeys, keyName } from '../app/keymap';

const ACCEPT = 'video/*,audio/*,.srt,.vtt,.ass,.ssa,.mkv,.mov';
const chooseAndImport = async () => { const f = await pickFiles(ACCEPT, true); if (f.length) await importFiles(f); };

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
        <div class="row small" style={{ marginTop: '10px' }}><Btn small data-testid="open-projects" onClick={() => openSheet('projects')}>📁 {t('All projects')}</Btn></div>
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
        {running && <StepList steps={steps.length ? steps : []} />}
        {running && <ProgressBar f={overall(steps)} />}
        {running && bg && <div class="prep-ctl"><TaskControls task={bg} /></div>}
      </section>}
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
          {p.cues.length > 0 && <a href="#" data-testid="home-roles" onClick={e => { e.preventDefault(); openSheet('characters'); }}>{t('Voices and roles')}</a>}
          <a href="#" data-testid="home-new" onClick={e => { e.preventDefault(); closeProject(); }}>{t('Dub another video')}</a>
          <a href="#" data-testid="home-projects" onClick={e => { e.preventDefault(); openSheet('projects'); }}>{t('My projects')}</a>
        </div>
      </section>}
      {hasVideo && !running && p.cues.length > 0 && <TextAssist />}
      {hasVideo && !running && <VoiceRemoval />}
    </div>
  );
}

function TextAssist() {
  const p = useStore(s => s.project)!;
  const lang = useStore(s => s.lang);
  const job = useStore(s => s.textJob);
  const [translate, setTranslate] = useState(lang === 'uk');
  const [model, setModel] = useState('whisper-base');
  useEffect(() => { Promise.all([import('../app/ml'), import('../app/appprefs')]).then(([ml, ap]) => { const a = ap.getAppPrefs(); setTranslate(t => t && a.translateAfterAsr); setModel(a.asrModel !== 'auto' ? a.asrModel : ml.defaultAsr('standard')); }).catch(() => {}); }, []);
  const mine = job && job.projectId === p.id ? job : undefined;
  const empty = p.cues.length > 0 && p.cues.every(c => !c.original.trim() && !c.translation.trim());
  if (!empty && !mine) return null;
  const filled = p.cues.filter(c => c.original.trim()).length;
  return (
    <section class="card" data-testid="text-assist">
      <h3 style={{ margin: '0 0 6px' }}>✨ {t('Get the text of the lines')}</h3>
      {!mine ? <>
        <div class="muted small">{t('The program listens to the lines and writes them down in their language (it is detected automatically) and translates English lines. Works without internet.')}</div>
        <label class="row small" style={{ marginTop: '8px', gap: '6px' }}>{t('Accuracy')}:
          <select data-testid="text-assist-model" value={model} onChange={e => setModel((e.target as HTMLSelectElement).value)}>
            <option value="whisper-tiny">{t('fast')}</option><option value="whisper-base">{t('better (recommended)')}</option><option value="whisper-small">{t('best, slower')}</option>
          </select></label>
        <label class="row small" style={{ marginTop: '8px', gap: '6px' }}><input type="checkbox" checked={translate} onChange={e => setTranslate((e.target as HTMLInputElement).checked)} /> {t('also translate English lines to Ukrainian')}</label>
        <div style={{ marginTop: '10px' }}><AsyncBtn kind="primary" data-testid="text-assist-run" onClick={() => import('../app/textjob').then(m => m.startTextJob(model, translate))}>{t('Recognise the text')}</AsyncBtn></div>
      </> : <>
        <ol class="steplist">{mine.steps.map(x => <li class={`steplist-item ${x.state}`}>
          <span class="steplist-icon">{x.state === 'done' ? <span class="check">✓</span> : x.state === 'run' ? <ProgressRing f={x.f ?? 0} size={22} /> : x.state === 'error' ? '!' : '○'}</span>
          <span class="steplist-label">{t(x.label)}</span><span class="steplist-val mono">{x.state === 'run' ? `${Math.round((x.f ?? 0) * 100)}%` : ''}</span></li>)}</ol>
        {mine.running && <div class="small muted" data-testid="text-assist-live">{t('Lines with text')}: {filled} / {p.cues.length}. {t('You can start dubbing now — the text appears on the lines as it is ready.')}</div>}
        {!mine.running && mine.done !== undefined && <div class="small muted">{t('Done in')} {Math.round(mine.done / 1000)} {t('s')}</div>}
        {mine.err && <div class="hint" style={{ borderLeftColor: 'var(--err)' }}>{mine.err}<div style={{ marginTop: '6px' }}><Btn small onClick={() => import('../app/textjob').then(m => m.clearTextJob())}>{t('Back')}</Btn></div></div>}
      </>}
    </section>
  );
}

export function VoiceRemoval({ compact = false }: { compact?: boolean }) {
  const p = useStore(s => s.project)!;
  const job = useStore(s => s.voiceJob);
  const [v, setV] = useState<typeof import('../app/voicejob') | null>(null);
  useEffect(() => { import('../app/voicejob').then(setV); }, []);
  if (!v) return null;
  const mine = job && job.projectId === p.id ? job : undefined;
  const long = p.video?.audioMode === 'element';
  const done = v.voiceRemovalDone();
  if (!done && !mine && !v.voiceRemovalNeeded()) return null;
  const f = mine?.running ? mine.f : null;
  const eta = mine?.running && mine.f > 0.03 ? ((performance.now() - mine.startedAt) / 1000) * (1 - mine.f) / mine.f : null;
  return (
    <section class={compact ? '' : 'card'} data-testid="voice-removal">
      {!compact && <h3 style={{ margin: '0 0 6px' }}>🎚 {t('Background without the original voices')}</h3>}
      {done ? <div class="row small"><span class="check">✓</span> {long ? t('Ready: the background without voices plays instead of the film’s sound (in the editor and in the saved video).') : t('Ready: a “Background (no voices)” track replaces the original sound in your mix.')}
          {long && <Btn small onClick={() => edit('Restore the film sound', d => { if (d.video) d.video.altAudioId = undefined; })}>{t('Use the original sound again')}</Btn>}</div>
        : f !== null ? <div class="row" style={{ gap: '10px' }}><ProgressRing f={f} size={34} stroke={4} /><div><b>{t(mine!.stage || 'Preparing')}</b> <span class="mono small">{Math.round(f * 100)}%{eta !== null ? ` · ~${eta < 90 ? Math.round(eta) + ' ' + t('s') : Math.round(eta / 60) + ' ' + t('min')}` : ''}</span><div class="small muted">{t('Runs in the background; you can keep working.')}</div></div></div>
        : <>
          {!compact && <div class="muted small">{t('Removes the voices from the original sound and keeps music, steps and ambience, so only your voice-over is heard. The model downloads once (about 20–40 MB). Quality depends on the film; some voice residue or music loss is possible.')}</div>}
          <div style={{ marginTop: compact ? 0 : '10px' }}><Btn kind={compact ? '' : 'primary'} data-testid="voice-removal-run" onClick={() => v.runVoiceRemoval()}>{mine?.err ? t('Try again') : t('Remove the original voices')}</Btn></div>
        </>}
      {mine?.err && <div class="hint" style={{ borderLeftColor: 'var(--err)', marginTop: '8px' }}>{mine.err}</div>}
    </section>
  );
}

function overall(steps: AnalysisStep[]): number {
  const counted = steps.filter(s => s.state !== 'skip');
  if (!counted.length) return 0;
  return counted.reduce((a, s) => a + (s.state === 'done' ? 1 : s.state === 'run' ? (s.f ?? 0.3) : 0), 0) / counted.length;
}

export function RecordHint() {
  const [hide, setHide] = useState(() => { try { return localStorage.getItem('inkbeat.recHint') === '0'; } catch { return false; } });
  const p = useStore(s => s.project);
  if (!p) return null;
  const close = () => { setHide(true); try { localStorage.setItem('inkbeat.recHint', '0'); } catch { } };
  const show = () => { setHide(false); try { localStorage.removeItem('inkbeat.recHint'); } catch { } };
  return <>
    {!hide && <div class="rec-hint" data-testid="rec-hint">
      <span class="rec-hint-step"><b>1</b> {t('Pick a line in the list')}</span>
      <span class="rec-hint-step"><b>2</b> {t('Press')} <span class="kbd rec">●</span> {t('or the key')} <span class="kbd">{keyName(getKeys().record)}</span></span>
      <span class="rec-hint-step"><b>3</b> {t('Speak with the video; the countdown helps you start')}</span>
      <span class="rec-hint-step"><b>4</b> {t('Stop with')} <span class="kbd">■</span> / {keyName(getKeys().stop)}</span>
      <span class="spacer" />
      <Btn small icon title={t('Hide')} onClick={close}>✕</Btn>
    </div>}
    <StudioBar onHelp={hide ? show : undefined} />
  </>;
}

function StudioBar({ onHelp }: { onHelp?: () => void }) {
  const p = useStore(s => s.project)!;
  useStore(s => s.saveState);
  const hi = historyInfo();
  const recorded = new Set(p.takes.map(x => x.cueId)).size;
  const left = p.cues.length - recorded;
  return (
    <div class="studio-bar" data-testid="studio-bar">
      <span class="studio-bar-group">
        <Btn small icon disabled={!hi.canUndo} title={t('Undo')} data-testid="undo" onClick={undo}>↶</Btn>
        <Btn small icon disabled={!hi.canRedo} title={t('Redo')} onClick={redo}>↷</Btn>
      </span>
      <span class="studio-bar-group" role="group" aria-label={t('Edit')}>
        <Btn small data-testid="open-script" title={t('Correct the recognised text and the translation. Changes are saved by themselves.')} onClick={() => openSheet('script')}>✎ <span class="hide-phone">{t('Text of the lines')}</span></Btn>
        <Btn small data-testid="open-timeline" title={t('Move, trim and split clips on the tracks.')} onClick={() => openSheet('timeline')}>✂ <span class="hide-phone">{t('Editing')}</span></Btn>
        <Btn small data-testid="open-mixer" title={t('Volume, pan and effects of each track.')} onClick={() => openSheet('mixer')}>🎚 <span class="hide-phone">{t('Sound')}</span></Btn>
        <Btn small data-testid="open-roles" title={t('Names of the characters found in the video and who voices them.')} onClick={() => openSheet('characters')}>🎭 <span class="hide-phone">{t('Roles')}</span></Btn>
        {onHelp && <Btn small icon title={t('How to record')} onClick={onHelp}>?</Btn>}
      </span>
      <span class="spacer" />
      <span class="small muted studio-bar-count" data-testid="studio-left">{p.cues.length ? (left > 0 ? `${recorded} / ${p.cues.length} ${t('recorded')}` : t('All lines are recorded')) : ''}</span>
      <Btn small kind={left <= 0 && recorded > 0 ? 'primary' : ''} data-testid="studio-finish" onClick={() => store.set({ workspace: 'export' })}>{t('Get the video')} →</Btn>
    </div>
  );
}

type Remark = { kind: 'error' | 'warning'; text: string; n: number; pos?: number; cueId?: string; clipId?: string };
function remarksOf(p: Project): Remark[] {
  const out: Remark[] = [];
  const taken = new Set(p.takes.map(x => x.cueId));
  const sorted = p.cues.slice().sort((a, b) => a.start - b.start);
  const none = sorted.filter(c => !taken.has(c.id));
  if (none.length && none.length < p.cues.length) out.push({ kind: 'warning', text: 'Lines without your voice (the original sound stays there)', n: none.length, pos: none[0].start, cueId: none[0].id });
  const retake = sorted.filter(c => c.status === 'retake');
  if (retake.length) out.push({ kind: 'warning', text: 'Lines marked for a new take', n: retake.length, pos: retake[0].start, cueId: retake[0].id });
  let qc: QcIssue[] = [];
  try { qc = runQc(p, {}); } catch { }
  const missing = qc.filter(i => i.category === 'media' && i.severity === 'error');
  if (missing.length) out.push({ kind: 'error', text: 'Files are missing from this computer — add them again', n: missing.length, pos: missing[0].pos, clipId: missing[0].clipId });
  const off = qc.filter(i => i.category === 'sync');
  if (off.length) out.push({ kind: 'warning', text: 'Takes moved away from their line', n: off.length, pos: off[0].pos, cueId: off[0].cueId });
  return out;
}

function AutoCheck() {
  const p = useStore(s => s.project)!;
  const [list, setList] = useState<Remark[]>([]);
  useEffect(() => { const id = setTimeout(() => setList(remarksOf(p)), 120); return () => clearTimeout(id); }, [p]);
  const go = (r: Remark) => { store.set({ sel: { ...store.state.sel, cueId: r.cueId ?? store.state.sel.cueId, clipId: r.clipId }, workspace: 'studio', sheet: r.cueId ? undefined : 'timeline' }); if (r.pos !== undefined) import('../app/store').then(m => m.seek(r.pos!)); };
  return (
    <section class="card autocheck" data-testid="auto-check">
      <div class="row" style={{ justifyContent: 'space-between' }}>
        <b>{list.length ? `${t('Worth a look before saving')}` : `✓ ${t('Automatic check: no problems found')}`}</b>
        <Btn small data-testid="open-qc" onClick={() => openSheet('qc')}>{t('Detailed check')}</Btn>
      </div>
      {list.length > 0 && <ul class="autocheck-list">
        {list.map(r => <li class={`sev-${r.kind}`}><span>{r.kind === 'error' ? '⚠' : '•'} {t(r.text)}: <b>{r.n}</b></span>
          {r.pos !== undefined && <Btn small onClick={() => go(r)}>{t('Show')} {formatClock(r.pos, p.sampleRate)} ↗</Btn>}</li>)}
      </ul>}
    </section>
  );
}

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
      <AutoCheck />
      <div class="row" style={{ justifyContent: 'center' }}>
        <Btn data-testid="open-formats" onClick={() => openSheet('formats')}>⤓ {t('Other formats')}</Btn>
        {p.subtitles.length > 0 && <Btn onClick={() => openSheet('subtitles')}>💬 {t('Subtitles')}</Btn>}
        <Btn onClick={() => store.set({ workspace: 'studio' })}>← {t('Back to the voice-over')}</Btn>
      </div>
    </div>
  );
}
