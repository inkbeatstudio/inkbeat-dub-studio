import { useEffect, useRef, useState } from 'preact/hooks';
import { useStore, edit, store, seek, toast } from '../app/store';
import { autoPrepare, AutoPrepOptions, DEFAULT_AUTOPREP, autoProcessSettings, AutoProcessSettings, pauseAuto, resumeAuto, cancelAuto, skipSceneScan } from '../app/autoprep';
import { translateProgress } from './BackgroundTask';
import { VoiceRemoval } from './Simple';
import { MODEL_REGISTRY, transcribeCues, translateCues, regroupVoices, cancelMl, consentedModels } from '../app/ml';
import { projectEnd, cueText, byId } from '../core/model';
import { lengthBudget } from '../core/autoanalysis';
import { formatClock } from '../core/time';
import { useSize } from './hooks';
import { Btn, Panel, Toggle, Select, Badge, Spinner } from './widgets';
import { t } from './i18n';

const VOICE_COLORS = ['#6c9bd6', '#d6a36c', '#62b88a', '#c27bd6', '#d6706c', '#6cd6c9'];

function Overview() {
  const p = useStore(s => s.project)!;
  const [ref, size] = useSize<HTMLDivElement>();
  const cv = useRef<HTMLCanvasElement>(null);
  const end = Math.max(projectEnd(p), p.sampleRate);
  useEffect(() => {
    const c = cv.current; if (!c || !size.w) return;
    const dpr = devicePixelRatio || 1, W = size.w, H = 120;
    c.width = W * dpr; c.height = H * dpr; c.style.height = H + 'px';
    const g = c.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(c); const col = (n: string) => css.getPropertyValue(n).trim();
    g.fillStyle = col('--bg'); g.fillRect(0, 0, W, H);
    const x = (s: number) => (s / end) * W;
    const a = p.analysis;
    g.font = '11px sans-serif'; g.fillStyle = col('--text2');
    g.fillText(t('Speech (by voice)'), 4, 12); g.fillText(t('Cues'), 4, 58); g.fillText(t('Scenes'), 4, 100);
    a?.speechRegions.forEach(([s0, s1], i) => { const v = a.regionSpeaker[i]; g.fillStyle = v >= 0 ? VOICE_COLORS[v % 6] : col('--border'); g.fillRect(x(s0), 16, Math.max(1, x(s1) - x(s0)), 22); });
    for (const cue of p.cues) { const ch = byId(p.characters, cue.characterId); g.fillStyle = (ch?.color ?? col('--accent')) + 'cc'; g.fillRect(x(cue.start), 62, Math.max(1, x(cue.end) - x(cue.start)), 18); }
    g.fillStyle = col('--warn');
    for (const sc of a?.sceneCuts ?? []) g.fillRect(x(sc * p.sampleRate + (p.video?.offset ?? 0)), 86, 2, 28);
  }, [p, size.w]);
  return <div ref={ref}><canvas ref={cv} data-testid="analysis-overview" style={{ width: '100%', display: 'block', borderRadius: '6px', border: '1px solid var(--border)', cursor: 'pointer' }}
    onClick={e => { const r = (e.target as HTMLCanvasElement).getBoundingClientRect(); seek(Math.round(((e.clientX - r.left) / r.width) * end)); }} /></div>;
}

