// Keyboard shortcuts overlay ("?" key or the button in Help/top bar).
import { useEffect } from 'preact/hooks';
import { store, useStore } from '../app/store';
import { Btn } from './widgets';
import { t } from './i18n';
import { downloadBytes } from '../app/media';

const KEYS: [string, string][] = [
  ['Space', 'Play / stop'], ['R', 'Record the selected line'], ['Esc', 'Stop recording or playback'], ['N / P', 'Next / previous line'],
  ['Home', 'Go to start'], ['C', 'Add a line at the playhead'], ['S', 'Split the selected clip'], ['Delete', 'Delete the selected clip'],
  ['Shift + Delete', 'Delete and close the gap'], ['Ctrl + Z', 'Undo'], ['Ctrl + Y / Ctrl + Shift + Z', 'Redo'], ['Ctrl + S', 'Save now'], ['?', 'This list'],
];

export function Shortcuts() {
  const open = useStore(s => s.shortcuts);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === '?') { e.preventDefault(); store.set({ shortcuts: !store.state.shortcuts }); }
      else if (e.key === 'Escape' && store.state.shortcuts) store.set({ shortcuts: false });
    };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, []);
  if (!open) return null;
  return (
    <div class="tour-backdrop" role="dialog" aria-modal="true" aria-label={t('Keyboard shortcuts')} onClick={e => { if (e.target === e.currentTarget) store.set({ shortcuts: false }); }} data-testid="shortcuts">
      <div class="tour-card" style={{ textAlign: 'left', width: 'min(560px, 100%)' }}>
        <h2 style={{ marginTop: 0 }}>⌨ {t('Keyboard shortcuts')}</h2>
        <table class="t"><tbody>{KEYS.map(([k, v]) => <tr><td><span class="kbd">{k}</span></td><td>{t(v)}</td></tr>)}</tbody></table>
        <div class="row" style={{ marginTop: '12px' }}>
          <Btn small onClick={async () => { const { buildReport } = await import('../app/diagnostics'); downloadBytes(await buildReport(), `inkbeat-report-${new Date().toISOString().slice(0, 10)}.json`, 'application/json'); }}>🩺 {t('Save a diagnostic report')}</Btn>
          <span class="small muted">{t('For support: versions, device, timings and errors only — no video, sound or text. Nothing is sent automatically.')}</span>
          <span class="spacer" />
          <Btn kind="primary" onClick={() => store.set({ shortcuts: false })}>{t('Close')}</Btn>
        </div>
      </div>
    </div>
  );
}
