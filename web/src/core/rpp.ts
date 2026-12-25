// REAPER project (.RPP) writer. Generates a plain-text project referencing
// WAV files exported alongside it (media/<id>.wav). Supported: tracks (name,
// colour, volume/pan, mute/solo, phase), items (position, length, source
// offset, gain, fades, mute), markers, project rate. FX are NOT translated;
// processed stems can be exported separately. Not yet verified in REAPER on
// this machine (REAPER not available) — see planning/TEST_REPORT.md.
import { Project, byId } from './model';

const q = (s: string) => `"${s.replace(/"/g, "'")}"`;
const sec = (samples: number, rate: number) => (samples / rate).toFixed(9).replace(/\.?0+$/, '') || '0';
const dbToLin = (db: number) => Math.pow(10, db / 20);

function rgbToReaperColor(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (r | (g << 8) | (b << 16) | 0x1000000) >>> 0;   // Windows COLORREF + custom flag
}

export function mediaFileName(p: Project, mediaId: string): string {
  const m = byId(p.media, mediaId);
  const base = (m?.name ?? mediaId).replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}_ -]/gu, '_').slice(0, 60);
  return `media/${base}_${mediaId.slice(0, 8)}.wav`;
}

export function toRPP(p: Project): string {
  const r = p.sampleRate;
  const L: string[] = [];
  L.push(`<REAPER_PROJECT 0.1 "6.0/inkbeat" ${Math.floor(Date.now() / 1000)}`);
  L.push(`  SAMPLERATE ${r} 0 0`);
  L.push(`  TEMPO 120 4 4`);
  L.push(`  PROJOFFS 0 0 0`);
  p.markers.forEach((m, i) => L.push(`  MARKER ${i + 1} ${sec(m.pos, r)} ${q(m.name)} 0`));
  const base = p.markers.length;
  p.cues.forEach((c, i) => {
    const ch = byId(p.characters, c.characterId);
    const label = `${String(c.number).padStart(3, '0')} ${ch ? ch.name + ': ' : ''}${(c.approved || c.adapted || c.translation || c.original).slice(0, 60)}`;
    L.push(`  MARKER ${base + i + 1} ${sec(c.start, r)} ${q(label)} 1`);
    L.push(`  MARKER ${base + i + 1} ${sec(c.end, r)} "" 1`);
  });
  for (const t of p.tracks) {
    L.push(`  <TRACK`);
    L.push(`    NAME ${q(t.name)}`);
    L.push(`    PEAKCOL ${rgbToReaperColor(t.color)}`);
    L.push(`    VOLPAN ${dbToLin(t.gainDb).toFixed(6)} ${t.pan.toFixed(4)} -1 -1 1`);
    L.push(`    MUTESOLO ${t.mute ? 1 : 0} ${t.solo ? 2 : 0} 0`);
    L.push(`    IPHASE ${t.phase ? 1 : 0}`);
    L.push(`    NCHAN 2`);
    // Envelopes. Volume: amplitude multiplier on top of the fader (as in INKBEAT). Pan: REAPER's pan envelope uses
    // +1 = left, -1 = right, the opposite of VOLPAN and of INKBEAT, so the sign is flipped.
    const env = (tag: string, pts: [number, number][]) => {
      L.push(`    <${tag}`); L.push('      ACT 1 -1'); L.push('      VIS 1 1 1'); L.push('      ARM 0'); L.push('      DEFSHAPE 0 -1 -1');
      for (const [pos, v] of pts) L.push(`      PT ${sec(pos, r)} ${v.toFixed(6)} 0`);
      L.push('    >');
    };
    if (t.automation?.length) env('VOLENV2', t.automation.map(a => [a.pos, dbToLin(a.db)]));
    if (t.panAutomation?.length) env('PANENV2', t.panAutomation.map(a => [a.pos, -a.pan]));
    for (const c of p.clips.filter(x => x.trackId === t.id)) {
      L.push(`    <ITEM`);
      L.push(`      POSITION ${sec(c.start, r)}`);
      L.push(`      LENGTH ${sec(c.length, r)}`);
      L.push(`      FADEIN 1 ${sec(c.fadeIn, r)} 0 1 0 0 0`);
      L.push(`      FADEOUT 1 ${sec(c.fadeOut, r)} 0 1 0 0 0`);
      L.push(`      MUTE ${c.muted ? 1 : 0} 0`);
      L.push(`      NAME ${q(c.name)}`);
      L.push(`      VOLPAN ${dbToLin(c.gainDb).toFixed(6)} 0 1 -1`);
      L.push(`      SOFFS ${sec(c.srcOffset, r)}`);
      L.push(`      <SOURCE WAVE`);
      L.push(`        FILE ${q(mediaFileName(p, c.mediaId))}`);
      L.push(`      >`);
      L.push(`    >`);
    }
    L.push(`  >`);
  }
  L.push(`>`);
  return L.join('\n') + '\n';
}

/** Minimal structural parser used by tests to verify generated projects. */
export function parseRPPItems(text: string): { track: string; position: number; length: number; soffs: number; file: string }[] {
  const out: { track: string; position: number; length: number; soffs: number; file: string }[] = [];
  let track = '', cur: any = null;
  for (const line of text.split('\n').map(l => l.trim())) {
    if (line.startsWith('NAME ') && !cur) track = line.slice(5).replace(/^"|"$/g, '');
    else if (line === '<ITEM') cur = { track };
    else if (cur && line.startsWith('POSITION ')) cur.position = Number(line.slice(9));
    else if (cur && line.startsWith('LENGTH ')) cur.length = Number(line.slice(7));
    else if (cur && line.startsWith('SOFFS ')) cur.soffs = Number(line.slice(6));
    else if (cur && line.startsWith('FILE ')) cur.file = line.slice(5).replace(/^"|"$/g, '');
    else if (cur && line === '>' && cur.file !== undefined && cur.closedSource) { out.push(cur); cur = null; }
    else if (cur && line === '>' && cur.file !== undefined) cur.closedSource = true;
  }
  return out.map(({ track, position, length, soffs, file }) => ({ track, position, length, soffs, file }));
}
