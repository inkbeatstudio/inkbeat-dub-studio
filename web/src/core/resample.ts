// Band-limited resampling for analysis (pure JS, usable in workers/tests).
// Windowed-sinc low-pass then fractional interpolation.

function lowpassFir(cutoff: number, taps: number): Float32Array {
  const h = new Float32Array(taps), m = (taps - 1) / 2;
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - m;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1));
    h[i] = sinc * w; sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  return h;
}

/** Resample mono audio from `from` Hz to `to` Hz (downsampling is anti-aliased). */
export function resampleTo(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return x;
  let src = x;
  if (to < from) {
    const h = lowpassFir((0.45 * to) / from, 63), m = 31;
    src = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) {
      let acc = 0;
      for (let k = 0; k < 63; k++) { const j = i + k - m; if (j >= 0 && j < x.length) acc += x[j] * h[k]; }
      src[i] = acc;
    }
  }
  const ratio = from / to, n = Math.floor(x.length / ratio);
  const y = new Float32Array(n);
  if (Number.isInteger(ratio)) { for (let i = 0; i < n; i++) y[i] = src[i * ratio]; return y; }
  for (let i = 0; i < n; i++) { const p = i * ratio, j = Math.floor(p), f = p - j; y[i] = src[j] * (1 - f) + (src[j + 1] ?? src[j]) * f; }
  return y;
}
