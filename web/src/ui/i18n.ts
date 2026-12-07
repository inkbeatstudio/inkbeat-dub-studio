// UI strings are written in English in code; Ukrainian translations live in ua.ts.
import { store } from '../app/store';
import { UA } from './ua';

export function t(s: string): string {
  if (store.state.lang === 'en') return s;
  return UA[s] ?? s;
}
