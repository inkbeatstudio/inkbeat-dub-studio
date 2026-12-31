import { store, toast } from './store';
import { t } from '../ui/i18n';

export interface VoiceJob { projectId: string; f: number; stage: string; startedAt: number; running: boolean; err?: string; auto?: boolean }

const set = (j: VoiceJob | undefined) => store.set({ voiceJob: j });

export function voiceRemovalDone(): boolean {
  const p = store.state.project; if (!p) return false;
  if (p.video?.audioMode === 'element') return !!p.video?.altAudioId;
  return p.tracks.some(x => x.name === 'Background (no voices)' && p.clips.some(c => c.trackId === x.id));
}

export function voiceRemovalNeeded(): boolean {
  const p = store.state.project; if (!p || voiceRemovalDone()) return false;
  return p.video?.audioMode === 'element' || p.clips.some(c => p.tracks.find(x => x.id === c.trackId)?.kind === 'original');
}

export async function runVoiceRemoval(auto = false) {
  const p = store.state.project; if (!p || store.state.voiceJob?.running) return;
  const job: VoiceJob = { projectId: p.id, f: 0, stage: 'Preparing', startedAt: performance.now(), running: true, auto };
  set(job);
  const busyBefore = store.state.bgTask;
  if (!busyBefore) store.set({ bgTask: 'Separating voices from the background' });
  try {
    if (!store.state.textJob?.running) await import('./ml').then(m => m.releasePoolNow()).catch(() => {});
    const { removeOriginalVoices } = await import('./autoprep');
    await removeOriginalVoices((stage, f) => {
      const cur = store.state.voiceJob; if (!cur) return;
      set({ ...cur, stage, f });
      if (!store.state.textJob?.running) store.set({ bgTask: `${stage} ${Math.round(f * 100)}%` });
    });
    set(undefined);
    toast(t('Done: the original voices are removed. The original track is muted (unmute it in the mixer to compare).'), 'ok', 10000);
  } catch (e) {
    const cur = store.state.voiceJob;
    if ((e as Error).name === 'AbortError') set(undefined);
    else if (cur) set({ ...cur, running: false, err: (e as Error).message });
  } finally {
    if (!store.state.textJob?.running) store.set({ bgTask: undefined });
  }
}
