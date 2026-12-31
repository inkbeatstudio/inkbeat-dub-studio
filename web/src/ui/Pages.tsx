import { useEffect, useState } from 'preact/hooks';
import { importActorReturn, store, useStore, edit, runtime, seek, toast, newProject, openProject, deleteProject, loadDemo, importArchiveFile, recoverSessions, requestPersistence, refreshProjects, getDb, restoreRevision, openMic, setKv, getKv, savePrefs, Lang, Theme } from '../app/store';
import { byId, projectEnd } from '../core/model';
import { FPS, FpsId, formatClock } from '../core/time';
import { runQc, QcIssue, LOUDNESS_PROFILES } from '../core/qc';
import { renderProject } from '../engine/render';
import { loudnessCorrection, retakeRows } from '../core/library';
import { toCSV } from '../core/subtitles';
import { FX } from '../engine/fxparams';
import { TEMPLATES } from '../core/templates';
import { autoAtLaunchAllowed, setAutoAtLaunch, getUpdateStatus } from '../app/updates';
import { exportAudio, exportSubtitles, exportCueSheet, exportReaper, exportArchive, exportActor, exportActorPdf, exportRange, ExportReport } from '../app/exporter';
import { CAPABILITIES, MODEL_CANDIDATES } from '../app/capabilities';
import { pickFiles } from '../app/media';
import { Btn, Panel, Select, Toggle, NumIn, Empty, Badge, fmtBytes, AsyncBtn, ProgressBar, ProgressRing } from './widgets';
import { t } from './i18n';
import type { WavFormat } from '../core/wav';
import { exportVideo, videoExportSupported, VideoExportResult } from '../app/videoexport';
import { downloadBytes } from '../app/media';

