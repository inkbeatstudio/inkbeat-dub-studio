/** One overall progress for a model task: loading the model (all its files together, by bytes) and then the work.
 * Never goes backwards, and between the worker's reports it moves on smoothly at the measured speed (capped so it
 * never runs ahead of the next report). Fixes the bar jumping 0→100 % once per model file. */
export class OverallProgress {
  private files = new Map<string, { loaded: number; total: number }>();
  private loadF = 0; private modelReady = false;
  private workF = 0; private workT = 0; private workStart = -1; private lastStep = 0;
  private shown = 0;
  constructor(private loadWeight = 0.12, private now: () => number = () => performance.now()) {}

  download(file: string, loaded: number, total: number) {
    if (!total) return;
    this.files.set(file, { loaded: Math.min(loaded, total), total });
    let l = 0, t = 0; for (const f of this.files.values()) { l += f.loaded; t += f.total; }
    this.loadF = Math.max(this.loadF, t ? l / t : 0);
  }
  ready() { this.modelReady = true; this.loadF = 1; if (this.workStart < 0) this.workStart = this.now(); }
  work(f: number) {
    const t = this.now();
    if (this.workStart < 0) { this.workStart = t; this.ready(); }
    f = Math.min(1, Math.max(this.workF, f));
    if (f > this.workF) { this.lastStep = f - this.workF; this.workF = f; this.workT = t; }
  }
  get stage(): 'loading' | 'working' { return this.modelReady || this.workF > 0 ? 'working' : 'loading'; }

  /** Value to show now (0…1). */
  value(): number {
    const t = this.now();
    let w = this.workF;
    if (this.workStart >= 0 && this.workF < 1) {
      const elapsed = (t - this.workStart) / 1000;
      if (this.workF > 0) {
        const rate = this.workF / Math.max(0.001, (this.workT - this.workStart) / 1000);   // fraction per second
        const ahead = rate * (t - this.workT) / 1000;
        w = this.workF + Math.min(ahead, 0.9 * Math.max(this.lastStep, 0.02));           // no further than ~one step
      } else {
        w = 0.08 * (1 - Math.exp(-elapsed / 15));                                        // first step: gentle crawl
      }
    }
    const v = this.loadWeight >= 1 ? this.loadF : this.loadWeight * this.loadF + (1 - this.loadWeight) * (this.workF >= 1 ? 1 : Math.min(0.995, w));
    this.shown = Math.max(this.shown, Math.min(this.workF >= 1 || (this.loadWeight >= 1 && this.loadF >= 1) ? 1 : 0.995, v));
    return this.shown;
  }
}
