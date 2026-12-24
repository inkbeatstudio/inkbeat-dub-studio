import { useEffect, useState } from 'preact/hooks';
import { getUpdateStatus, onUpdateStatus, startUpdate, dismissUpdate, postponeAutoUpdate, UpdateStatus } from '../app/updates';
import { saveNow, toast } from '../app/store';
import { Btn, Spinner, ProgressBar } from './widgets';
import { t } from './i18n';

export function UpdateBanner() {
  const [s, setS] = useState<UpdateStatus>(getUpdateStatus());
  const [notes, setNotes] = useState(false);
  useEffect(() => onUpdateStatus(setS), []);
  // Always render a node: the app shell is a CSS grid with a fixed row order.
  // Launch-time automatic update: full-screen progress, can be postponed.
  if (s.auto && (s.state === 'downloading' || s.state === 'ready')) return (
    <div class="update-slot"><div class="tour-backdrop" role="dialog" aria-modal="true" data-testid="auto-update">
      <div class="tour-card">
        <div class="tour-icon" aria-hidden="true">⬆</div>
        <h2>{t('Updating to version')} {s.latest}</h2>
        <p>{s.state === 'ready' ? t('Restarting…') : t('The new version is downloading; the program restarts by itself when it is ready.')}</p>
        <ProgressBar f={(s.progress ?? 0) / 100} />
        <div class="small mono" style={{ marginTop: '6px' }}>{Math.round(s.progress ?? 0)}%</div>
        <div class="row tour-actions"><Btn onClick={postponeAutoUpdate} data-testid="auto-update-later">{t('Update later')}</Btn></div>
      </div>
    </div></div>
  );
  if (s.dismissed || !['available', 'downloading', 'ready'].includes(s.state)) return <div class="update-slot" />;
  const click = async () => {
    const refused = await startUpdate(saveNow);
    if (refused) toast(`${t('Update postponed')}: ${t(refused)}. ${t('Finish the current work and press Update again.')}`, 'warn', 9000);
  };
  return (
    <div class="update-banner" role="status" data-testid="update-banner">
      <span>⬆ <b>{t('New version available')}: {s.latest}</b> <span class="muted">({t('you have')} {s.current})</span></span>
      {s.state === 'downloading' && <span class="row small mono" style={{ gap: '6px', minWidth: '180px' }}><Spinner size={12} />{t('Downloading')} {Math.round(s.progress ?? 0)}%<span style={{ flex: 1 }}><ProgressBar f={(s.progress ?? 0) / 100} thin /></span></span>}
      <span class="spacer" />
      {s.notes && <Btn small onClick={() => setNotes(!notes)}>{t('What’s new')}</Btn>}
      {s.state === 'available' && <Btn small kind="primary" data-testid="update-now" onClick={click}>{s.platform === 'web' ? t('How to update') : s.manual ? t('Download update') : t('Update')}</Btn>}
      {s.state === 'ready' && <Btn small kind="primary" onClick={click}>{t('Restart and install')}</Btn>}
      {s.state === 'available' && <Btn small onClick={dismissUpdate}>{t('Later')}</Btn>}
      <Btn small icon title={t('Close')} aria-label={t('Close')} data-testid="update-close" onClick={dismissUpdate}>✕</Btn>
      {notes && s.notes && <div class="update-notes small">{s.notes}</div>}
      {s.error && s.manual && s.platform === 'desktop' && <div class="update-notes small muted">{t('Automatic install failed; download the new version from GitHub.')}</div>}
      {s.platform === 'web' && <div class="update-notes small muted">{t('Launcher version: run “git pull” in the project folder (Git Bash), then START_PREVIEW.bat again.')}</div>}
    </div>
  );
}
