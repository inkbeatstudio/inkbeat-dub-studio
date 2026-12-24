import { useState } from 'preact/hooks';
import { useStore } from '../app/store';
import { pauseAuto, resumeAuto, skipSceneScan, cancelAuto } from '../app/autoprep';
import { Btn, Spinner, ProgressBar } from './widgets';
import { t } from './i18n';

/** Translate "Stage 41% (~2 min) · Other stage 10%" part by part (numbers stay as they are). */
export function translateProgress(s: string): string {
  return s.split(' · ').map(part => {
    const named = part.match(/^(Importing|Reading video|Loading file|Decoding audio|Rendering|Importing actor takes|Building archive|Opening project)(?::)? ?(.*?)(…)?$/);
    if (named && !named[2]) return t(named[1] + '…') !== named[1] + '…' ? t(named[1] + '…') : t(named[1]) + '…';
    if (named) return `${t(named[1])}: ${named[2]}`;
    const m = part.match(/^(.*?)((?: \d+%)?(?: \(~\d+ (?:s|min)\))?)$/);
    if (!m) return t(part);
    const tail = m[2].replace(/(\d+) min\)/, (_, n) => `${n} ${t('min')})`).replace(/(\d+) s\)/, (_, n) => `${n} ${t('s')})`);
    return t(m[1]) + tail;
  }).join(' · ');
}

let pausedFlag = false;
/** Pause / skip scenes / cancel for the running automatic analysis (not for a plain import). */
export function TaskControls({ task }: { task: string }) {
  const [paused, setPaused] = useState(pausedFlag);
  if (/^(Importing|Reading video|Loading file|Decoding audio:|Processing take)/.test(task)) return null;
  const separating = /^(Separating voices|Downloading the voice separation)/.test(task);
  const toggle = () => { if (paused) resumeAuto(); else pauseAuto(); pausedFlag = !paused; setPaused(!paused); };
  return (
    <div class="row">
      {!separating && <Btn small onClick={toggle}>{paused ? '▶ ' + t('Resume') : '❚❚ ' + t('Pause')}</Btn>}
      {/Scanning video/.test(task) && <Btn small data-testid="bgtask-skip-scenes" onClick={skipSceneScan}>⏭ {t('Skip scene scan')}</Btn>}
      <Btn small kind="danger" data-testid="bgtask-cancel" onClick={() => { pausedFlag = false; setPaused(false); cancelAuto(); }}>{t('Cancel')}</Btn>
    </div>
  );
}

/** Corner panel for background work: the studio stays usable while it runs. Hidden on the simple
 *  Home step, which shows the same progress as a large checklist. */
export function BackgroundTask() {
  const task = useStore(s => s.bgTask);
  const onHome = useStore(s => s.ui === 'simple' && s.workspace === 'home');
  const steps = useStore(s => s.steps);
  const [mini, setMini] = useState(false);
  if (!task || onHome) return null;
  const run = steps.find(x => x.state === 'run' && x.f !== undefined);
  // Closing only hides the panel; the work goes on, a small pill brings it back.
  if (mini) return <button class="bgtask-pill" data-testid="bgtask-pill" title={translateProgress(task)} onClick={() => setMini(false)}><Spinner size={12} /> {run ? `${Math.round(overallOf(steps) * 100)}%` : t('Working…')}</button>;
  return (
    <div class="bgtask" role="status" data-testid="bgtask">
      <div class="bgtask-text"><Spinner size={14} /> {pausedFlag ? t('Paused') + ' · ' : ''}{translateProgress(task)}<button class="toast-x" aria-label={t('Hide')} title={t('Hide (the work continues)')} data-testid="bgtask-hide" onClick={() => setMini(true)}>✕</button></div>
      <ProgressBar f={run ? overallOf(steps) : undefined} thin />
      <TaskControls task={task} />
    </div>
  );
}
function overallOf(steps: { state: string; f?: number }[]) {
  const c = steps.filter(s => s.state !== 'skip'); if (!c.length) return 0;
  return c.reduce((a, s) => a + (s.state === 'done' ? 1 : s.state === 'run' ? (s.f ?? 0.3) : 0), 0) / c.length;
}
