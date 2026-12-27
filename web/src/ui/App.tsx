import { SettingsWindow, SettingsContent, UpdateButton } from './SettingsWindow';
import { useEffect, useState } from 'preact/hooks';
import { store, useStore, undo, redo, historyInfo, togglePlay, runtime, saveNow, importFiles, stopTake, startTake, seek, Workspace, setUi, closeToast } from '../app/store';
import { samplesToTimecode, FPS, formatClock } from '../core/time';
import { byId } from '../core/model';
import * as E from '../core/edit';
import { useTransport } from './hooks';
import { Btn, Spinner } from './widgets';
import { Studio, addCueAtPlayhead } from './Studio';
import { Timeline, splitSelected, deleteSelected, rippleDeleteSelected } from './Timeline';
import { Mixer } from './Mixer';
import { Script, Subtitles, Characters } from './Workspaces';
import { Projects, QC, ExportPage, Help } from './Pages';
import { ModelsPage } from './ModelsPage';
import { Lab } from './Lab';
import { Actions } from './Actions';
import { MediaLib } from './MediaLib';
import { Analysis } from './Analysis';
import { UpdateBanner } from './UpdateBanner';
import { BackgroundTask, translateProgress } from './BackgroundTask';
import { Stepper, Tour, SimpleHome, SimpleExport, RecordHint } from './Simple';
import { Shortcuts } from './Shortcuts';
import { actionFor } from '../app/keymap';
import { initUpdates } from '../app/updates';
import { t } from './i18n';
import { pickFiles } from '../app/media';

const TABS: [Workspace, string][] = [
  ['projects', 'Projects'], ['analysis', 'Analysis'], ['studio', 'Dubbing'], ['script', 'Script'], ['timeline', 'Timeline'], ['mixer', 'Mixer'],
  ['subtitles', 'Subtitles'], ['characters', 'Characters'], ['actions', 'Actions'], ['media', 'Media'], ['qc', 'QC'], ['export', 'Export'], ['models', 'Models'], ['settings', 'Settings'], ['lab', 'Visual Lab'], ['help', 'Help'],
];

function Clock() {
  const p = useStore(s => s.project);
  const pos = useTransport(s => Math.floor(s.pos / 480));
  if (!p) return <div class="tc">--:--:--:--</div>;
  const s = pos * 480;
  return <div class="tc" data-testid="timecode" aria-live="off">{samplesToTimecode(s, p.sampleRate, FPS[p.fps])}<small>{formatClock(s, p.sampleRate)} · {FPS[p.fps].label}</small></div>;
}

function Transport() {
  const playing = useTransport(s => s.playing);
  const rec = useStore(s => s.rec);
  const p = useStore(s => s.project);
  const sel = useStore(s => s.sel);
  return (
    <div class="transport">
      <Btn icon title={t('Go to start (Home)')} onClick={() => seek(0)}>⏮</Btn>
      <Btn icon kind={playing ? 'primary' : ''} data-testid="play" title={t('Play / stop (Space)')} onClick={togglePlay}>{playing ? '■' : '▶'}</Btn>
      {p && (rec.active
        ? <Btn kind="rec" class="on" onClick={stopTake}>■ REC</Btn>
        : <Btn kind="rec" title={t('Record selected cue (R)')} disabled={!p.cues.length} onClick={() => { const c = byId(p.cues, sel.cueId) ?? p.cues[0]; if (c) startTake(c.id); }}>●</Btn>)}
      <Clock />
    </div>
  );
}

function StatusBar() {
  const p = useStore(s => s.project);
  const mic = useStore(s => s.mic);
  const storage = useStore(s => s.storage);
  const unfinished = useStore(s => s.unfinished);
  const [mem, setMem] = useState(0);
  useEffect(() => { const id = setInterval(() => setMem(runtime.pcmBytes), 2000); return () => clearInterval(id); }, []);
  return (
    <div class="statusbar">
      <span>{t('Engine')}: C++/wasm {runtime.wasm ? 'OK' : '—'} · {runtime.ctx ? `${runtime.ctx.sampleRate} Hz ${runtime.ctx.state}` : t('audio idle (press Play)')}</span>
      <span>{t('Mic')}: {mic.open ? mic.label + (mic.simulated ? ' [SIMULATED]' : '') : t('closed')}</span>
      <span>PCM {(mem / 1e6).toFixed(0)} MB</span>
      {storage && <span>{t('Storage')} {(storage.usage / 1e6).toFixed(0)} MB{storage.persisted ? '' : ' (best-effort)'}</span>}
      {unfinished > 0 && <span class="warn">{unfinished} {t('unfinished recording(s) — Projects → Recover')}</span>}
      {p && <span>{p.tracks.length} {t('tracks')} · {p.clips.length} {t('clips')} · {p.cues.length} {t('cues')}</span>}
    </div>
  );
}

