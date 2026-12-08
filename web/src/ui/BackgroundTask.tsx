import { useState } from 'preact/hooks';
import { useStore } from '../app/store';
import { pauseAuto, resumeAuto, skipSceneScan, cancelAuto } from '../app/autoprep';
import { Btn } from './widgets';
import { t } from './i18n';

/** Translate "Stage 41% (~2 min) · Other stage 10%" part by part (numbers stay as they are). */
export function translateProgress(s: string): string {
  return s.split(' · ').map(part => {
    const m = part.match(/^(.*?)((?: \d+%)?(?: \(~\d+ (?:s|min)\))?)$/);
    if (!m) return t(part);
    const tail = m[2].replace(/(\d+) min\)/, (_, n) => `${n} ${t('min')})`).replace(/(\d+) s\)/, (_, n) => `${n} ${t('s')})`);
    return t(m[1]) + tail;
  }).join(' · ');
}

/** Corner panel for the automatic analysis: the studio stays usable while it runs. */
export function BackgroundTask() {
  const task = useStore(s => s.bgTask);
  const [paused, setPaused] = useState(false);
  if (!task) return null;
  return (
    <div class="bgtask" role="status" data-testid="bgtask">
      <div class="bgtask-text"><span class="spin" aria-hidden="true">◌</span> {paused ? t('Paused') + ' · ' : ''}{translateProgress(task)}</div>
      <div class="row">
        <Btn small onClick={() => { if (paused) resumeAuto(); else pauseAuto(); setPaused(!paused); }}>{paused ? '▶ ' + t('Resume') : '⏸ ' + t('Pause')}</Btn>
        {/Scanning video/.test(task) && <Btn small data-testid="bgtask-skip-scenes" onClick={skipSceneScan}>⏭ {t('Skip scene scan')}</Btn>}
        <Btn small kind="danger" data-testid="bgtask-cancel" onClick={() => { setPaused(false); cancelAuto(); }}>{t('Cancel')}</Btn>
      </div>
    </div>
  );
}