export function Projects() {
  const projects = useStore(s => s.projects);
  const current = useStore(s => s.project);
  const storage = useStore(s => s.storage);
  const unfinished = useStore(s => s.unfinished);
  const [name, setName] = useState('');
  const [fps, setFps] = useState<FpsId>('25');
  const [tpl, setTpl] = useState('film');
  const [revs, setRevs] = useState<{ rev: number; savedAt: string; size: number }[]>([]);
  useEffect(() => { refreshProjects(); }, []);
  useEffect(() => { const db = getDb(); if (db && current) db.listRevisions(current.id).then(setRevs); }, [current?.id, current?.modifiedAt]);
  return (
    <div class="grid2">
      <div class="col">
        <Panel title={t('New project')}>
          <div class="row">
            <input type="text" placeholder={t('Project name (e.g. Series S01E01)')} value={name} onInput={e => setName((e.target as HTMLInputElement).value)} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') newProject(name, fps, tpl); }} data-testid="new-name" style={{ maxWidth: '320px' }} />
            <div style={{ width: '130px' }}><Select label="fps" value={fps} options={Object.values(FPS).map(f => [f.id, f.label + ' fps'] as [FpsId, string])} onChange={setFps} /></div>
            <div style={{ width: '190px' }}><Select label={t('Template')} value={tpl} options={TEMPLATES.map(x => [x.id, t(x.name)] as [string, string])} onChange={setTpl} /></div>
            <Btn kind="primary" data-testid="create-project" onClick={() => newProject(name || t('Untitled'), fps, tpl)}>{t('Create')}</Btn>
          </div>
          <div class="small muted" style={{ marginTop: '4px' }}>{t(TEMPLATES.find(x => x.id === tpl)?.note ?? '')}
          </div>
          <div class="row" style={{ marginTop: '10px' }}>
            <Btn onClick={loadDemo} data-testid="load-demo">▶ {t('Open demo project')}</Btn><span class="demo-label">DEMO</span><span class="small muted">{t('generated test video, tones and subtitles')}</span>
          </div>
          <div class="row" style={{ marginTop: '10px' }}>
            <Btn onClick={async () => { const [f] = await pickFiles('.zip'); if (f) importArchiveFile(f); }}>⤒ {t('Import project archive (.inkbeat.zip)')}</Btn>
          </div>
        </Panel>
        <Panel title={t('Projects in this browser')}>
          {!projects.length ? <Empty>{t('No projects yet.')}</Empty> :
            <table class="t"><thead><tr><th>{t('Name')}</th><th>{t('Modified')}</th><th>{t('Rev')}</th><th /></tr></thead><tbody>
              {projects.map(pr => <tr class={current?.id === pr.id ? 'sel' : ''}>
                <td><a href="#" onClick={e => { e.preventDefault(); openProject(pr.id); }}>{pr.name}</a></td>
                <td class="small muted">{new Date(pr.modifiedAt).toLocaleString()}</td><td class="mono small">{pr.rev}</td>
                <td><Btn small kind="danger" onClick={() => { if (confirm(t('Delete this project and its media from browser storage? Export an archive first if unsure.'))) deleteProject(pr.id); }}>{t('Delete')}</Btn></td>
              </tr>)}
            </tbody></table>}
        </Panel>
      </div>
      <div class="col">
        <Panel title={t('Storage & safety')}>
          {storage ? <div class="small">{t('Used')}: <b>{fmtBytes(storage.usage)}</b> / {t('quota')} {fmtBytes(storage.quota)} · {storage.persisted ? <span style={{ color: 'var(--ok)' }}>{t('persistent')}</span> : <span style={{ color: 'var(--warn)' }}>{t('best-effort (may be evicted)')}</span>}</div> : <div class="small muted">{t('Storage estimate unavailable')}</div>}
          <div class="small muted" style={{ marginTop: '6px' }}>{t('Projects live in this browser profile (IndexedDB). Clearing site data deletes them. Export .inkbeat.zip archives as backups.')}</div>
          <div class="row" style={{ marginTop: '8px' }}>
            <Btn small onClick={requestPersistence}>{t('Request persistent storage')}</Btn>
            {current && <Btn small onClick={exportArchive}>⤓ {t('Export archive of current project')}</Btn>}
          </div>
          <div class="row" style={{ marginTop: '8px' }}>
            <Btn small kind={unfinished ? 'primary' : ''} disabled={!unfinished} onClick={recoverSessions} data-testid="recover">{t('Recover unfinished recordings')} ({unfinished})</Btn>
          </div>
        </Panel>
        {current && <Panel title={`${t('Revisions')} — ${current.name}`}>
          <div class="small muted">{t('Every save is a new revision; restoring creates a new revision (nothing is deleted).')}</div>
          <div style={{ maxHeight: '260px', overflow: 'auto' }}>
            <table class="t"><tbody>{revs.map(r => <tr><td class="mono">r{r.rev}</td><td class="small">{new Date(r.savedAt).toLocaleString()}</td><td class="small muted">{fmtBytes(r.size)}</td><td><Btn small onClick={() => restoreRevision(r.rev)}>{t('Restore')}</Btn></td></tr>)}</tbody></table>
          </div>
        </Panel>}
      </div>
    </div>
  );
}