function SaveBadge() {
  const st = useStore(s => s.saveState); const rev = useStore(s => s.rev);
  const label = { saved: t('Saved'), dirty: t('Unsaved'), saving: t('Saving…'), error: t('Save error') }[st];
  return <span class={`save ${st}`} data-testid="save-state">{label}{rev ? ` · r${rev}` : ''}</span>;
}

export function App() {
  const s = useStore(x => x);
  const [layout, setLayout] = useState('desktop');
  const [drop, setDrop] = useState(false);
  useEffect(() => {
    const upd = () => setLayout(innerWidth < 640 ? 'phone' : innerWidth < 1100 ? 'tablet' : 'desktop');
    upd(); addEventListener('resize', upd); return () => removeEventListener('resize', upd);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = s.theme;
    document.documentElement.style.setProperty('--scale', String(s.textScale));
    document.documentElement.lang = s.lang;
  }, [s.theme, s.textScale, s.lang]);
  useEffect(() => { if (!store.state.embed) { initUpdates(); setTimeout(() => import('../app/modules').then(m => m.autoInstallAtStart()), 2500); } }, []);
  useEffect(() => { import('../app/device').then(d => d.detectDevice()).then(d => { document.documentElement.dataset.tier = d.tier; }).catch(() => {}); }, []);
  useEffect(() => {
    const ws = new URLSearchParams(location.search).get('ws') as Workspace | null;
    if (ws) store.set({ workspace: ws });
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const p = store.state.project;
      const k = e.key.toLowerCase();
      // physical keys (e.code): Ctrl+Z works with any keyboard layout
      if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyZ' || k === 'z')) { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyY' || k === 'y')) { e.preventDefault(); redo(); return; }
      if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyS' || k === 's')) { e.preventDefault(); saveNow(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const act = actionFor(e);
      if (e.shiftKey && act === 'delete') { rippleDeleteSelected(); return; }
      if (act === 'play') { e.preventDefault(); togglePlay(); }
      else if (act === 'stop') { if (store.state.rec.active) stopTake(); else runtime.stop(); }
      else if (act === 'home') seek(0);
      else if (!p) return;
      else if (act === 'record') { const c = byId(p.cues, store.state.sel.cueId) ?? p.cues[0]; if (c && !store.state.rec.active) startTake(c.id); }
      else if (act === 'split') splitSelected();
      else if (act === 'delete') deleteSelected();
      else if (act === 'addCue') addCueAtPlayhead();
      else if (act === 'next' || act === 'prev') { const n = E.nextCue(p, store.state.sel.cueId, act === 'next' ? 1 : -1); if (n) { store.set({ sel: { ...store.state.sel, cueId: n.id } }); seek(Math.max(0, n.start - Math.round(p.settings.preRollMs * p.sampleRate / 1000))); } }
    };
    addEventListener('keydown', onKey);
    const onBefore = (e: BeforeUnloadEvent) => { if (store.state.saveState === 'dirty' || store.state.rec.active) { saveNow(); e.preventDefault(); } };
    addEventListener('beforeunload', onBefore);
    return () => { removeEventListener('keydown', onKey); removeEventListener('beforeunload', onBefore); };
  }, []);

  if (!s.ready) return <div class="boot"><div class="boot-logo">INKBEAT <b>DUB STUDIO</b></div><Spinner size={28} /><div class="muted small">{t('Loading engine…')}</div></div>;
  if (s.bootError) return <div class="empty"><h2>{t('Startup failed')}</h2><p class="mono">{s.bootError}</p><p>{t('Serve the app over http://127.0.0.1 (START_PREVIEW.bat), not file://.')}</p></div>;
  const simple = s.ui === 'simple';
  const needProject = !['home', 'projects', 'models', 'settings', 'help', 'lab'].includes(s.workspace);
  const hi = historyInfo();
  return (
    <div class="app" data-layout={layout}
      onDragOver={e => { e.preventDefault(); setDrop(true); }} onDragLeave={e => { if (e.target === e.currentTarget) setDrop(false); }}
      onDrop={e => { e.preventDefault(); setDrop(false); const files = Array.from(e.dataTransfer?.files ?? []); if (files.length) importFiles(files); }}>
      <header class="topbar">
        <span class="brand">INKBEAT <b class="hide-phone">DUB STUDIO</b></span>
        {s.project && <span class="projname" title={s.project.name}>{s.project.name}</span>}
        {s.project && <SaveBadge />}
        {simple ? <Stepper /> : <span class="hide-phone">
          <Btn small icon disabled={!hi.canUndo} title={`${t('Undo')} ${hi.undoLabel ? t(hi.undoLabel.replace(/ .+\.(mp4|mov|wav|mkv|webm)$/i, '')) : ''}`} onClick={undo}>↶</Btn>{' '}
          <Btn small icon disabled={!hi.canRedo} title={`${t('Redo')} ${hi.redoLabel ? t(hi.redoLabel.replace(/ .+\.(mp4|mov|wav|mkv|webm)$/i, '')) : ''}`} onClick={redo}>↷</Btn>{' '}
          {s.project && <Btn small onClick={async () => importFiles(await pickFiles('video/*,audio/*,.srt,.vtt,.ass,.ssa', true))} data-testid="import">⤒ {t('Import')}</Btn>}
        </span>}
        {(!simple || s.workspace === 'studio') && <Transport />}
        <span class="mode-switch">
          {simple && <Btn small icon title={t('How it works')} data-testid="open-tour" onClick={() => store.set({ tour: true })}>?</Btn>}
          {!simple && <Btn small icon class="hide-phone" title={`${t('Keyboard shortcuts')} (?)`} data-testid="open-shortcuts" onClick={() => store.set({ shortcuts: true })}>⌨</Btn>}
          <UpdateButton />
          <Btn small data-testid="open-settings" title={t('Settings of the whole program')} onClick={() => store.set({ settingsOpen: true })}>⚙ <span class="hide-phone">{t('Settings')}</span></Btn>
          <Btn small data-testid="ui-mode" title={simple ? t('Show every tool: timeline, mixer, effects, QC…') : t('Back to the simple three steps')} onClick={() => setUi(simple ? 'expert' : 'simple')}>{simple ? '▦' : '✦'} <span class="hide-phone">{simple ? t('All tools') : t('Simple mode')}</span></Btn>
        </span>
      </header>
      {!simple ? <nav class="tabs" role="tablist" onWheel={e => { const el = e.currentTarget as HTMLElement; if (el.scrollWidth > el.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) { el.scrollLeft += e.deltaY; e.preventDefault(); } }}>
        {TABS.filter(([k]) => !(s.embed && k === 'lab')).map(([k, label]) => <button role="tab" aria-selected={s.workspace === k} data-testid={`tab-${k}`} onClick={() => store.set({ workspace: k })}>{t(label)}</button>)}
      </nav> : <div class="tabs-slot" aria-hidden="true" />}
      <UpdateBanner />
      <main class="ws" key={s.workspace}>
        {needProject && !s.project ? <div class="empty"><p>{t('No project open.')}</p><Btn kind="primary" onClick={() => store.set({ workspace: simple ? 'home' : 'projects' })}>{simple ? t('Add a video') : t('Go to Projects')}</Btn></div> :
          s.workspace === 'home' ? <SimpleHome /> :
          simple && s.workspace === 'export' ? <SimpleExport /> :
          simple && s.workspace === 'studio' ? <><RecordHint /><Studio /></> :
          s.workspace === 'projects' ? <Projects /> :
          s.workspace === 'analysis' ? <Analysis /> :
          s.workspace === 'studio' ? <Studio /> :
          s.workspace === 'script' ? <Script /> :
          s.workspace === 'timeline' ? <Timeline /> :
          s.workspace === 'mixer' ? <Mixer /> :
          s.workspace === 'subtitles' ? <Subtitles /> :
          s.workspace === 'characters' ? <Characters /> :
          s.workspace === 'actions' ? <Actions /> :
          s.workspace === 'media' ? <MediaLib /> :
          s.workspace === 'qc' ? <QC /> :
          s.workspace === 'export' ? <ExportPage /> :
          s.workspace === 'models' ? <ModelsPage /> :
          s.workspace === 'settings' ? <SettingsContent /> :
          s.workspace === 'lab' ? <Lab /> : <Help />}
      </main>
      {simple ? <div class="statusbar slim" /> : <StatusBar />}
      <div class="toasts" role="status">{s.toasts.map(x => <div class={`toast ${x.kind}`}><span>{x.text}</span><button class="toast-x" aria-label={t('Close')} title={t('Close')} onClick={() => closeToast(x.id)}>✕</button></div>)}</div>
      <BackgroundTask />
      {s.busy && <div class="busy"><div class="busy-card"><Spinner size={22} /><span>{translateProgress(s.busy)}</span></div></div>}
      <Tour />
      <Shortcuts />
      <SettingsWindow />
      {drop && <div class="drop-hint">{t('Drop video, audio or subtitle files to import')}</div>}
    </div>
  );
}
