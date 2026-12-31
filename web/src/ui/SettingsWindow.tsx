import { useEffect, useState } from 'preact/hooks';
import { store, useStore, edit, openMic, savePrefs, toast, saveNow, runtime, getKv, setKv } from '../app/store';
import { t } from './i18n';
import { Btn, Toggle, Select, NumIn, Badge, Spinner, ProgressBar } from './widgets';
import { getAppPrefs, setAppPrefs, onAppPrefs, resetAppPrefs, AppPrefs } from '../app/appprefs';
import { getUpdateStatus, onUpdateStatus, checkForUpdates, startUpdate, autoAtLaunchAllowed, setAutoAtLaunch, UpdateStatus, REPO } from '../app/updates';
import { MODULES, MODULE_TITLES, getModulesStatus, onModulesStatus, checkModules, installAllModules, autoInstallAllowed, setAutoInstall, ModulesStatus } from '../app/modules';
import { getKeys, keyName, KEY_LABELS, resetKeys, KeyAction } from '../app/keymap';
import { FPS, FpsId } from '../core/time';
import type { Lang, Theme } from '../app/store';

export type SettingsSection = 'general' | 'audio' | 'recording' | 'text' | 'export' | 'modules' | 'performance' | 'keys' | 'storage' | 'updates' | 'about';
const SECTIONS: [SettingsSection, string, string][] = [
  ['general', '🎛', 'General'], ['audio', '🎙', 'Microphone & sound'], ['recording', '⏺', 'Recording'], ['text', '✨', 'Text & translation'],
  ['export', '🎬', 'Export'], ['modules', '📦', 'Modules'], ['performance', '⚡', 'Performance'], ['keys', '⌨', 'Keyboard'],
  ['storage', '💾', 'Storage'], ['updates', '⟳', 'Updates'], ['about', 'ℹ', 'About'],
];