export function Analysis() {
  const p = useStore(s => s.project)!;
  const [opts, setOpts] = useState<AutoPrepOptions>(DEFAULT_AUTOPREP);
  const [log, setLog] = useState<string[]>([]);
  const [prog, setProg] = useState('');
  const bgTask = useStore(st => st.bgTask);
  const [paused, setPaused] = useState(false);
  const a = p.analysis;
  const ap = autoProcessSettings(p.settings);
  const setAp = (k: keyof AutoProcessSettings, v: boolean) => edit('Auto-process settings', d => { d.settings.autoProcess = { ...autoProcessSettings(d.settings), [k]: v }; });
  const run = async () => {
    try { const r = await autoPrepare(opts, setProg); setLog(r.log); toast(t('Auto-prepare finished'), 'ok'); }
    catch (e) { if ((e as Error).name === 'AbortError') toast(t('Automatic analysis cancelled. Run it again from Analysis any time.'), 'info'); else toast((e as Error).message, 'error'); } finally { setProg(''); }
  };
  const budgets = p.cues.map(c => ({ c, b: lengthBudget((c.end - c.start) / p.sampleRate, c.original, c.approved || c.adapted || c.translation) }));
  const long = budgets.filter(x => x.b.status === 'long'), short = budgets.filter(x => x.b.status === 'short'), empty = budgets.filter(x => x.b.status === 'empty');
  return (
    <div class="col">
      <Panel title={t('Automatic preparation')} extra={<Badge kind="partial" />}>
        <div class="small muted">{t('Runs automatically after importing a video. Speech detection, voice grouping and scene cuts are heuristics (no ML model is installed) — review and adjust the result; every change is one undo step.')}</div>
        <div class="row" style={{ marginTop: '8px' }}>
          <Toggle label={t('Create cues from speech (if none)')} value={opts.cues} onChange={v => setOpts({ ...opts, cues: v })} />
          <Toggle label={t('Align cues to speech')} value={opts.align} onChange={v => setOpts({ ...opts, align: v })} />
          <Toggle label={t('Scene cuts → markers')} value={opts.scenes} onChange={v => setOpts({ ...opts, scenes: v })} />
          <div style={{ width: '190px' }}><Select label="voices" value={String(opts.speakers)} options={[['auto', t('Voices: auto')], ['off', t('Voices: off')], ['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5'], ['6', '6']]} onChange={v => setOpts({ ...opts, speakers: v === 'auto' || v === 'off' ? v : Number(v) })} /></div>
          <Btn kind="primary" data-testid="run-autoprep" disabled={!!bgTask || !!prog} title={bgTask ? t('Auto-prepare already running') : ''} onClick={run}>✦ {t('Auto-prepare project')}</Btn>
          {prog && <><Btn small onClick={() => { if (paused) resumeAuto(); else pauseAuto(); setPaused(!paused); }}>{paused ? '▶ ' + t('Resume') : '⏸ ' + t('Pause')}</Btn>{/Scanning video/.test(prog) && <Btn small onClick={skipSceneScan}>⏭ {t('Skip scene scan')}</Btn>}<Btn small kind="danger" onClick={cancelAuto}>{t('Cancel')}</Btn></>}
          {prog && <Spinner size={14} />}<span class="small mono">{translateProgress(prog)}</span>
        </div>
        <div class="row" style={{ marginTop: '6px' }}>
          <Toggle label={t('Auto-prepare after video import')} value={p.settings.autoAnalyze !== false} onChange={v => edit('Auto-analyze setting', d => { d.settings.autoAnalyze = v; })} />
        </div>
      </Panel>
      <Panel title={t('Overview')}>
        {a ? <>
          <Overview />
          <div class="grid4 small" style={{ marginTop: '8px' }} data-testid="analysis-stats">
            <div>{t('Speech regions')}: <b>{a.speechRegions.length}</b> <span class="muted">({a.engine === 'silero' ? 'Silero VAD v5' : t('energy VAD')})</span></div>
            <div>{t('Voices')}: <b>{a.speakers.k}</b> <span class="muted">(silhouette {a.speakers.silhouette.toFixed(2)})</span></div>
            <div>{t('Scene cuts')}: <b>{a.sceneCuts.length}</b></div>
            <div>{t('Cues')}: <b>{p.cues.length}</b></div>
            {a.original && <><div>{t('Original loudness')}: <b>{a.original.lufs < -150 ? '—' : a.original.lufs.toFixed(1)} LUFS</b></div><div>TP <b>{a.original.tp.toFixed(1)} dBTP</b></div><div>{t('Noise floor')}: <b>{a.original.noise.toFixed(1)} dBFS</b></div><div>LRA <b>{a.original.lra.toFixed(1)} LU</b></div></>}
          </div>
          <div class="small muted" style={{ marginTop: '4px' }}>{t('Analysed')} {new Date(a.at).toLocaleString()} · {t('click the overview to jump')}</div>
        </> : <div class="muted small">{t('Not analysed yet. Import a video or press “Auto-prepare project”.')}</div>}
        {log.length > 0 && <div class="small muted" style={{ marginTop: '6px' }}>{log.join(' · ')}</div>}
      </Panel>
      <MlActions />
      <div class="grid2">
        <Panel title={t('Automatic take processing')}>
          <div class="small muted">{t('Applied to every new recorded or imported take (originals kept; result is a processed copy and one undo step).')}</div>
          <div class="col" style={{ marginTop: '6px' }}>
            <Toggle label={t('Enabled')} value={ap.enabled} onChange={v => setAp('enabled', v)} />
            <Toggle label={t('Declick')} value={ap.declick} onChange={v => setAp('declick', v)} />
            <Toggle label={t('Denoise using the recorded pre-roll (only if noisy)')} value={ap.denoise} onChange={v => setAp('denoise', v)} />
            <Toggle label={t('Align speech onset to cue start (≤ 0.5 s)')} value={ap.align} onChange={v => setAp('align', v)} />
            <Toggle label={t('Fit the take length to the line (±15 %, pitch kept)')} value={ap.fit} onChange={v => setAp('fit', v)} />
            <Toggle label={t('Room match: add the reverb of the scene to the dry recording')} value={ap.room} onChange={v => setAp('room', v)} />
            <Toggle label={t('Match EQ to original')} value={ap.matchEq} onChange={v => setAp('matchEq', v)} />
            <Toggle label={t('Normalize peak to −1 dBFS (clip gain)')} value={ap.normalize} onChange={v => setAp('normalize', v)} />
            <Toggle label={t('Duck Original under takes')} value={ap.duck} onChange={v => setAp('duck', v)} />
          </div>
        </Panel>
        <Panel title={t('Translation length check')}>
          <div class="small muted">{t('Budget per cue: ≤ 15 characters per second and syllables within ±25% of the original (lip-sync guide).')}</div>
          <div class="small" style={{ marginTop: '6px' }}><b class="sev-warning">{long.length}</b> {t('too long')} · <b class="sev-info">{short.length}</b> {t('too short')} · <b>{empty.length}</b> {t('untranslated')}</div>
          <div style={{ maxHeight: '220px', overflow: 'auto' }} class="small">
            {[...long, ...short].slice(0, 50).map(({ c, b }) => <div style={{ cursor: 'pointer' }} onClick={() => { store.set({ sel: { ...store.state.sel, cueId: c.id }, workspace: 'script' }); }}>
              <span class={b.status === 'long' ? 'sev-warning' : 'sev-info'}>#{String(c.number).padStart(3, '0')}</span> {formatClock(c.start, p.sampleRate)} — {b.textChars}/{b.maxChars} {t('chars')}, {b.textSyllables}/{b.origSyllables} {t('syll.')}: {cueText(c).slice(0, 60)}
            </div>)}
          </div>
        </Panel>
      </div>
    </div>
  );
}