export function QC() {
  const p = useStore(s => s.project)!;
  const [issues, setIssues] = useState<QcIssue[] | null>(null);
  const [mixInfo, setMixInfo] = useState('');
  const run = (withMix: boolean) => {
    let mix;
    if (withMix && runtime.wasm) {
      const end = Math.max(projectEnd(p), p.sampleRate);
      store.set({ busy: t('Rendering mix for analysis…') });
      try {
        const r = renderProject(runtime.wasm, p, id => runtime.pcm.get(id), 0, end);
        mix = { ...r.analysis, durationSec: r.frames / p.sampleRate };
        setMixInfo(`${t('Mix')}: ${r.analysis.integratedLufs < -150 ? '—' : r.analysis.integratedLufs.toFixed(1)} LUFS · TP ${r.analysis.truePeakDb.toFixed(2)} dBTP · LRA ${r.analysis.lra.toFixed(1)} LU · ${t('rendered in')} ${r.ms.toFixed(0)} ms (${((r.frames / p.sampleRate) / (r.ms / 1000)).toFixed(0)}× ${t('realtime on this PC')})`);
      } finally { store.set({ busy: undefined }); }
    }
    const clips = runtime.wasm ? p.clips.filter(c => byId(p.tracks, c.trackId)?.kind !== 'original').slice(0, 300).flatMap(c => {
      const pcm = runtime.pcm.get(c.mediaId); if (!pcm) return [];
      const a = runtime.wasm!.analyze(pcm.map(ch => ch.subarray(c.srcOffset, c.srcOffset + c.length)), p.sampleRate);
      return [{ clipId: c.id, peakDb: a.peakDb, clippedSamples: a.clippedSamples, noiseFloorDb: a.noiseFloorDb, rmsDb: a.rmsDb }];
    }) : [];
    setIssues(runQc(p, { mix, clips, expectedDurationSec: mix ? Math.max(projectEnd(p), p.sampleRate) / p.sampleRate : undefined }));
  };
  const matchLoudness = () => {
    const w = runtime.wasm; if (!w) return;
    const prof = LOUDNESS_PROFILES.find(x => x.id === p.settings.loudnessProfile) ?? LOUDNESS_PROFILES[0];
    const end = Math.max(projectEnd(p), p.sampleRate);
    const before = renderProject(w, p, id => runtime.pcm.get(id), 0, end).analysis;
    const c = loudnessCorrection(before.integratedLufs, before.truePeakDb, prof.targetLufs, prof.maxTruePeak);
    if (!c) { toast(t('Mix is silent — nothing to match'), 'warn'); return; }
    edit('Match loudness target', d => { d.master.gainDb = Math.max(-60, Math.min(12, d.master.gainDb + c.gainDb)); if (c.needLimiter) { d.master.fx[FX.LIM_ON] = 1; d.master.fx[FX.LIM_CEIL] = c.ceiling; } });
    const after = renderProject(w, store.state.project!, id => runtime.pcm.get(id), 0, end).analysis;
    setMixInfo(`${t('Loudness match')}: ${before.integratedLufs.toFixed(1)} → ${after.integratedLufs.toFixed(1)} LUFS (${t('target')} ${prof.targetLufs}), TP ${before.truePeakDb.toFixed(2)} → ${after.truePeakDb.toFixed(2)} dBTP${c.needLimiter ? ` · ${t('master limiter enabled at')} ${c.ceiling} dB` : ''}`);
  };
  const counts = issues ? { error: issues.filter(i => i.severity === 'error').length, warning: issues.filter(i => i.severity === 'warning').length, info: issues.filter(i => i.severity === 'info').length } : null;
  return (
    <div class="col">
      <Panel title={t('Quality control')}>
        <div class="row">
          <Btn kind="primary" data-testid="run-qc" onClick={() => run(true)}>{t('Run QC (with mix loudness)')}</Btn>
          <Btn onClick={() => run(false)}>{t('Quick QC (project only)')}</Btn>
          <div style={{ width: '240px' }}><Select label="profile" value={p.settings.loudnessProfile} options={LOUDNESS_PROFILES.map(l => [l.id, l.name] as [string, string])} onChange={v => edit('Loudness profile', d => { d.settings.loudnessProfile = v; })} /></div>
          <Btn data-testid="match-loudness" onClick={matchLoudness}>{t('Match loudness target')}</Btn>
          {counts && <span class="small"><b class="sev-error">{counts.error}</b> {t('errors')} · <b class="sev-warning">{counts.warning}</b> {t('warnings')} · <b class="sev-info">{counts.info}</b> {t('info')}</span>}
        </div>
        {mixInfo && <div class="small mono" style={{ marginTop: '6px' }} data-testid="qc-mix">{mixInfo}</div>}
      </Panel>
      {issues && <div class="panel" data-testid="qc-issues">
        {!issues.length && <Empty>{t('No issues found.')}</Empty>}
        {issues.map(i => <div class="issue">
          <span class={`sev-${i.severity} small`}>{t(i.severity)}</span>
          <span class="small muted">{t(i.category)}</span>
          <span>{i.message}{i.fix && <div class="small muted">→ {i.fix}</div>}</span>
          {i.pos !== undefined ? <Btn small onClick={() => { seek(i.pos!); const sel = { ...store.state.sel, cueId: i.cueId ?? store.state.sel.cueId, clipId: i.clipId }; store.set(store.state.ui === 'simple' ? { sel, workspace: 'studio', sheet: i.cueId ? undefined : 'timeline' } : { sel, workspace: i.cueId ? 'studio' : 'timeline' }); }}>{formatClock(i.pos, p.sampleRate)} ↗</Btn> : <span />}
        </div>)}
      </div>}
    </div>
  );
}

