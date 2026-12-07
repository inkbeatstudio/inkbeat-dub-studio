// Subtitle formats: SRT, WebVTT, ASS/SSA (Dialogue events), CSV cue sheets.
// Times are converted to integer samples at `rate`. Parsers are tolerant
// (BOM, CRLF, comma/dot ms) and report skipped blocks instead of throwing.
import { SubtitleCue, uid } from './model';

export interface ParseResult { cues: SubtitleCue[]; errors: string[]; format: 'srt' | 'vtt' | 'ass' | 'unknown' }

const msToS = (ms: number, rate: number) => Math.round((ms * rate) / 1000);
const sToMs = (s: number, rate: number) => Math.round((s * 1000) / rate);

function parseClock(t: string): number | null {
  // h:mm:ss,mmm | mm:ss.mmm | h:mm:ss.cc (ASS centiseconds)
  const m = /^\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?\s*$/.exec(t);
  if (!m) return null;
  const h = Number(m[1] ?? 0), mi = Number(m[2]), s = Number(m[3]);
  if (mi > 59 || s > 59) return null;
  const frac = m[4] ? Number(m[4].padEnd(3, '0')) : 0;
  return ((h * 60 + mi) * 60 + s) * 1000 + frac;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
function fmtClock(ms: number, sep: ',' | '.', centi = false): string {
  ms = Math.max(0, Math.round(ms));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60, r = ms % 1000;
  if (centi) return `${h}:${pad(m)}:${pad(s)}.${pad(Math.floor(r / 10))}`;
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(r, 3)}`;
}

const normalize = (text: string) => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

export function detectFormat(text: string): ParseResult['format'] {
  const t = normalize(text).trimStart();
  if (t.startsWith('WEBVTT')) return 'vtt';
  if (/^\[Script Info\]/im.test(t) || /^\[Events\]/im.test(t)) return 'ass';
  if (/\d+:\d{2}:\d{2}[,.]\d{1,3}\s*-->/.test(t)) return 'srt';
  return 'unknown';
}

export function parseSubtitles(text: string, rate: number, detectSpeakers = false): ParseResult {
  const f = detectFormat(text);
  if (f === 'ass') return parseASS(text, rate);
  if (f === 'vtt') return parseVTT(text, rate);
  if (f === 'srt') return parseSRT(text, rate, detectSpeakers);
  return { cues: [], errors: ['Unrecognized subtitle format'], format: 'unknown' };
}

function splitSpeaker(text: string): { text: string; speaker?: string } {
  // "NAME: line" convention (single upper/capitalized token or [Name])
  const m = /^\s*(?:\[([^\]]{1,40})\]|([A-ZА-ЯІЇЄҐ][\p{L}\-' ]{0,30}):)\s+(.+)$/su.exec(text);
  if (m && !/^\d/.test(m[1] ?? m[2])) return { speaker: (m[1] ?? m[2]).trim(), text: m[3] };
  return { text };
}

export function parseSRT(text: string, rate: number, detectSpeakers = false): ParseResult {
  const errors: string[] = [], cues: SubtitleCue[] = [];
  const blocks = normalize(text).split(/\n{2,}/);
  blocks.forEach((block, bi) => {
    const lines = block.split('\n').filter(l => l.trim() !== '' || false);
    if (!lines.length) return;
    let i = 0;
    if (/^\d+$/.test(lines[0].trim())) i = 1;
    const tl = lines[i];
    const m = tl && /^(.+?)\s*-->\s*(.+?)(?:\s+.*)?$/.exec(tl.trim());
    if (!m) { errors.push(`Block ${bi + 1}: missing timing line`); return; }
    const a = parseClock(m[1]), b = parseClock(m[2]);
    if (a == null || b == null) { errors.push(`Block ${bi + 1}: invalid time "${tl.trim()}"`); return; }
    if (b <= a) { errors.push(`Block ${bi + 1}: end before start`); return; }
    const raw = lines.slice(i + 1).join('\n');
    const sp = detectSpeakers ? splitSpeaker(raw) : { text: raw };
    cues.push({ id: uid(), start: msToS(a, rate), end: msToS(b, rate), text: sp.text, speaker: sp.speaker });
  });
  cues.sort((x, y) => x.start - y.start);
  return { cues, errors, format: 'srt' };
}

export function toSRT(cues: SubtitleCue[], rate: number, withSpeaker = false): string {
  return [...cues].sort((a, b) => a.start - b.start).map((c, i) =>
    `${i + 1}\n${fmtClock(sToMs(c.start, rate), ',')} --> ${fmtClock(sToMs(c.end, rate), ',')}\n${withSpeaker && c.speaker ? c.speaker + ': ' : ''}${c.text}\n`).join('\n');
}

export function parseVTT(text: string, rate: number): ParseResult {
  const errors: string[] = [], cues: SubtitleCue[] = [];
  const blocks = normalize(text).split(/\n{2,}/);
  for (const [bi, block] of blocks.entries()) {
    const lines = block.split('\n');
    if (bi === 0 && lines[0].startsWith('WEBVTT')) continue;
    if (/^(NOTE|STYLE|REGION)\b/.test(lines[0])) continue;
    const ti = lines.findIndex(l => l.includes('-->'));
    if (ti < 0) { if (block.trim()) errors.push(`Block ${bi + 1}: missing timing`); continue; }
    const m = /^(\S+)\s*-->\s*(\S+)/.exec(lines[ti].trim());
    const a = m && parseClock(m[1]), b = m && parseClock(m[2]);
    if (a == null || b == null || b <= a) { errors.push(`Block ${bi + 1}: invalid timing`); continue; }
    let body = lines.slice(ti + 1).join('\n');
    let speaker: string | undefined;
    const v = /^<v(?:\.[^ >]*)?\s+([^>]+)>/.exec(body);
    if (v) { speaker = v[1].trim(); body = body.replace(/<v[^>]*>/g, '').replace(/<\/v>/g, ''); }
    cues.push({ id: uid(), start: msToS(a, rate), end: msToS(b, rate), text: body, speaker });
  }
  cues.sort((x, y) => x.start - y.start);
  return { cues, errors, format: 'vtt' };
}

export function toVTT(cues: SubtitleCue[], rate: number): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return 'WEBVTT\n\n' + [...cues].sort((a, b) => a.start - b.start).map(c =>
    `${fmtClock(sToMs(c.start, rate), '.')} --> ${fmtClock(sToMs(c.end, rate), '.')}\n${c.speaker ? `<v ${esc(c.speaker)}>` : ''}${esc(c.text)}\n`).join('\n');
}

export function parseASS(text: string, rate: number): ParseResult {
  const errors: string[] = [], cues: SubtitleCue[] = [];
  let fmt: string[] | null = null, inEvents = false;
  for (const [li, line] of normalize(text).split('\n').entries()) {
    const t = line.trim();
    if (/^\[.+\]$/.test(t)) { inEvents = /^\[Events\]$/i.test(t); continue; }
    if (!inEvents) continue;
    if (/^Format:/i.test(t)) { fmt = t.slice(7).split(',').map(s => s.trim().toLowerCase()); continue; }
    if (!/^Dialogue:/i.test(t)) continue;
    if (!fmt) { errors.push(`Line ${li + 1}: Dialogue before Format`); continue; }
    const body = t.slice(9).trimStart();
    const parts: string[] = []; let rest = body;
    for (let k = 0; k < fmt.length - 1; k++) { const i = rest.indexOf(','); if (i < 0) break; parts.push(rest.slice(0, i)); rest = rest.slice(i + 1); }
    parts.push(rest);
    if (parts.length !== fmt.length) { errors.push(`Line ${li + 1}: field count mismatch`); continue; }
    const get = (k: string) => parts[fmt!.indexOf(k)] ?? '';
    const a = parseClock(get('start')), b = parseClock(get('end'));
    if (a == null || b == null || b <= a) { errors.push(`Line ${li + 1}: invalid timing`); continue; }
    const raw = get('text');
    const plain = raw.replace(/\{[^}]*\}/g, '').replace(/\\N/g, '\n').replace(/\\n/g, '\n').replace(/\\h/g, ' ');
    cues.push({ id: uid(), start: msToS(a, rate), end: msToS(b, rate), text: plain, speaker: get('name').trim() || undefined, style: get('style').trim() || undefined });
  }
  if (!fmt) errors.push('No [Events] Format line found');
  cues.sort((x, y) => x.start - y.start);
  return { cues, errors, format: 'ass' };
}

export interface AssStyle { name: string; font: string; size: number; primary: string; outline: number; shadow: number; alignment: number; marginV: number }
export const DEFAULT_ASS_STYLE: AssStyle = { name: 'Default', font: 'Arial', size: 54, primary: '&H00FFFFFF', outline: 3, shadow: 1, alignment: 2, marginV: 40 };

export function toASS(cues: SubtitleCue[], rate: number, title = 'INKBEAT export', style: AssStyle = DEFAULT_ASS_STYLE, width = 1920, height = 1080): string {
  const s = style;
  const head = `[Script Info]\nTitle: ${title}\nScriptType: v4.00+\nPlayResX: ${width}\nPlayResY: ${height}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n` +
    `[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n` +
    `Style: ${s.name},${s.font},${s.size},${s.primary},&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,${s.outline},${s.shadow},${s.alignment},60,60,${s.marginV},1\n\n` +
    `[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
  const ev = [...cues].sort((a, b) => a.start - b.start).map(c =>
    `Dialogue: 0,${fmtClock(sToMs(c.start, rate), '.', true)},${fmtClock(sToMs(c.end, rate), '.', true)},${c.style || s.name},${(c.speaker ?? '').replace(/,/g, ' ')},0,0,0,,${c.text.replace(/\n/g, '\\N').replace(/[{}]/g, '')}`).join('\n');
  return head + ev + '\n';
}

// ---- editing ---------------------------------------------------------------
export function shiftCues(cues: SubtitleCue[], deltaSamples: number): SubtitleCue[] {
  return cues.map(c => ({ ...c, start: Math.max(0, c.start + deltaSamples), end: Math.max(1, c.end + deltaSamples) }));
}

export function splitCue(c: SubtitleCue, at: number): [SubtitleCue, SubtitleCue] | null {
  if (at <= c.start || at >= c.end) return null;
  const words = c.text.split(/(\s+)/);
  const ratio = (at - c.start) / (c.end - c.start);
  let cut = Math.round((words.length * ratio) / 2) * 2;
  cut = Math.max(0, Math.min(words.length, cut));
  return [
    { ...c, end: at, text: words.slice(0, cut).join('').trim() || c.text },
    { ...c, id: uid(), start: at, text: words.slice(cut).join('').trim() },
  ];
}

export function mergeCues(a: SubtitleCue, b: SubtitleCue): SubtitleCue {
  const [x, y] = a.start <= b.start ? [a, b] : [b, a];
  return { ...x, end: Math.max(x.end, y.end), text: `${x.text}\n${y.text}`.trim() };
}

// ---- checks ----------------------------------------------------------------
export interface SubIssue { cueId: string; kind: 'cps' | 'overlap' | 'short' | 'long-line' | 'lines' | 'empty' | 'gap'; message: string; severity: 'warning' | 'error' }
export interface SubRules { maxCps: number; minDurMs: number; maxLineLen: number; maxLines: number; minGapMs: number }
export const DEFAULT_SUB_RULES: SubRules = { maxCps: 17, minDurMs: 833, maxLineLen: 42, maxLines: 2, minGapMs: 80 };

export const cps = (c: SubtitleCue, rate: number) => {
  const chars = c.text.replace(/\s+/g, ' ').replace(/\n/g, '').trim().length;
  return chars / Math.max(0.001, (c.end - c.start) / rate);
};

export function checkSubtitles(cues: SubtitleCue[], rate: number, rules: SubRules = DEFAULT_SUB_RULES): SubIssue[] {
  const out: SubIssue[] = [];
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  sorted.forEach((c, i) => {
    if (!c.text.trim()) out.push({ cueId: c.id, kind: 'empty', message: 'Empty subtitle', severity: 'error' });
    const v = cps(c, rate);
    if (v > rules.maxCps) out.push({ cueId: c.id, kind: 'cps', message: `Reading speed ${v.toFixed(1)} CPS > ${rules.maxCps}`, severity: 'warning' });
    const dur = ((c.end - c.start) / rate) * 1000;
    if (dur < rules.minDurMs) out.push({ cueId: c.id, kind: 'short', message: `Duration ${Math.round(dur)} ms < ${rules.minDurMs} ms`, severity: 'warning' });
    const lines = c.text.split('\n');
    if (lines.length > rules.maxLines) out.push({ cueId: c.id, kind: 'lines', message: `${lines.length} lines > ${rules.maxLines}`, severity: 'warning' });
    if (lines.some(l => l.length > rules.maxLineLen)) out.push({ cueId: c.id, kind: 'long-line', message: `Line longer than ${rules.maxLineLen} chars`, severity: 'warning' });
    const next = sorted[i + 1];
    if (next) {
      if (next.start < c.end) out.push({ cueId: next.id, kind: 'overlap', message: 'Overlaps previous subtitle', severity: 'error' });
      else if (((next.start - c.end) / rate) * 1000 < rules.minGapMs) out.push({ cueId: next.id, kind: 'gap', message: `Gap < ${rules.minGapMs} ms`, severity: 'warning' });
    }
  });
  return out;
}

export function searchReplace(cues: SubtitleCue[], find: string, replace: string, opts: { regex?: boolean; caseSensitive?: boolean } = {}): { cues: SubtitleCue[]; count: number } {
  if (!find) return { cues, count: 0 };
  const flags = opts.caseSensitive ? 'g' : 'gi';
  const re = opts.regex ? new RegExp(find, flags) : new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
  let count = 0;
  const out = cues.map(c => { const t = c.text.replace(re, () => { count++; return replace; }); return t === c.text ? c : { ...c, text: t }; });
  return { cues: out, count };
}

// ---- CSV -------------------------------------------------------------------
export function csvEscape(v: unknown): string {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCSV(rows: unknown[][]): string { return rows.map(r => r.map(csvEscape).join(',')).join('\r\n') + '\r\n'; }
export function parseCSV(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cur = ''; let q = false;
  const t = normalize(text);
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
