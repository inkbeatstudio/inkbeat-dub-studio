// Keyboard shortcuts overlay ("?" key or the button in Help/top bar).
import { useEffect, useState } from 'preact/hooks';
import { getKeys, setKey, resetKeys, keyName, KEY_LABELS, KeyAction } from '../app/keymap';
import { store, useStore } from '../app/store';
import { Btn } from './widgets';
import { t } from './i18n';
import { downloadBytes } from '../app/media';

const FIXED: [string, string][] = [['Shift + Delete', 'Delete and close the gap'], ['Ctrl + Z', 'Undo'], ['Ctrl + Y / Ctrl + Shift + Z', 'Redo'], ['Ctrl + S', 'Save now'], ['?', 'This list']];

let waiting: KeyAction | null = null;

export function Shortcuts() {
  const open = useStore(s => s.shortcuts);
  const [, bump] = useState(0);
  const [wait, setWaitState] = useState<KeyAction | null>(null);
  // The capture listener is permanent and reads the waiting action from a module variable, so a key
  // pressed right after clicking "Change" is never missed (effects run after paint).
  const setWait = (a: KeyAction | null) => { waiting = a; setWaitState(a); };
  useEffect(() => {
    const grab = (e: KeyboardEvent) => {
      const a = waiting; if (!a) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(e.code)) return;
      if (e.code !== 'Escape' || a === 'stop') setKey(a, e.code);
      setWait(null); bump(x => x + 1);
    };
    addEventListener('keydown', grab, { capture: true }); return () => removeEventListener('keydown', grab, { capture: true });
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && store.state.shortcuts) { store.set({ shortcuts: false }); return; }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === '?' || (e.shiftKey && e.code === 'Slash')) { e.preventDefault(); store.set({ shortcuts: !store.state.shortcuts }); }
      else if (e.key === 'Escape' && store.state.shortcuts) store.set({ shortcuts: false });
    };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, []);
  if (!open) return null;
  return (
    <div class="tour-backdrop" role="dialog" aria-modal="true" aria-label={t('Keyboard shortcuts')} onClick={e => { if (e.target === e.currentTarget) store.set({ shortcuts: false }); }} data-testid="shortcuts">
      <div class="tour-card" style={{ textAlign: 'left', width: 'min(560px, 100%)' }}>
        <h2 style={{ marginTop: 0 }}>⌨ {t('Keyboard shortcuts')}</h2>
        <table class="t"><tbody>
          {(Object.keys(KEY_LABELS) as KeyAction[]).map(a => <tr>
            <td style={{ width: '150px' }}>{wait === a ? <span class="kbd key-wait">{t('press a key…')}</span> : <span class="kbd">{keyName(getKeys()[a])}</span>}</td>
            <td>{t(KEY_LABELS[a])}</td>
            <td style={{ textAlign: 'right' }}><Btn small data-testid={`key-${a}`} onClick={() => setWait(wait === a ? null : a)}>{wait === a ? t('Cancel') : t('Change')}</Btn></td>
          </tr>)}
          {FIXED.map(([k, v]) => <tr><td><span class="kbd">{k}</span></td><td>{t(v)}</td><td /></tr>)}
        </tbody></table>
        <div class="small muted" style={{ marginTop: '4px' }}>{t('Keys follow their position on the keyboard, so they work with any layout. If a key is already used, the two actions swap.')} <a href="#" onClick={e => { e.preventDefault(); resetKeys(); bump(x => x + 1); }}>{t('Reset to defaults')}</a></div>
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