function usePrefs(): AppPrefs { const [p, setP] = useState(getAppPrefs()); useEffect(() => onAppPrefs(setP), []); return p; }
function useUpdates(): UpdateStatus { const [s, setS] = useState(getUpdateStatus()); useEffect(() => onUpdateStatus(setS), []); return s; }
function useModules(): ModulesStatus { const [s, setS] = useState(getModulesStatus()); useEffect(() => onModulesStatus(setS), []); return s; }
const mb = (b: number) => b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`;
const Row = ({ label, hint, children }: { label: string; hint?: string; children: any }) => (
  <div class="set-row"><div class="set-label">{label}{hint && <div class="small muted">{hint}</div>}</div><div class="set-ctl">{children}</div></div>
);

function General() {
  const lang = useStore(s => s.lang), theme = useStore(s => s.theme), scale = useStore(s => s.textScale);
  return <>
    <Row label={t('Language')}><Select label="lang" value={lang} options={[['uk', 'Українська'], ['en', 'English']]} onChange={v => { store.set({ lang: v as Lang }); savePrefs(); }} /></Row>
    <Row label={t('Theme')}><Select label="theme" value={theme} options={[['dark', t('Dark')], ['light', t('Light')], ['contrast', t('High contrast')]]} onChange={v => { store.set({ theme: v as Theme }); savePrefs(); }} /></Row>
    <Row label={t('Text size')}><Select label="scale" value={String(scale)} options={[['0.9', '90%'], ['1', '100%'], ['1.15', '115%'], ['1.3', '130%'], ['1.5', '150%']]} onChange={v => { store.set({ textScale: Number(v) }); savePrefs(); }} /></Row>
    <Row label={t('Introduction')} hint={t('The short tour shown at the first start.')}><Btn onClick={() => store.set({ tour: true, settingsOpen: false })}>{t('Show again')}</Btn></Row>
  </>;
}

function Audio() {
  const p = useStore(s => s.project); const mic = useStore(s => s.mic);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [dev, setDev] = useState('');
  const [cal, setCal] = useState('');
  useEffect(() => { runtime.listInputs().then(setDevices).catch(() => {}); getKv<string>('inputDevice').then(v => setDev(v ?? '')); }, [mic.open]);
  const calibrate = async () => {
    try {
      if (!mic.open && !(await openMic(dev || undefined))) return;
      setCal(t('Measuring… keep quiet, speakers on'));
      const r = await runtime.calibrateLatency();
      if (r.latencyMs === null) { setCal(r.detail); return; }
      setCal(`${t('Round-trip latency')}: ${r.latencyMs.toFixed(1)} ms (${t('confidence')} ${(r.confidence * 100).toFixed(0)}%)`);
      if (p && r.confidence > 0.3) edit('Latency calibration', d => { d.settings.latencyMs = Math.round(r.latencyMs! * 10) / 10; });
    } catch (e) { setCal((e as Error).message); }
  };
  return <>
    <Row label={t('Microphone')}>
      <Select label="input" value={dev} options={[['', t('Default input')], ...devices.map(d => [d.deviceId, d.label || d.deviceId.slice(0, 8)] as [string, string])]} onChange={v => { setDev(v); setKv('inputDevice', v); }} />
      <Btn onClick={() => openMic(dev || undefined)}>{mic.open ? t('Reopen microphone') : t('Open microphone')}</Btn>
      <div class="small muted">{mic.open ? `${t('Active')}: ${mic.label}` : mic.error ?? ''} {mic.simulated && <Badge kind="demo" />}</div>
    </Row>
    {p ? <Row label={t('Take latency compensation')} hint={t('Bluetooth headphones add 100–300 ms of variable latency — use wired headphones for ADR.')}>
      <NumIn value={p.settings.latencyMs} step={0.5} min={0} max={1000} onCommit={v => edit('Latency', d => { d.settings.latencyMs = v; })} style={{ width: '90px' }} /> ms
      <Btn onClick={calibrate}>{t('Calibrate (loopback)')}</Btn>
      <div class="small">{cal}</div>
    </Row> : <div class="small muted">{t('Open a project to set the latency compensation.')}</div>}
  </>;
}

function Recording() {
  const p = useStore(s => s.project); const prefs = usePrefs(); const d = prefs.newProject;
  const nd = (patch: Partial<AppPrefs['newProject']>) => setAppPrefs({ newProject: { ...d, ...patch } });
  const ap = p ? { enabled: true, declick: true, denoise: true, align: true, matchEq: false, normalize: true, duck: true, fit: true, room: true, ...(p.settings.autoProcess ?? {}) } : null;
  const setAp = (k: string, v: boolean) => edit('Automatic processing', x => { x.settings.autoProcess = { ...(x.settings.autoProcess ?? {}), [k]: v }; });
  return <>
    {p && <>
      <h4>{t('This project')}</h4>
      <Row label={t('Project name')}><input type="text" value={p.name} onChange={e => edit('Rename project', x => { x.name = (e.target as HTMLInputElement).value; })} onKeyDown={e => e.stopPropagation()} /></Row>
      <Row label={t('Video offset (ms)')} hint={t('If the picture and the sound of the video are out of sync.')}><NumIn value={Math.round(((p.video?.offset ?? 0) / p.sampleRate) * 1000)} step={1} onCommit={v => edit('Video offset', x => { if (x.video) x.video.offset = Math.round(v * x.sampleRate / 1000); })} /></Row>
      <Row label={t('Pre-roll (ms)')}><NumIn value={p.settings.preRollMs} step={100} min={0} max={10000} onCommit={v => edit('Pre-roll', x => { x.settings.preRollMs = v; })} /></Row>
      <Row label={t('Post-roll (ms)')}><NumIn value={p.settings.postRollMs} step={100} min={0} max={10000} onCommit={v => edit('Post-roll', x => { x.settings.postRollMs = v; })} /></Row>
      <Row label={t('Recording format')}><Select value={p.settings.recordFormat} options={[['wav24', 'WAV 24-bit'], ['wav16', 'WAV 16-bit'], ['wav32f', 'WAV 32-bit float']]} onChange={v => edit('Record format', x => { x.settings.recordFormat = v as any; })} /></Row>
      <Row label={t('Frame rate')}><Select value={p.fps} options={Object.values(FPS).map(f => [f.id, f.label] as [FpsId, string])} onChange={v => edit('FPS', x => { x.fps = v; })} /></Row>
      <Row label={t('Before the line')}>
        <Toggle label={t('Three beeps before the line')} value={p.settings.beeps} onChange={v => edit('Beeps', x => { x.settings.beeps = v; })} />
        <Toggle label={t('Visual countdown')} value={p.settings.countdown} onChange={v => edit('Countdown', x => { x.settings.countdown = v; })} />
        <Toggle label={t('Snap to frames / cues')} value={p.settings.snap} onChange={v => edit('Snap', x => { x.settings.snap = v; })} />
      </Row>
      <Row label={t('After each take')} hint={t('Done automatically; every step can be undone.')}>
        <Toggle label={t('Process the take automatically')} value={ap!.enabled} onChange={v => setAp('enabled', v)} />
        <Toggle label={t('Remove clicks')} value={ap!.declick} onChange={v => setAp('declick', v)} />
        <Toggle label={t('Reduce noise')} value={ap!.denoise} onChange={v => setAp('denoise', v)} />
        <Toggle label={t('Align to the original timing')} value={ap!.align} onChange={v => setAp('align', v)} />
        <Toggle label={t('Fit the take to the line length')} value={ap!.fit} onChange={v => setAp('fit', v)} />
        <Toggle label={t('Room match (reverb of the scene)')} value={ap!.room} onChange={v => setAp('room', v)} />
        <Toggle label={t('Even out the loudness')} value={ap!.normalize} onChange={v => setAp('normalize', v)} />
        <Toggle label={t('Lower the original under the dub')} value={ap!.duck} onChange={v => setAp('duck', v)} />
      </Row>
    </>}
    <h4>{t('New projects')}</h4>
    <Row label={t('Pre-roll (ms)')}><NumIn value={d.preRollMs} step={100} min={0} max={10000} onCommit={v => nd({ preRollMs: v })} /></Row>
    <Row label={t('Post-roll (ms)')}><NumIn value={d.postRollMs} step={100} min={0} max={10000} onCommit={v => nd({ postRollMs: v })} /></Row>
    <Row label={t('Recording format')}><Select value={d.recordFormat} options={[['wav24', 'WAV 24-bit'], ['wav16', 'WAV 16-bit'], ['wav32f', 'WAV 32-bit float']]} onChange={v => nd({ recordFormat: v as any })} /></Row>
    <Row label={t('Before the line')}>
      <Toggle label={t('Three beeps before the line')} value={d.beeps} onChange={v => nd({ beeps: v })} />
      <Toggle label={t('Visual countdown')} value={d.countdown} onChange={v => nd({ countdown: v })} />
    </Row>
    <Row label={t('Analysis')}><Toggle label={t('Analyse a video automatically as soon as it is added')} value={prefs.autoAnalyse} onChange={v => setAppPrefs({ autoAnalyse: v })} /></Row>
    <Row label={t('After the analysis')}>
      <Toggle label={t('Recognise the text of the lines by itself')} value={prefs.autoText} onChange={v => setAppPrefs({ autoText: v })} />
      <Toggle label={t('Remove the original voices by itself')} value={prefs.autoVoices} onChange={v => setAppPrefs({ autoVoices: v })} />
    </Row>
  </>;
}

function Text() {
  const prefs = usePrefs();
  const desk = !!window.inkbeatDesktop?.nativeAsr;
  const hasProject = !!useStore(s => s.project);
  const [running, setRunning] = useState('');
  const [result, setResult] = useState<{ id: string; label: string; s: number | null; error?: string }[] | null>(null);
  return <>
    <Row label={t('Accuracy of speech recognition')} hint={t('Auto picks by the power of this device.')}>
      <Select label="asr-default" value={prefs.asrModel} options={[['auto', t('Auto')], ['whisper-tiny', t('fast')], ['whisper-base', t('better')], ['whisper-small', t('best, slower')]]} onChange={v => setAppPrefs({ asrModel: v as AppPrefs['asrModel'] })} />
    </Row>
    <Row label={t('Translation')}><Toggle label={t('Translate English lines into Ukrainian right after recognition')} value={prefs.translateAfterAsr} onChange={v => setAppPrefs({ translateAfterAsr: v })} /></Row>
    <Row label={t('Computing')} hint={t('The processor is measured and reliable. The video card can be faster on some computers; check it with your video.')}>
      <Select label="ml-device" value={prefs.mlDevice === 'gpu' ? 'gpu' : 'auto'} options={[['auto', t('Processor, several threads (recommended)')], ['gpu', t('Video card (experimental, downloads ~200 MB more)')]]} onChange={v => setAppPrefs({ mlDevice: v as AppPrefs['mlDevice'] })} />
    </Row>
    {desk && <Row label={t('Recognition engine')} hint={t('The fast engine (whisper.cpp) comes with the desktop app; the built-in one is the fallback.')}>
      <Select label="asr-engine" value={prefs.asrEngine} options={[['auto', t('Fast engine (recommended)')], ['wasm', t('Built-in engine')]]} onChange={v => setAppPrefs({ asrEngine: v as AppPrefs['asrEngine'] })} />
    </Row>}
    <Row label={t('Speed test')} hint={t('Recognises up to 8 lines of the open video in every available way and switches on the fastest.')}>
      <Btn data-testid="speed-test" disabled={!!running || !hasProject} onClick={async () => {
        setResult(null); setRunning(t('Starting…'));
        try { const ml = await import('../app/ml'); setResult(await ml.speedTest((l, f) => setRunning(l ? `${t(l)} · ${Math.round(f * 100)}%` : ''))); }
        catch (e) { setResult([{ id: 'x', label: (e as Error).message, s: null }]); }
        finally { setRunning(''); }
      }}>{running ? <><Spinner size={12} /> {running}</> : t('Check the speed')}</Btn>
      {!hasProject && <div class="small muted">{t('Open a project with a video first.')}</div>}
      {result && <table class="t small" data-testid="speed-result"><tbody>{result.map(r => <tr><td>{t(r.label)}</td><td class="mono">{r.s !== null ? `${r.s} ${t('s')}` : '—'}</td><td>{r.s !== null && result.filter(x => x.s !== null).every(x => x.s! >= r.s!) ? <span class="ok">✓ {t('switched on')}</span> : r.s === null && r.error ? <span class="muted">{r.error}</span> : ''}</td></tr>)}</tbody></table>}
    </Row>
    <div class="small muted">{t('The language of the original is detected automatically.')}</div>
  </>;
}

function Export() {
  const p = useStore(s => s.project); const prefs = usePrefs(); const d = prefs.newProject;
  const opts: [string, string][] = [['streaming', t('YouTube / internet (−14 LUFS)')], ['ebu-r128', t('TV / cinema, EBU R128 (−23 LUFS)')], ['education', t('Course / e-learning (−18 LUFS)')], ['podcast', t('Podcast (−16 LUFS)')], ['off', t('Do not change the loudness')]];
  return <>
    {p && <Row label={t('Loudness of this project')}>
      <Select label="loudness-project" value={p.settings.normalizeExport !== false ? p.settings.loudnessProfile : 'off'} options={opts}
        onChange={v => edit('Export loudness', x => { if (v === 'off') x.settings.normalizeExport = false; else { x.settings.normalizeExport = true; x.settings.loudnessProfile = v as any; } })} />
    </Row>}
    <Row label={t('Loudness of new projects')}>
      <Select label="loudness-default" value={d.normalizeExport ? d.loudnessProfile : 'off'} options={opts}
        onChange={v => setAppPrefs({ newProject: { ...d, normalizeExport: v !== 'off', loudnessProfile: (v === 'off' ? d.loudnessProfile : v) as any } })} />
    </Row>
    <div class="small muted">{t('The video picture is copied without re-encoding, so export keeps the original quality.')}</div>
  </>;
}

function Modules() {
  const st = useModules();
  const [info, setInfo] = useState<{ dir: string; bytes: number; bundledBytes?: number } | null>(null);
  const [auto, setAuto] = useState(autoInstallAllowed());
  const desk = window.inkbeatDesktop;
  useEffect(() => { checkModules().catch(() => {}); desk?.modelsInfo?.().then(i => setInfo(i as any)).catch(() => {}); }, [st.state === 'done']);
  const missing = MODULES.filter(m => st.modules[m.id] && st.modules[m.id] !== 'ready').length;
  return <>
    <div class="small muted">{desk ? t('Speech recognition and translation are installed together with the program. The other modules are installed automatically at the first start; after that everything works without internet.') : t('All modules are installed automatically at the first start; after that everything works without internet.')}</div>
    <table class="t" style={{ marginTop: '8px' }} data-testid="modules-table"><tbody>
      {MODULES.map(m => { const s = st.modules[m.id]; return <tr>
        <td>{t(MODULE_TITLES[m.id] ?? m.id)}<div class="small muted">{m.license}</div></td>
        <td class="mono small">≈{m.approxMb} MB</td>
        <td data-testid={`module-${m.id}`}>{s === 'ready' ? <span class="ok">✓ {desk && m.bundle ? t('in the installer') : t('installed')}</span> : s === 'installing' ? <><Spinner size={12} /> {t('installing…')}</> : s === 'error' ? <span class="warn">{t('not installed')}</span> : s === 'missing' ? <span class="muted">{t('will be installed')}</span> : '…'}</td>
      </tr>; })}
    </tbody></table>
    {st.state === 'installing' && <div style={{ marginTop: '8px' }}><div class="small">{t('Installing')}: {t(MODULE_TITLES[st.current ?? ''] ?? '')} · {Math.round((st.progress ?? 0) * 100)}%</div><ProgressBar f={st.progress ?? 0} /></div>}
    {st.error && <div class="small warn">{st.error}</div>}
    <div class="row" style={{ marginTop: '8px' }}>
      <Btn kind="primary" data-testid="modules-install" disabled={st.state === 'installing' || missing === 0} onClick={() => installAllModules()}>{missing ? t('Install all modules now') : t('All modules are installed')}</Btn>
      <Btn onClick={() => checkModules()}>{t('Check again')}</Btn>
      {desk?.openModels && <Btn onClick={() => desk.openModels!()}>📂 {t('Open the models folder')}</Btn>}
    </div>
    <Toggle label={t('Install missing modules automatically when the program starts')} value={auto} onChange={v => { setAutoInstall(v); setAuto(v); }} />
    {info && <div class="small mono muted">{t('Folder')}: {info.dir} · {t('downloaded')} {mb(info.bytes)}{info.bundledBytes ? ` · ${t('in the installer')} ${mb(info.bundledBytes)}` : ''}</div>}
  </>;
}

function Performance() {
  const [dev, setDev] = useState<any>(null);
  const [pol, setPol] = useState<any>(null);
  const [bench, setBench] = useState('');
  useEffect(() => { import('../app/device').then(d => d.detectDevice()).then(setDev).catch(() => {}); import('../app/autoprep').then(a => setPol({ ...a.policy })); }, []);
  const savePol = async (patch: any) => { const a = await import('../app/autoprep'); const np = { ...a.policy, ...patch }; a.setPolicy(np); setPol(np); await setKv('policy', np); };
  const benchmark = () => {
    const w = runtime.wasm; if (!w) return;
    const eng = w.createEngine(48000, 128); const n = 48000 * 10; const bufs: number[] = [];
    for (let i = 0; i < 8; i++) { const x = new Float32Array(n); for (let k = 0; k < n; k++) x[k] = Math.sin(k * 0.01 * (i + 1)) * 0.2; bufs.push(eng.loadBuffer([x])); }
    for (let i = 0; i < 8; i++) { eng.setTrack(i, -6, 0, false, false, false); eng.addClip(i, bufs[i], 0, 0, n, 0, 0, 0, false); const fx = w.fxDefaults(); [4, 9, 14, 19, 34, 30, 48].forEach(k => (fx[k] = 1)); eng.setFx(i, fx); }
    const L = new Float32Array(128), R = new Float32Array(128);
    const t0 = performance.now(); for (let pos = 0; pos < n; pos += 128) eng.renderInto(pos, L, R); const ms = performance.now() - t0;
    eng.destroy();
    setBench(`8 ${t('tracks')} × ${t('effects')}, 10 s: ${ms.toFixed(0)} ms → ${(10000 / ms).toFixed(1)}× ${t('faster than real time')}`);
  };
  return <>
    {dev && <Row label={t('This device')}><span class="small">{dev.cores} {t('cores')}{dev.memoryGb ? ` · ${dev.memoryGb} GB` : ''} · {dev.webgpu ? t('video card available') : t('no video card for computing')} · {t('class')}: <b>{dev.tier}</b></span></Row>}
    {pol && <>
      <Row label={t('Device class')} hint={t('Weaker class = lighter models and less load.')}>
        <Select label="tier-override" value={pol.tierOverride ?? ''} options={[['', t('Auto')], ['lite', t('Light (phones, old PCs)')], ['standard', t('Standard')], ['pro', t('Powerful')]]} onChange={v => savePol({ tierOverride: v || undefined })} />
      </Row>
      <Row label={t('Speech search')}><Select label="vad-engine" value={pol.engine} options={[['auto', t('Auto')], ['silero', t('Neural network (more accurate)')], ['energy', t('Simple (fastest)')]]} onChange={v => savePol({ engine: v })} /></Row>
      <Row label={t('Battery')}><Toggle label={t('Heavy processing only while charging (laptops, phones)')} value={!!pol.chargingOnly} onChange={v => savePol({ chargingOnly: v })} /></Row>
    </>}
    <Row label={t('Engine speed test')}><Btn onClick={benchmark}>{t('Run benchmark')}</Btn><div class="small mono">{bench}</div></Row>
  </>;
}

function Keys() {
  const [, force] = useState(0);
  const keys = getKeys();
  return <>
    <table class="t"><tbody>{(Object.keys(KEY_LABELS) as KeyAction[]).map(a => <tr><td>{t(KEY_LABELS[a])}</td><td><span class="kbd">{keyName(keys[a])}</span></td></tr>)}</tbody></table>
    <div class="row" style={{ marginTop: '8px' }}>
      <Btn kind="primary" onClick={() => store.set({ shortcuts: true, settingsOpen: false })}>{t('Change shortcuts')}</Btn>
      <Btn onClick={() => { resetKeys(); force(x => x + 1); toast(t('Shortcuts reset'), 'ok'); }}>{t('Reset to default')}</Btn>
    </div>
  </>;
}

function Storage() {
  const [est, setEst] = useState<{ usage?: number; quota?: number; persisted?: boolean } | null>(null);
  const load = async () => { try { const e = await navigator.storage?.estimate?.(); const persisted = await navigator.storage?.persisted?.(); setEst({ usage: e?.usage, quota: e?.quota, persisted }); } catch { setEst({}); } };
  useEffect(() => { load(); }, []);
  return <>
    <Row label={t('Used by projects and recordings')}><span class="mono">{est?.usage !== undefined ? mb(est.usage) : '—'}{est?.quota ? ` / ${mb(est.quota)}` : ''}</span></Row>
    <Row label={t('Protection from automatic cleanup')} hint={t('Asks the browser engine not to delete projects when the disk is full.')}>
      {est?.persisted ? <span class="ok">✓ {t('enabled')}</span> : <Btn onClick={async () => { await navigator.storage?.persist?.(); load(); }}>{t('Enable')}</Btn>}
    </Row>
    <Row label={t('Save now')}><Btn onClick={() => saveNow()}>{t('Save the project')}</Btn></Row>
    <div class="small muted">{t('Projects are stored on this device. To move a project to another device, use Export → Project archive.')}</div>
  </>;
}

function Updates() {
  const st = useUpdates();
  const [on, setOn] = useState(autoAtLaunchAllowed());
  const busy = st.state === 'checking' || st.state === 'downloading';
  return <>
    <Row label={t('Version')}><span class="mono" data-testid="settings-version">{st.current}</span>{st.latest && st.state === 'available' && <span class="ok"> → {st.latest}</span>}</Row>
    <Row label={t('State')}><span data-testid="settings-update-state">{
      st.state === 'checking' ? <><Spinner size={12} /> {t('Checking…')}</> :
      st.state === 'available' ? t('A new version is available') :
      st.state === 'downloading' ? `${t('Downloading')} ${Math.round(st.progress ?? 0)}%` :
      st.state === 'ready' ? t('Downloaded — ready to install') :
      st.state === 'none' ? t('You have the latest version') :
      st.state === 'error' ? `${t('Could not check')}: ${st.error ?? ''}` : '—'}</span></Row>
    <div class="row">
      <Btn data-testid="settings-check-updates" disabled={busy} onClick={() => checkForUpdates()}>⟳ {t('Check for updates')}</Btn>
      {(st.state === 'available' || st.state === 'ready') && <Btn kind="primary" data-testid="settings-install-update" onClick={async () => { const msg = await startUpdate(saveNow); if (msg) toast(t(msg), 'warn'); }}>{t('Update now')}</Btn>}
    </div>
    {st.notes && st.state === 'available' && <div class="small" style={{ marginTop: '6px', whiteSpace: 'pre-wrap' }}>{st.notes}</div>}
    <Toggle label={t('Install updates automatically when the program starts')} value={on} onChange={v => { setAutoAtLaunch(v); setOn(v); }} />
    <div class="small muted">{t('While the program is open, a new version only shows a message — it installs when you click, never during recording or processing.')}</div>
  </>;
}

function About() {
  const st = useUpdates();
  const [copied, setCopied] = useState('');
  return <>
    <Row label="INKBEAT DUB STUDIO"><span class="mono">{st.current} · {st.platform}</span></Row>
    <Row label={t('Diagnostics')} hint={t('Without file names or texts of lines.')}>
      <Btn onClick={async () => { const r = await (await import('../app/diagnostics')).buildReport(); try { await navigator.clipboard.writeText(r); setCopied(t('Copied')); } catch { setCopied(t('Could not copy')); } }}>{t('Copy diagnostic report')}</Btn> <span class="small">{copied}</span>
    </Row>
    <Row label={t('Licenses')}><a href="report.html" target="_blank" rel="noopener">{t('Open test & capability report')}</a> · <a href={`https://github.com/${REPO}`} target="_blank" rel="noopener">GitHub</a></Row>
    <Row label={t('Settings')}><Btn kind="danger" onClick={() => { resetAppPrefs(); toast(t('App settings reset'), 'ok'); }}>{t('Reset app settings')}</Btn></Row>
  </>;
}

