import { store, toast } from './store';
import { t } from '../ui/i18n';

export type TextStep = { label: string; state: 'wait' | 'run' | 'done' | 'error'; f?: number };
export interface TextJob { auto?: boolean; steps: TextStep[]; err?: string; running: boolean; projectId: string; startedAt: number; done?: number }

const setJob = (j: TextJob | undefined) => store.set({ textJob: j });

export async function startTextJob(modelId: string, translate: boolean, auto = false) {
  if (store.state.textJob?.running) return;
  const p = store.state.project; if (!p) return;
  const ml = await import('./ml');
  const asr = ml.MODEL_REGISTRY.find(m => m.id === modelId) ?? ml.MODEL_REGISTRY.find(m => m.id === 'whisper-base')!;
  const mt = ml.MODEL_REGISTRY.find(m => m.task === 'translate')!;
  const job: TextJob = { auto, steps: [{ label: 'Recognising the lines', state: 'wait' }], running: true, projectId: p.id, startedAt: performance.now() };
  if (translate) job.steps.push({ label: 'Translating to Ukrainian', state: 'wait' });
  const upd = (i: number, x: Partial<TextStep>) => { const cur = store.state.textJob; if (!cur) return; const steps = cur.steps.slice(); steps[i] = { ...steps[i], ...x }; setJob({ ...cur, steps }); };
  setJob(job);
  const bg = (label: string, f: number) => store.set({ bgTask: `${t(label)} ${Math.round(f * 100)}%` });
  try {
    upd(0, { state: 'run', f: 0 });
    let asrDone = false, mtErr: Error | null = null;
    const alongside = translate && await ml.nativeAvailable(asr.id);
    const pid = p.id;
    const todo = () => { const q = store.state.project; return q && q.id === pid ? q.cues.filter(c => c.original.trim() && !c.translation.trim()).map(c => c.id) : []; };
    const mtProgress = () => { const q = store.state.project; if (!q) return; const has = q.cues.filter(c => c.original.trim()); upd(1, { state: 'run', f: has.length ? has.filter(c => c.translation.trim()).length / has.length : 0 }); };
    const mtLoop = translate ? (async () => {
      while (!mtErr) {
        const ids = todo();
        if (!ids.length && asrDone) break;
        if (!asrDone && !alongside) { await new Promise(r => setTimeout(r, 500)); continue; }
        if (ids.length >= 8 || (asrDone && ids.length)) {
          const sent = ids.slice(0, 48);
          let n = 0;
          try { n = await ml.translateSome(mt, sent); } catch (e) { mtErr = e as Error; break; }
          mtProgress();
          if (asrDone) bg('Translating to Ukrainian', store.state.textJob?.steps[1]?.f ?? 0);
          if (!n) break;
        } else await new Promise(r => setTimeout(r, 1200));
      }
    })() : Promise.resolve();
    try {
      await ml.transcribeCues(asr, '', (_s, f) => { upd(0, { f }); bg('Recognising the lines', f); });
    } finally { asrDone = true; }
    upd(0, { state: 'done', f: 1 });
    if (translate) {
      await mtLoop;
      if (mtErr) throw mtErr;
      upd(1, { state: 'done', f: 1 });
    }
    const cur = store.state.textJob;
    setJob(cur && { ...cur, running: false, done: performance.now() - cur.startedAt });
    toast(t('Text added to the lines. Please check it — automatic recognition makes mistakes.'), 'ok', 9000);
  } catch (e) {
    const cur = store.state.textJob;
    if (cur) { const steps = cur.steps.map(s => s.state === 'run' ? { ...s, state: 'error' as const } : s); setJob({ ...cur, steps, running: false, err: (e as Error).message }); }
  } finally { store.set({ bgTask: undefined }); }
}

export function clearTextJob() { if (!store.state.textJob?.running) setJob(undefined); }

let warmed = '';
export async function warmUpRecognition() {
  try {
    const ml = await import('./ml');
    const ap = (await import('./appprefs')).getAppPrefs();
    const id = ap.asrModel !== 'auto' ? ap.asrModel : ml.defaultAsr('standard');
    if (warmed === id) return; warmed = id;
    const e = ml.MODEL_REGISTRY.find(m => m.id === id); if (!e) return;
    await ml.downloadModel(e);
  } catch { warmed = ''; }
}

export async function autoAfterPrepare(projectId: string) {
  const ap = (await import('./appprefs')).getAppPrefs();
  const p = store.state.project; if (!p || p.id !== projectId) return;
  const noText = p.cues.length > 0 && p.cues.every(c => !c.original.trim() && !c.translation.trim());
  if (noText && ap.autoText) {
    const ml = await import('./ml');
    const tier = (await import('./device').then(d => d.detectDevice()).catch(() => ({ tier: 'standard' as const }))).tier;
    const id = ap.asrModel !== 'auto' ? ap.asrModel : ml.defaultAsr(tier);
    await startTextJob(id, store.state.lang === 'uk' && ap.translateAfterAsr, true);
  } else if (noText) warmUpRecognition();
  if (ap.autoVoices && store.state.project?.id === projectId) {
    const v = await import('./voicejob');
    if (v.voiceRemovalNeeded()) await v.runVoiceRemoval(true);
  }
}
