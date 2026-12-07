// Time model: integer samples at the project rate are the source of truth.
// Seconds are derived for display / browser APIs only.

export const DEFAULT_RATE = 48000;

export interface FpsDef { id: FpsId; num: number; den: number; drop: boolean; label: string }
export type FpsId = '23.976' | '24' | '25' | '29.97' | '29.97df' | '30' | '50' | '59.94' | '60';

export const FPS: Record<FpsId, FpsDef> = {
  '23.976': { id: '23.976', num: 24000, den: 1001, drop: false, label: '23.976' },
  '24': { id: '24', num: 24, den: 1, drop: false, label: '24' },
  '25': { id: '25', num: 25, den: 1, drop: false, label: '25' },
  '29.97': { id: '29.97', num: 30000, den: 1001, drop: false, label: '29.97 NDF' },
  '29.97df': { id: '29.97df', num: 30000, den: 1001, drop: true, label: '29.97 DF' },
  '30': { id: '30', num: 30, den: 1, drop: false, label: '30' },
  '50': { id: '50', num: 50, den: 1, drop: false, label: '50' },
  '59.94': { id: '59.94', num: 60000, den: 1001, drop: false, label: '59.94' },
  '60': { id: '60', num: 60, den: 1, drop: false, label: '60' },
};

export const fpsValue = (f: FpsDef) => f.num / f.den;

/** Frame index containing the given sample position (floor). */
export function samplesToFrame(samples: number, rate: number, f: FpsDef): number {
  // frames = samples * num / (rate * den), computed with integers where safe
  return Math.floor((samples * f.num) / (rate * f.den) + 1e-9);
}

/** First sample of a frame (ceil so the sample is inside the frame). */
export function frameToSamples(frame: number, rate: number, f: FpsDef): number {
  return Math.ceil((frame * rate * f.den) / f.num - 1e-9);
}

export function snapToFrame(samples: number, rate: number, f: FpsDef): number {
  return frameToSamples(samplesToFrame(samples, rate, f), rate, f);
}

const pad = (n: number, w = 2) => String(Math.trunc(n)).padStart(w, '0');

/** Frame count -> SMPTE timecode. Drop-frame uses the standard 29.97/59.94 algorithm. */
export function framesToTimecode(frames: number, f: FpsDef): string {
  const neg = frames < 0;
  let fr = Math.abs(frames);
  const nominal = Math.round(f.num / f.den);
  if (f.drop) {
    const dropPerMin = nominal === 60 ? 4 : 2;
    const framesPer10 = Math.round((f.num / f.den) * 600);
    const framesPerMin = nominal * 60 - dropPerMin;
    const d = Math.floor(fr / framesPer10);
    const m = fr % framesPer10;
    fr += dropPerMin * 9 * d + (m > dropPerMin ? dropPerMin * Math.floor((m - dropPerMin) / framesPerMin) : 0);
  }
  const ff = fr % nominal;
  const totalSec = Math.floor(fr / nominal);
  const s = totalSec % 60, mi = Math.floor(totalSec / 60) % 60, h = Math.floor(totalSec / 3600);
  return `${neg ? '-' : ''}${pad(h)}:${pad(mi)}:${pad(s)}${f.drop ? ';' : ':'}${pad(ff)}`;
}

export function timecodeToFrames(tc: string, f: FpsDef): number {
  const m = /^(-)?(\d+):(\d{1,2}):(\d{1,2})[:;.](\d{1,2})$/.exec(tc.trim());
  if (!m) throw new Error(`Invalid timecode: ${tc}`);
  const [h, mi, s, ff] = [m[2], m[3], m[4], m[5]].map(Number);
  const nominal = Math.round(f.num / f.den);
  if (mi > 59 || s > 59 || ff >= nominal) throw new Error(`Timecode out of range: ${tc}`);
  let frames = ((h * 60 + mi) * 60 + s) * nominal + ff;
  if (f.drop) {
    const dropPerMin = nominal === 60 ? 4 : 2;
    const totalMin = h * 60 + mi;
    frames -= dropPerMin * (totalMin - Math.floor(totalMin / 10));
  }
  return m[1] ? -frames : frames;
}

export function samplesToTimecode(samples: number, rate: number, f: FpsDef): string {
  return framesToTimecode(samplesToFrame(samples, rate, f), f);
}

export function timecodeToSamples(tc: string, rate: number, f: FpsDef): number {
  return frameToSamples(timecodeToFrames(tc, f), rate, f);
}

/** mm:ss.mmm (or h:mm:ss.mmm) for UI */
export function formatClock(samples: number, rate: number): string {
  const neg = samples < 0;
  const ms = Math.round((Math.abs(samples) / rate) * 1000);
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60, r = ms % 1000;
  return `${neg ? '-' : ''}${h ? h + ':' + pad(m) : pad(m)}:${pad(s)}.${pad(r, 3)}`;
}

export const msToSamples = (ms: number, rate: number) => Math.round((ms * rate) / 1000);
export const samplesToMs = (s: number, rate: number) => (s * 1000) / rate;
export const secToSamples = (sec: number, rate: number) => Math.round(sec * rate);