function MlActions() {
  const [consent, setConsent] = useState<string[]>([]);
  const [asr, setAsr] = useState('whisper-base');
  const [lang, setLang] = useState('');
  const [busy, setBusy] = useState('');
  useEffect(() => { consentedModels().then(setConsent); }, []);
  const asrModels = MODEL_REGISTRY.filter(m => m.task === 'asr');
  const mt = MODEL_REGISTRY.find(m => m.task === 'translate')!, sp = MODEL_REGISTRY.find(m => m.task === 'speaker')!;
  const run = async (label: string, fn: () => Promise<unknown>) => {
    try { setBusy(label); const r = await fn(); toast(`${t(label)}: ${typeof r === 'number' ? r + ' ' + t('cues updated') : JSON.stringify(r)}`, 'ok', 8000); }
    catch (e) { toast((e as Error).message, 'error', 10000); } finally { setBusy(''); }
  };
  const has = (id: string) => consent.includes(id);
  return (
    <Panel title={t('ML assistance (optional models)')} extra={<Badge kind="partial" />}>
      <div class="small muted">{t('Uses models you downloaded in Models; runs in a background worker. Results only fill empty fields and are tagged for review. Checked with real models (whisper-tiny, opus-mt-en-uk) in automated tests; recognition mistakes happen (e.g. “can” → “can’t” flips the meaning of the translation), so always review.')}</div>
      <div class="row" style={{ marginTop: '8px' }}>
        <div style={{ width: '160px' }}><Select label="asr" value={asr} options={asrModels.map(m => [m.id, m.id + (has(m.id) ? ' ✓' : '')] as [string, string])} onChange={setAsr} /></div>
        <div style={{ width: '130px' }}><Select label="lang" value={lang} options={[['', t('auto language')], ['en', 'English'], ['ja', '日本語'], ['uk', 'Українська'], ['ko', '한국어'], ['zh', '中文'], ['es', 'Español'], ['de', 'Deutsch'], ['fr', 'Français'], ['pl', 'Polski']]} onChange={setLang} /></div>
        <Btn data-testid="ml-asr" disabled={!!busy} title={has(asr) ? '' : t('Download the model in Models first')} onClick={() => run('Transcribe cues', () => transcribeCues(MODEL_REGISTRY.find(m => m.id === asr)!, lang, (s, f) => setBusy(`${s} ${Math.round(f * 100)}%`)))}>🗣 {t('Transcribe cues')}{has(asr) ? '' : ' 🔒'}</Btn>
        <Btn data-testid="ml-translate" disabled={!!busy} onClick={() => run('Translate cues', () => translateCues(mt, (s, f) => setBusy(`${s} ${Math.round(f * 100)}%`)))}>🌐 {t('Translate cues')}{has(mt.id) ? '' : ' 🔒'}</Btn>
        <Btn data-testid="ml-regroup" disabled={!!busy} onClick={() => run('Regroup voices', () => regroupVoices(sp, 0, (s, f) => setBusy(`${s} ${Math.round(f * 100)}%`)))}>👥 {t('Regroup voices (embeddings)')}{has(sp.id) ? '' : ' 🔒'}</Btn>
        <VoiceRemoval compact />
        {busy && <><Spinner size={14} /><span class="small mono">{busy}</span><Btn small kind="danger" onClick={cancelMl}>{t('Cancel')}</Btn></>}
      </div>
    </Panel>
  );
}