export function ExportPage() {
  const p = useStore(s => s.project)!;
  const sel = useStore(s => s.sel);
  const [fmt, setFmt] = useState<WavFormat>('pcm24');
  const [range, setRange] = useState<'project' | 'cue'>('project');
  const [report, setReport] = useState<ExportReport | null>(null);
  const [ch, setCh] = useState('');
  const run = async (mix: boolean, stems: boolean) => {
    try { setReport(await exportAudio({ range: exportRange(p, range, sel.cueId), format: fmt, mix, stems })); toast(t('Export finished — see verification below'), 'ok'); }
    catch (e) { toast((e as Error).message, 'error'); }
  };
  return (
    <div class="grid2">
      <div class="col">
        <Panel title={t('Audio (WAV / BWF)')} extra={<Badge kind="real" />}>
          <div class="row">
            <div style={{ width: '170px' }}><Select label="format" value={fmt} options={[['pcm24', 'WAV 24-bit'], ['pcm16', 'WAV 16-bit (TPDF dither)'], ['float32', 'WAV 32-bit float']]} onChange={setFmt} /></div>
            <div style={{ width: '200px' }}><Select label="range" value={range} options={[['project', t('Whole project')], ['cue', t('Selected cue')]]} onChange={setRange} /></div>
          </div>
          <div class="row" style={{ marginTop: '8px' }}>
            <AsyncBtn kind="primary" data-testid="export-mix" onClick={() => run(true, false)}>⤓ {t('Full mix')}</AsyncBtn>
            <AsyncBtn onClick={() => run(false, true)}>⤓ {t('Stems (per track)')}</AsyncBtn>
            <AsyncBtn onClick={() => run(true, true)}>⤓ {t('Mix + stems (ZIP)')}</AsyncBtn>
          </div>
          <div class="small muted" style={{ marginTop: '6px' }}>{t('48 kHz, rendered offline by the same C++ engine used for playback. BWF bext TimeReference = start position.')}</div>
        </Panel>
        <Panel title={t('Subtitles & script')} extra={<Badge kind="real" />}>
          <div class="row">
            <Btn onClick={() => exportSubtitles('srt', 'cues')}>SRT ({t('cues')})</Btn>
            <Btn onClick={() => exportSubtitles('vtt', 'cues')}>VTT</Btn>
            <Btn onClick={() => exportSubtitles('ass', 'cues')}>ASS</Btn>
            <Btn onClick={() => exportSubtitles('srt', 'cues', 'original')}>SRT ({t('original')})</Btn>
            <Btn onClick={() => exportSubtitles('srt', 'subtitles')}>SRT ({t('subtitle track')})</Btn>
            <Btn onClick={exportCueSheet}>CSV + JSON {t('cue sheet')}</Btn>
            <Btn onClick={() => downloadBytes('\uFEFF' + toCSV(retakeRows(p)), `${p.name.replace(/[^\p{L}\p{N}_ -]/gu, '_')}_retakes.csv`, 'text/csv;charset=utf-8')}>{t('Retake list (CSV)')}</Btn>
          </div>
        </Panel>
        <Panel title={t('Interchange & team')}>
          <div class="row">
            <Btn onClick={async () => setReport(await exportReaper())}>⤓ REAPER (.RPP + WAV)</Btn><Badge kind="partial" />
          </div>
          <div class="row" style={{ marginTop: '8px' }}>
            <Btn onClick={exportArchive}>⤓ {t('Project archive (.inkbeat.zip)')}</Btn>
          </div>
          <div class="row" style={{ marginTop: '8px' }}>
            <div style={{ width: '180px' }}><Select label="character" value={ch} options={[['', t('All characters')], ...p.characters.map(c => [c.id, c.name] as [string, string])]} onChange={setCh} /></div>
            <Btn onClick={() => exportActor(ch || undefined)}>⤓ {t('Actor package')}</Btn>
            <Btn data-testid="actor-pdf" onClick={() => exportActorPdf(ch || undefined)}>📄 {t('Script (PDF)')}</Btn>
            <Btn onClick={async () => { const [f] = await pickFiles('.zip'); if (f) importActorReturn(f); }}>⤒ {t('Import returned takes (ZIP)')}</Btn>
          </div>
          <div class="small muted">{t('Actors return WAV files named <number>_<cue id>.wav; they are matched to cues by the stable cue ID.')}</div>
        </Panel>
        <VideoExportPanel />
      </div>
      <div class="col">
        <Panel title={t('Last export verification')}>
          {!report ? <Empty>{t('Run an export to see verification results.')}</Empty> : <div data-testid="export-report">
            {report.analysis && <div class="small mono">LUFS {report.analysis.integratedLufs < -150 ? '—' : report.analysis.integratedLufs.toFixed(1)} · TP {report.analysis.truePeakDb.toFixed(2)} dBTP · Peak {report.analysis.peakDb.toFixed(2)} dBFS · {report.analysis.durationSec.toFixed(3)} s · {t('render')} {report.renderMs?.toFixed(0)} ms ({report.realtimeFactor?.toFixed(0)}× RT)</div>}
            {report.files.map(f => <div style={{ marginTop: '8px' }}>
              <div><b>{f.name}</b> <span class="small muted">{fmtBytes(f.size)}</span> {f.verified ? <span class="badge real">VERIFIED</span> : <span class="badge unavailable">NOT VERIFIED</span>}</div>
              <div class="small muted">{f.checks.join(' · ')}</div>
            </div>)}
          </div>}
        </Panel>
      </div>
    </div>
  );
}

