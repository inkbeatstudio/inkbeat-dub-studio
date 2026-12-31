/** Parallel speech recognition: Whisper writes text token by token, which barely gets faster with more threads
 * inside one model, so several copies of the model work on different lines at the same time. */
export interface ParallelPlan { workers: number; threads: number }

export function planParallel(o: { cores: number; isolated: boolean; memoryGb?: number; modelMb: number }): ParallelPlan {
  const cores = o.cores || 2;
  const usable = Math.max(1, cores > 2 ? cores - 1 : cores);   // one core stays with the interface on bigger CPUs
  // Measured (36 real lines, base, 2 cores): 1 copy 108 s, 2 copies 67 s. Copies help more than threads here.
  let workers = Math.max(1, Math.min(4, o.isolated ? Math.ceil(usable / 2) : usable));
  const perWorkerMb = o.modelMb * 3;                           // model + runtime buffers, measured order of magnitude
  if (o.memoryGb) workers = Math.max(1, Math.min(workers, Math.floor((o.memoryGb * 1024 * 0.35) / perWorkerMb)));
  const threads = o.isolated ? Math.max(1, Math.min(4, Math.floor(usable / workers))) : 1;
  return { workers, threads };
}

/** Split lines (in timeline order) into `k` contiguous groups of similar total audio length. */
export function splitBalanced<T>(items: T[], k: number, size: (t: T) => number): T[][] {
  if (k <= 1 || items.length <= 1) return [items];
  const total = items.reduce((n, t) => n + size(t), 0);
  const groups: T[][] = [[]]; let acc = 0;
  for (const it of items) {
    const g = groups[groups.length - 1];
    if (g.length && acc >= (total * groups.length) / k && groups.length < k) { groups.push([it]); }
    else g.push(it);
    acc += size(it);
  }
  return groups.filter(g => g.length);
}

export interface TimeRange { base: number; from: number; to: number; end: number }

export function separationWorkers(o: { cores: number; memoryGb?: number; mobile?: boolean; durationSec: number }): number {
  const cores = o.cores || 2;
  let n = Math.max(1, Math.min(4, cores > 2 ? cores - 1 : cores));
  if (o.memoryGb) n = Math.max(1, Math.min(n, Math.floor((o.memoryGb * 1024 * 0.35) / 300)));
  if (o.mobile) n = Math.min(n, 2);
  return Math.max(1, Math.min(n, Math.ceil(o.durationSec / 180)));
}

export function planRanges(durationSec: number, n: number, frame: number, rate: number, padSec = 4): TimeRange[] {
  const q = (sec: number) => Math.round(sec * rate / frame) * frame / rate;
  const pad = q(padSec);
  const cuts = [0];
  for (let i = 1; i < n; i++) cuts.push(q(durationSec * i / n));
  cuts.push(durationSec);
  const out: TimeRange[] = [];
  for (let i = 0; i < n; i++) {
    const from = cuts[i], to = i === n - 1 ? Number.POSITIVE_INFINITY : cuts[i + 1];
    if (i < n - 1 && to <= from) continue;
    out.push({ base: Math.max(0, from - pad), from, to, end: Math.min(durationSec, (i === n - 1 ? durationSec : cuts[i + 1]) + pad) });
  }
  return out;
}
