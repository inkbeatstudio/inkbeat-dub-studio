// User-changeable keyboard shortcuts. Keys are physical key codes (KeyboardEvent.code), so they work
// with any keyboard layout (e.g. R still records with the Ukrainian layout, where it types "к").
export type KeyAction = 'play' | 'record' | 'stop' | 'next' | 'prev' | 'home' | 'addCue' | 'split' | 'delete';
export const KEY_LABELS: Record<KeyAction, string> = {
  play: 'Play / stop', record: 'Record the selected line', stop: 'Stop recording or playback', next: 'Next line', prev: 'Previous line',
  home: 'Go to start', addCue: 'Add a line at the playhead', split: 'Split the selected clip', delete: 'Delete the selected clip',
};
export const DEFAULT_KEYS: Record<KeyAction, string> = { play: 'Space', record: 'KeyR', stop: 'Escape', next: 'KeyN', prev: 'KeyP', home: 'Home', addCue: 'KeyC', split: 'KeyS', delete: 'Delete' };

let keys: Record<KeyAction, string> = load();
function load(): Record<KeyAction, string> {
  try { return { ...DEFAULT_KEYS, ...JSON.parse(localStorage.getItem('inkbeat.keys') || '{}') }; } catch { return { ...DEFAULT_KEYS }; }
}
export const getKeys = () => keys;
/** Assign a key; if another action had it, the two swap (no action is ever left without a key). */
export function setKey(action: KeyAction, code: string) {
  const other = (Object.keys(keys) as KeyAction[]).find(a => a !== action && keys[a] === code);
  if (other) keys = { ...keys, [other]: keys[action] };
  keys = { ...keys, [action]: code };
  try { localStorage.setItem('inkbeat.keys', JSON.stringify(keys)); } catch { /* private mode */ }
}
export function resetKeys() { keys = { ...DEFAULT_KEYS }; try { localStorage.removeItem('inkbeat.keys'); } catch { /* ignore */ } }

/** Which action a key press triggers (Backspace also deletes). */
export function actionFor(e: { code: string }): KeyAction | undefined {
  const a = (Object.keys(keys) as KeyAction[]).find(k => keys[k] === e.code);
  if (a) return a;
  if (e.code === 'Backspace' && keys.delete === 'Delete') return 'delete';
  return undefined;
}
/** Human-readable key name for a code ("KeyR" -> "R", "Digit1" -> "1"). */
export function keyName(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  return ({ Space: 'Space', Escape: 'Esc', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Delete: 'Delete', Backspace: 'Backspace', Enter: 'Enter', Home: 'Home', End: 'End' } as Record<string, string>)[code] ?? code;
}