function VideoExportPanel() {
  const p = useStore(s => s.project)!;
  const [burn, setBurn] = useState<'none' | 'cues' | 'subtitles'>('none');
  const [prog, setProg] = useState('');
  const [vf, setVf] = useState<number | null>(null);
  const [res, setRes] = useState<VideoExportResult | null>(null);
  const [ctl, setCtl] = useState<AbortController | null>(null);
  const unsupported = videoExportSupported();
  const run = async () => {
    const ac = new AbortController(); setCtl(ac); setRes(null);
    try {
      setVf(0);
      const fileName = `${p.name.replace(/[^\p{L}\p{N}_ -]/gu, '_')}_dub.mp4`;
      const r = await exportVideo({ burn, signal: ac.signal, fileName, onProgress: (f, l) => { setProg(`${t(l)} — ${Math.round(f * 100)}%`); setVf(f); } });
      setRes(r); setProg(''); setVf(null);
      if (!r.savedAs) downloadBytes(r.bytes, fileName, 'video/mp4');
      toast(r.verified ? t('Video exported and verified') : t('Video exported, verification failed — see details'), r.verified ? 'ok' : 'warn');
    } catch (e) { setProg(''); toast((e as Error).message, (e as Error).name === 'AbortError' ? 'info' : 'error'); }
    finally { setCtl(null); setVf(null); }
  };
  return (
    <Panel title={t('Video (MP4 with new mix)')} extra={<Badge kind={unsupported ? 'unavailable' : 'partial'} />}>
      {unsupported ? <div class="small muted">{unsupported}</div> : !p.video ? <div class="small muted">{t('Import a reference video first.')}</div> : <>
        <div class="row">
          <div style={{ width: '220px' }}><Select label="burn" value={burn} options={[['none', t('No burned-in subtitles')], ['cues', t('Burn in cue text')], ['subtitles', t('Burn in subtitle track')]]} onChange={setBurn} /></div>
          {!ctl ? <Btn kind="primary" data-testid="export-video" onClick={run}>⤓ MP4</Btn> : <Btn kind="danger" onClick={() => ctl.abort()}>{t('Cancel')}</Btn>}
          {prog && <span class="row small mono" style={{ gap: '6px' }}><ProgressRing f={vf ?? 0} size={22} stroke={3} />{prog}</span>}
        </div>
        {vf !== null && <div style={{ marginTop: '6px' }}><ProgressBar f={vf} /></div>}
        <div class="small muted" style={{ marginTop: '6px' }}>{t('Without burned-in subtitles the picture is copied from your file unchanged (fast, no quality loss). With burned-in subtitles every frame is re-encoded (slow for long videos). Sound: the engine mix (AAC or Opus).')}</div>
        {res?.loudness && <div class="small mono" style={{ marginTop: '6px' }} data-testid="video-loudness">🔊 {res.loudness.profile}: {res.loudness.before.toFixed(1)} → {res.loudness.after.toFixed(1)} LUFS, {res.loudness.truePeakDb.toFixed(1)} dBTP{res.loudness.limited ? ` (${t('limiter')})` : ''}</div>}
        {res && <div style={{ marginTop: '8px' }} data-testid="video-report">
          <div>{res.verified ? <span class="badge real">VERIFIED</span> : <span class="badge unavailable">NOT VERIFIED</span>} <span class="small mono">{res.mode === 'copy' ? t('stream copy') : t('re-encoded')} · {res.videoCodec} + {res.audioCodec} · {res.frames} {t('frames')} · {res.savedAs ? res.savedAs : `${(res.bytes.length / 1e6).toFixed(1)} MB`} · {(res.ms / 1000).toFixed(1)} s</span></div>
          <div class="small muted">{res.checks.join(' · ')}</div>
        </div>}
      </>}
    </Panel>
  );
}

