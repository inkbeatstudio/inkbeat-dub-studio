import { store, importFiles, closeProject, setKv } from './store';

export async function pipelineBench(url: string, exportToo = true) {
  let t0 = performance.now();
  const at = () => +((performance.now() - t0) / 1000).toFixed(1);
  const marks: Record<string, number> = {};
  const mark = (k: string) => { if (marks[k] === undefined) marks[k] = at(); };
  for (let i = 0; i < 100 && (!store.state.ready || store.state.busy); i++) await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 2000));
  if (store.state.project) await closeProject();
  await setKv('asr.cache', {}).catch(() => {});
  t0 = performance.now();
  const blob = await (await fetch(url)).blob();
  mark('fetched');
  const unsub = store.subscribe(() => {
    const s = store.state;
    for (const st of s.steps) { if (st.state === 'run') mark(`${st.id}_start`); if (st.state === 'done' || st.state === 'skip') mark(`${st.id}_done`); }
    const p = s.project;
    if (p && p.cues.length) mark('first_cue');
    if (p && p.cues.some(c => c.original.trim())) mark('first_text');
    if (s.textJob?.running) mark('text_start');
    if (s.textJob && !s.textJob.running) mark('text_done');
    if (s.voiceJob?.running) mark('voices_start');
  });
  const idle = () => new Promise<void>(res => {
    const check = () => {
      const s = store.state;
      const busy = s.steps.some(x => x.state === 'run') || s.textJob?.running || s.voiceJob?.running || !!s.importing;
      if (!busy && marks.cues_done !== undefined) { setTimeout(() => { const s2 = store.state; if (!(s2.textJob?.running || s2.voiceJob?.running)) res(); else setTimeout(check, 500); }, 2500); }
      else setTimeout(check, 500);
    };
    check();
  });
  await importFiles([new File([blob], 'bench_film.mp4', { type: 'video/mp4' })]);
  mark('prepare_done');
  await idle();
  mark('all_done');
  const v = await import('./voicejob');
  if (v.voiceRemovalDone()) mark('voices_done');
  unsub();
  const p = store.state.project!;
  let exportSec: number | undefined, exportMode: string | undefined; const exportSteps: [string, number][] = [];
  if (exportToo) {
    const { exportVideo } = await import('./videoexport');
    const w = window as unknown as { showSaveFilePicker?: unknown };
    const prev = w.showSaveFilePicker;
    w.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('bench.mp4', { create: true });
    const e0 = performance.now();
    try { const r = await exportVideo({ burn: 'none', fileName: 'bench.mp4', onProgress: (_f, l) => { const k = exportSteps[exportSteps.length - 1]; if (!k || k[0] !== l) exportSteps.push([l, +((performance.now() - e0) / 1000).toFixed(1)]); } }); exportMode = r.mode; } catch (e) { exportMode = 'error: ' + (e as Error).message; }
    exportSec = +((performance.now() - e0) / 1000).toFixed(1);
    w.showSaveFilePicker = prev;
  }
  return {
    marks, cues: p.cues.length, withText: p.cues.filter(c => c.original.trim()).length, translated: p.cues.filter(c => c.translation.trim()).length,
    texts: p.cues.slice().sort((a, b) => a.start - b.start).map(c => [+(c.start / p.sampleRate).toFixed(2), +(c.end / p.sampleRate).toFixed(2), c.original]),
    audioMode: p.video?.audioMode, textErr: store.state.textJob?.err, voiceErr: store.state.voiceJob?.err, exportSec, exportMode, exportSteps,
    asr: (await import('./ml')).lastAsrStats, cores: navigator.hardwareConcurrency, isolated: crossOriginIsolated,
  };
}