export function SettingsContent({ initial = 'general' as SettingsSection }) {
  const [sec, setSec] = useState<SettingsSection>(initial);
  return (
    <div class="settings-win">
      <nav class="settings-nav" role="tablist">
        {SECTIONS.map(([k, ic, label]) => <button role="tab" aria-selected={sec === k} data-testid={`set-${k}`} onClick={() => setSec(k)}><span aria-hidden="true">{ic}</span> {t(label)}</button>)}
      </nav>
      <section class="settings-body" data-testid={`settings-${sec}`}>
        <h3>{t(SECTIONS.find(s => s[0] === sec)![2])}</h3>
        {sec === 'general' ? <General /> : sec === 'audio' ? <Audio /> : sec === 'recording' ? <Recording /> : sec === 'text' ? <Text /> :
          sec === 'export' ? <Export /> : sec === 'modules' ? <Modules /> : sec === 'performance' ? <Performance /> : sec === 'keys' ? <Keys /> :
          sec === 'storage' ? <Storage /> : sec === 'updates' ? <Updates /> : <About />}
      </section>
    </div>
  );
}

export function SettingsWindow() {
  const open = useStore(s => s.settingsOpen);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') store.set({ settingsOpen: false }); };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [open]);
  if (!open) return null;
  return (
    <div class="overlay" data-testid="settings-window" onClick={e => { if (e.target === e.currentTarget) store.set({ settingsOpen: false }); }}>
      <div class="overlay-card settings-card" role="dialog" aria-label={t('Settings')}>
        <div class="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>⚙ {t('Settings')}</h2>
          <button class="toast-x" data-testid="settings-close" aria-label={t('Close')} title={t('Close')} onClick={() => store.set({ settingsOpen: false })}>✕</button>
        </div>
        <SettingsContent initial={typeof open === 'string' ? open as SettingsSection : 'general'} />
      </div>
    </div>
  );
}

export function UpdateButton() {
  const st = useUpdates();
  const avail = st.state === 'available' || st.state === 'ready';
  const label = st.state === 'downloading' ? `${Math.round(st.progress ?? 0)}%` : avail ? t('Update') : t('Updates');
  return <Btn small data-testid="update-button" class={avail ? 'update-avail' : ''} title={avail ? `${t('A new version is available')}: ${st.latest ?? ''}` : t('Check for updates')}
    onClick={() => { store.set({ settingsOpen: 'updates' }); if (!avail && st.state !== 'checking' && st.state !== 'downloading') checkForUpdates(); }}>
    {st.state === 'checking' || st.state === 'downloading' ? <Spinner size={12} /> : '⟳'} <span class={avail ? '' : 'hide-phone hide-tablet'}>{label}</span>{avail && <span class="dot" aria-hidden="true" />}
  </Btn>;
}