export function Models() {
  return (
    <div class="col">
      <Panel title={t('Capabilities in this build')}>
        <div class="small muted">REAL WEB = {t('implemented and working in this browser')} · PARTIAL = {t('works with stated limits')} · NATIVE ONLY = {t('needs the mobile/native build')} · DEMO = {t('simulated/test only')} · UNAVAILABLE = {t('not implemented')}</div>
        <table class="t cap" style={{ marginTop: '8px' }} data-testid="capabilities"><thead><tr><th>{t('Area')}</th><th>{t('Feature')}</th><th>{t('Status')}</th><th>{t('Notes')}</th></tr></thead><tbody>
          {CAPABILITIES.map(c => <tr><td>{c.area}</td><td>{c.feature}</td><td><Badge kind={c.status === 'real' ? 'real' : c.status === 'partial' ? 'partial' : c.status === 'native' ? 'native' : c.status === 'demo' ? 'demo' : 'unavailable'} /></td><td class="small muted">{c.note}</td></tr>)}
        </tbody></table>
      </Panel>
      <Panel title={t('Model manager')}>
        <div class="small muted">{t('No ML models are installed. Each model needs: license check (code + weights), SHA256-pinned download with explicit consent, disk/RAM check. Candidates:')}</div>
        <table class="t" style={{ marginTop: '8px' }}><thead><tr><th>{t('Model')}</th><th>{t('Task')}</th><th>{t('License (to verify)')}</th><th>{t('Size')}</th><th>{t('Status')}</th></tr></thead><tbody>
          {MODEL_CANDIDATES.map(m => <tr><td>{m.id}</td><td>{m.task}</td><td class="small">{m.license}</td><td class="small">{m.size}</td><td class="small muted">{m.status}</td></tr>)}
        </tbody></table>
      </Panel>
    </div>
  );
}

