/** Print-ready script for one character (or all): lines, timecodes, context, length hints. Saved as PDF by the
 * desktop app (printToPDF) or through the browser's print dialog ("Save as PDF"). No external fonts or libraries. */
import { Project, Cue, byId, cueText } from './model';
import { FPS, samplesToTimecode } from './time';
import { lengthCheck, speakSeconds } from './takeqc';

export interface ScriptLabels {
  title: string; character: string; all: string; lines: string; words: string; before: string; tooLong: string; note: string; emotion: string; recorded: string; sec: string; min: string;
}
export const EN_LABELS: ScriptLabels = { title: 'Actor script', character: 'Character', all: 'all characters', lines: 'Lines', words: 'Words', before: 'Before', tooLong: 'Long for the slot: about {pct}% shorter or faster', note: 'Note', emotion: 'Emotion', recorded: 'recorded', sec: 's', min: 'min' };

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export interface ScriptRow { cue: Cue; tcIn: string; tcOut: string; sec: number; who: string; text: string; before?: { who: string; text: string }; shortenPct?: number; recorded: boolean }

export function scriptRows(p: Project, characterId?: string): ScriptRow[] {
  const f = FPS[p.fps];
  const all = [...p.cues].sort((a, b) => a.start - b.start);
  const takes = new Set(p.takes.map(t => t.cueId));
  const rows: ScriptRow[] = [];
  all.forEach((c, i) => {
    if (characterId && c.characterId !== characterId) return;
    const sec = (c.end - c.start) / p.sampleRate;
    const prev = all[i - 1];
    const text = cueText(c);
    const lc = lengthCheck(text, sec);
    rows.push({
      cue: c, tcIn: samplesToTimecode(c.start, p.sampleRate, f), tcOut: samplesToTimecode(c.end, p.sampleRate, f), sec,
      who: byId(p.characters, c.characterId)?.name ?? '—', text,
      before: prev && (!characterId || prev.characterId !== characterId) && c.start - prev.end < p.sampleRate * 10 ? { who: byId(p.characters, prev.characterId)?.name ?? '—', text: cueText(prev) } : undefined,
      shortenPct: lc?.shortenPct, recorded: takes.has(c.id),
    });
  });
  return rows;
}

export function actorScriptHtml(p: Project, characterId?: string, L: ScriptLabels = EN_LABELS, lang = 'en'): string {
  const rows = scriptRows(p, characterId);
  const ch = byId(p.characters, characterId);
  const words = rows.reduce((n, r) => n + (r.text.trim() ? r.text.trim().split(/\s+/).length : 0), 0);
  const speak = rows.reduce((n, r) => n + speakSeconds(r.text), 0);
  const body = rows.map(r => `
  <tr class="${r.recorded ? 'done' : ''}">
    <td class="n">${String(r.cue.number).padStart(3, '0')}${r.recorded ? `<div class="rec">✓ ${esc(L.recorded)}</div>` : ''}</td>
    <td class="tc">${esc(r.tcIn)}<br>${esc(r.tcOut)}<div class="dur">${r.sec.toFixed(1)} ${esc(L.sec)}</div></td>
    <td>
      ${r.before ? `<div class="ctx">${esc(L.before)}: <b>${esc(r.before.who)}</b> — ${esc(r.before.text)}</div>` : ''}
      ${characterId ? '' : `<div class="who">${esc(r.who)}</div>`}
      <div class="line">${esc(r.text) || '—'}</div>
      ${r.cue.original && r.cue.original !== r.text ? `<div class="orig">${esc(r.cue.original)}</div>` : ''}
      ${r.cue.emotion ? `<div class="meta">${esc(L.emotion)}: ${esc(r.cue.emotion)}</div>` : ''}
      ${r.cue.notes ? `<div class="meta">${esc(L.note)}: ${esc(r.cue.notes)}</div>` : ''}
      ${r.shortenPct ? `<div class="warn">⚠ ${esc(L.tooLong.replace('{pct}', String(r.shortenPct)))}</div>` : ''}
    </td>
  </tr>`).join('');
  return `<!DOCTYPE html><html lang="${esc(lang)}"><head><meta charset="utf-8"><title>${esc(p.name)} — ${esc(ch?.name ?? L.all)}</title>
<style>
@page { size: A4; margin: 14mm 12mm; }
body { font: 11pt/1.4 system-ui, "Segoe UI", Roboto, "Noto Sans", Arial, sans-serif; color: #111; margin: 0; }
h1 { font-size: 16pt; margin: 0 0 2mm; } .sum { color: #444; margin-bottom: 4mm; }
table { width: 100%; border-collapse: collapse; } tr { break-inside: avoid; page-break-inside: avoid; }
td { border-top: 1px solid #ccc; padding: 2.5mm 2mm; vertical-align: top; }
td.n { width: 14mm; font-weight: 700; } td.tc { width: 30mm; font: 9pt/1.35 ui-monospace, Consolas, monospace; color: #333; }
.dur { color: #666; } .line { font-size: 12.5pt; font-weight: 600; } .who { font-weight: 700; color: #6a2bd0; }
.ctx { color: #666; font-size: 9.5pt; margin-bottom: 1mm; } .orig { color: #555; font-style: italic; font-size: 10pt; }
.meta { color: #333; font-size: 10pt; } .warn { color: #a05a00; font-size: 10pt; } .rec { color: #2a7a2a; font-size: 8pt; font-weight: 400; }
tr.done .line { color: #555; }
</style></head><body>
<h1>${esc(p.name)}</h1>
<div class="sum">${esc(L.title)} · ${esc(L.character)}: <b>${esc(ch?.name ?? L.all)}</b> · ${esc(L.lines)}: ${rows.length} · ${esc(L.words)}: ${words} · ≈ ${speak < 60 ? Math.max(1, Math.round(speak)) + ' ' + esc(L.sec) : Math.round(speak / 60 * 10) / 10 + ' ' + esc(L.min)}</div>
<table>${body}</table>
</body></html>`;
}

/** Next line to record in "record all lines of a character" mode (or any character when none is set). */
export function nextToRecord(p: Project, afterStart: number, characterId?: string): Cue | undefined {
  const done = new Set(p.takes.map(t => t.cueId));
  const pending = [...p.cues].sort((a, b) => a.start - b.start).filter(c => !done.has(c.id) && (!characterId || c.characterId === characterId));
  return pending.find(c => c.start > afterStart) ?? pending[0];
}
