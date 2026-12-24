// Device profile -> processing tier, so heavy work is matched to the hardware.
// Values come from browser APIs (deviceMemory is Chromium-only and capped at 8).
export type Tier = 'lite' | 'standard' | 'pro';
export interface DeviceProfile { memoryGb?: number; cores: number; mobile: boolean; webgpu: boolean; charging?: boolean; battery?: number; tier: Tier; reason: string }

export interface ProcessingPolicy { engine: 'auto' | 'silero' | 'energy'; chargingOnly: boolean; tierOverride?: Tier }
export const DEFAULT_POLICY: ProcessingPolicy = { engine: 'auto', chargingOnly: false };

export async function detectDevice(): Promise<DeviceProfile> {
  const nav = navigator as Navigator & { deviceMemory?: number; gpu?: { requestAdapter(): Promise<unknown> }; getBattery?: () => Promise<{ charging: boolean; level: number }> };
  const memoryGb = nav.deviceMemory;
  const cores = nav.hardwareConcurrency || 2;
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent) || (nav.maxTouchPoints > 1 && Math.min(screen.width, screen.height) < 900);
  let webgpu = false;
  try { webgpu = !!(nav.gpu && (await nav.gpu.requestAdapter())); } catch { /* not available */ }
  let charging: boolean | undefined, battery: number | undefined;
  try { if (nav.getBattery) { const b = await nav.getBattery(); charging = b.charging; battery = b.level; } } catch { /* not available */ }
  const { tier, reason } = classify({ memoryGb, cores, mobile });
  return { memoryGb, cores, mobile, webgpu, charging, battery, tier, reason };
}

export function classify(d: { memoryGb?: number; cores: number; mobile: boolean }): { tier: Tier; reason: string } {
  const mem = d.memoryGb ?? (d.mobile ? 4 : 8);
  if (d.mobile && (mem <= 4 || d.cores <= 4)) return { tier: 'lite', reason: `mobile, ${mem} GB, ${d.cores} cores` };
  if (!d.mobile && mem >= 8 && d.cores >= 8) return { tier: 'pro', reason: `desktop, ≥${mem} GB, ${d.cores} cores` };
  return { tier: 'standard', reason: `${d.mobile ? 'mobile' : 'desktop'}, ${mem} GB, ${d.cores} cores` };
}

/** What each tier enables by default (user can override every item). */
export const TIER_PLAN: Record<Tier, { vad: 'silero' | 'energy'; asrModel: string | null; speakerModel: boolean; translate: boolean; note: string }> = {
  lite: { vad: 'silero', asrModel: null, speakerModel: false, translate: false, note: 'Silero VAD (2.3 MB) + heuristic voices; ASR off by default' },
  standard: { vad: 'silero', asrModel: 'whisper-base', speakerModel: false, translate: true, note: 'Silero VAD + Whisper base on demand' },
  pro: { vad: 'silero', asrModel: 'whisper-small', speakerModel: true, translate: true, note: 'Silero VAD + Whisper small + speaker embeddings + translation' },
};

/** How many speech-detection workers to run in parallel (each owns >= 60 s of audio).
 *  One core is always left free for the UI and audio playback. */
export function analysisWorkers(seconds: number, cores: number, tier: Tier): number {
  const free = Math.max(1, cores - 1);
  const cap = tier === 'lite' ? (cores >= 4 ? 2 : 1) : tier === 'standard' ? 4 : 6;
  return Math.max(1, Math.min(free, cap, Math.floor(seconds / 60)));
}