export function Settings() {
  const p = useStore(s => s.project);
  const lang = useStore(s => s.lang), theme = useStore(s => s.theme), scale = useStore(s => s.textScale);
  const mic = useStore(s => s.mic);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [dev, setDev] = useState('');
  const [cal, setCal] = useState('');
  const [bench, setBench] = useState('');
  useEffect(() => { runtime.listInputs().then(setDevices); getKv<string>('inputDevice').then(v => setDev(v ?? '')); }, [mic.open]);
  const calibrate = async () => {
    try {
      if (!mic.open && !(await openMic(dev || undefined))) return;
      setCal(t('Measuring… keep quiet, speakers on'));
      const r = await runtime.calibrateLatency();
      if (r.latencyMs === null) { setCal(r.detail); return; }
      setCal(`${t('Round-trip latency')}: ${r.latencyMs.toFixed(1)} ms (${r.detail}, ${t('confidence')} ${(r.confidence * 100).toFixed(0)}%)`);
      if (p && r.confidence > 0.3) edit('Latency calibration', d => { d.settings.latencyMs = Math.round(r.latencyMs! * 10) / 10; });
    } catch (e) { setCal((e as Error).message); }
  };
  const benchmark = () => {
    const w = runtime.wasm; if (!w) return;
    const eng = w.createEngine(48000, 128);
    const n = 48000 * 10;
    const bufs: number[] = [];
    for (let i = 0; i < 8; i++) { const x = new Float32Array(n); for (let k = 0; k < n; k++) x[k] = Math.sin(k * 0.01 * (i + 1)) * 0.2; bufs.push(eng.loadBuffer([x])); }
    for (let i = 0; i < 8; i++) { eng.setTrack(i, -6, 0, false, false, false); eng.addClip(i, bufs[i], 0, 0, n, 0, 0, 0, false); const fx = w.fxDefaults(); [4, 9, 14, 19, 34, 30, 48].forEach(k => (fx[k] = 1)); eng.setFx(i, fx); }
    const L = new Float32Array(128), R = new Float32Array(128);
    const t0 = performance.now(); for (let pos = 0; pos < n; pos += 128) eng.renderInto(pos, L, R); const ms = performance.now() - t0;
    eng.destroy();
    setBench(`8 ${t('tracks')} × (EQ×4 + de-esser + comp + reverb), 10 s @48 kHz in 128-frame blocks: ${ms.toFixed(0)} ms → ${(10000 / ms).toFixed(1)}× ${t('realtime (main thread, this PC)')}`);
  };
  return (
    <div class="grid2">
      <div class="col">
        <UpdatesPanel />
        <Panel title={t('Interface')}>
          <div class="grid3">
            <Select label="lang" value={lang} options={[['uk', 'Українська'], ['en', 'English']]} onChange={v => { store.set({ lang: v as Lang }); savePrefs(); }} />
            <Select label="theme" value={theme} options={[['dark', t('Dark')], ['light', t('Light')], ['contrast', t('High contrast')]]} onChange={v => { store.set({ theme: v as Theme }); savePrefs(); }} />
            <Select label="scale" value={String(scale)} options={[['0.9', '90%'], ['1', '100%'], ['1.15', '115%'], ['1.3', '130%'], ['1.5', '150%']]} onChange={v => { store.set({ textScale: Number(v) }); savePrefs(); }} />
          </div>
        </Panel>
        <Panel title={t('Input & latency')}>
          <div class="row">
            <div style={{ minWidth: '240px', flex: 1 }}><Select label="input" value={dev} options={[['', t('Default input')], ...devices.map(d => [d.deviceId, d.label || d.deviceId.slice(0, 8)] as [string, string])]} onChange={v => { setDev(v); setKv('inputDevice', v); }} /></div>
            <Btn onClick={() => openMic(dev || undefined)}>{mic.open ? t('Reopen microphone') : t('Open microphone')}</Btn>
          </div>
          <div class="small muted" style={{ marginTop: '4px' }}>{mic.open ? `${t('Active')}: ${mic.label}` : mic.error ?? ''} {mic.simulated && <Badge kind="demo" />}</div>
          {p && <>
            <div class="row" style={{ marginTop: '8px' }}>
              <label class="inline">{t('Take latency compensation')} <NumIn value={p.settings.latencyMs} step={0.5} min={0} max={1000} onCommit={v => edit('Latency', d => { d.settings.latencyMs = v; })} style={{ width: '90px' }} /> ms</label>
              <Btn onClick={calibrate}>{t('Calibrate (loopback)')}</Btn>
            </div>
            <div class="small" style={{ marginTop: '4px' }}>{cal}</div>
            <div class="small muted">{t('Bluetooth headphones add 100–300 ms of variable latency — use wired headphones for ADR.')}</div>
          </>}
        </Panel>
        <Panel title={t('Engine benchmark')}>
          <Btn onClick={benchmark}>{t('Run benchmark')}</Btn>
          <div class="small mono" style={{ marginTop: '6px' }}>{bench}</div>
        </Panel>
      </div>
      {p ? <Panel title={t('Project settings')}>
        <div class="grid2">
          <label class="field"><span>{t('Pre-roll (ms)')}</span><NumIn value={p.settings.preRollMs} step={100} min={0} max={10000} onCommit={v => edit('Pre-roll', d => { d.settings.preRollMs = v; })} /></label>
          <label class="field"><span>{t('Post-roll (ms)')}</span><NumIn value={p.settings.postRollMs} step={100} min={0} max={10000} onCommit={v => edit('Post-roll', d => { d.settings.postRollMs = v; })} /></label>
          <label class="field"><span>{t('Frame rate')}</span><Select value={p.fps} options={Object.values(FPS).map(f => [f.id, f.label] as [FpsId, string])} onChange={v => edit('FPS', d => { d.fps = v; })} /></label>
          <label class="field"><span>{t('Recording format')}</span><Select value={p.settings.recordFormat} options={[['wav24', 'WAV 24-bit'], ['wav16', 'WAV 16-bit'], ['wav32f', 'WAV 32-bit float']]} onChange={v => edit('Record format', d => { d.settings.recordFormat = v as any; })} /></label>
          <label class="field"><span>{t('Video offset (ms)')}</span><NumIn value={Math.round(((p.video?.offset ?? 0) / p.sampleRate) * 1000)} step={1} onCommit={v => edit('Video offset', d => { if (d.video) d.video.offset = Math.round(v * d.sampleRate / 1000); })} /></label>
          <label class="field"><span>{t('Project name')}</span><input type="text" value={p.name} onChange={e => edit('Rename project', d => { d.name = (e.target as HTMLInputElement).value; })} onKeyDown={e => e.stopPropagation()} /></label>
        </div>
        <div class="col" style={{ marginTop: '10px' }}>
          <Toggle label={t('Three beeps before the line')} value={p.settings.beeps} onChange={v => edit('Beeps', d => { d.settings.beeps = v; })} />
          <Toggle label={t('Visual countdown')} value={p.settings.countdown} onChange={v => edit('Countdown', d => { d.settings.countdown = v; })} />
          <Toggle label={t('Snap to frames / cues')} value={p.settings.snap} onChange={v => edit('Snap', d => { d.settings.snap = v; })} />
        </div>
        <div class="small muted" style={{ marginTop: '10px' }}>{t('Sample rate')}: {p.sampleRate} Hz · {t('schema')} v{p.schema} · ID {p.id}</div>
      </Panel> : <Empty>{t('Open a project to edit project settings.')}</Empty>}
    </div>
  );
}

