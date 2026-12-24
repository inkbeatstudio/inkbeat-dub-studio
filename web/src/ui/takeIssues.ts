// Plain-language texts for take quality issues (core/takeqc), shared by toasts and the take list.
import { t } from './i18n';
import type { TakeIssue } from '../core/takeqc';

export function issueText(i: TakeIssue | { code: string; value?: number }): string {
  const v = i.value ?? 0;
  switch (i.code) {
    case 'late': return `${t('started late')} (${v.toFixed(1)} ${t('s')})`;
    case 'early': return `${t('started early')} (${v.toFixed(1)} ${t('s')})`;
    case 'long': return `${t('ran past the line end')} (+${v.toFixed(1)} ${t('s')})`;
    case 'short': return t('much shorter than the line');
    case 'quiet': return t('too quiet — move closer to the mic');
    case 'loud': return t('very loud — a little further from the mic');
    case 'clip': return t('distorted (clipping) — lower the mic level');
    case 'noise': return t('noisy background');
    case 'cutStart': return t('the start is cut off — begin a bit later');
    case 'cutEnd': return t('the end is cut off — stop a bit later');
    case 'silent': return t('no voice recorded — check the microphone');
    default: return i.code;
  }
}
export const scoreClass = (s: number) => s >= 80 ? 'good' : s >= 55 ? 'mid' : 'bad';