export function Help() {
  const keys: [string, string][] = [['Space', t('Play / stop')], ['R', t('Record selected cue')], ['Esc', t('Stop')], ['S', t('Split at playhead')], ['Delete', t('Delete selected clip')], ['N / P', t('Next / previous cue')], ['C', t('Add cue at playhead')], ['Home', t('Go to start')], ['Ctrl+Z / Ctrl+Y', t('Undo / redo')], ['Ctrl+S', t('Save now')], ['Ctrl+wheel', t('Zoom timeline')], ['Alt+drag', t('Pan timeline')]];
  return (
    <div class="grid2">
      <Panel title={t('Keyboard shortcuts')}><table class="t"><tbody>{keys.map(([k, v]) => <tr><td><span class="kbd">{k}</span></td><td>{v}</td></tr>)}</tbody></table></Panel>
      <Panel title={t('Quick start')}>
        <ol class="small">
          <li>{t('Projects → Open demo project (or create one and drag a video/SRT into the window).')}</li>
          <li>{t('Dubbing: pick a cue, press REC (allow the microphone). Pre-roll, beeps and countdown run; recording stops after the cue.')}</li>
          <li>{t('No microphone? Use “Import take” with a WAV file.')}</li>
          <li>{t('Rate/approve takes; edit on the Timeline; set FX in the Mixer (A/B with bypass).')}</li>
          <li>{t('QC → Run QC. Export → Full mix / stems / SRT / archive.')}</li>
        </ol>
        <div class="small muted">{t('This is the browser workbench of INKBEAT DUB STUDIO. Measurements are for this PC only; phone latency/thermal/USB tests are pending hardware.')}</div>
        <p><a href="report.html" target="_blank" rel="noopener">{t('Open test & capability report')}</a></p>
      </Panel>
    </div>
  );
}

export { Toggle };

function UpdatesPanel() {
  const [on, setOn] = useState(autoAtLaunchAllowed());
  const st = getUpdateStatus();
  return (
    <Panel title={t('Updates')}>
      <Toggle label={t('Install updates automatically when the program starts')} value={on} onChange={v => { setAutoAtLaunch(v); setOn(v); }} />
      <div class="small muted" style={{ marginTop: '4px' }}>{t('While the program is open, a new version only shows a message — it installs when you click, never during recording or processing.')}</div>
      <div class="small mono" style={{ marginTop: '6px' }}>{t('Version')} {st.current}{st.latest ? ` · ${t('latest')} ${st.latest}` : ''}</div>
    </Panel>
  );
}
