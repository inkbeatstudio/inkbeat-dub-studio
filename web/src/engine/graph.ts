// Project -> engine graph description. The same description drives the
// realtime AudioWorklet engine and offline renders, so both run identical
// C++ processing.
import type { Project } from '../core/model';

export interface GraphTrack { index: number; id: string; gainDb: number; pan: number; mute: boolean; solo: boolean; phase: boolean; fx: number[]; automation: { pos: number; db: number }[]; panAutomation: { pos: number; pan: number }[]; sends: [number, number] }
export interface GraphClip { track: number; mediaId: string; start: number; srcOffset: number; length: number; gainDb: number; fadeIn: number; fadeOut: number; muted: boolean }
export interface Graph { tracks: GraphTrack[]; clips: GraphClip[]; master: { gainDb: number; fx: number[] }; buses: { gainDb: number; fx: number[] }[] }

export interface GraphOptions { soloTrackId?: string; muteTrackIds?: string[]; ignoreMasterFx?: boolean; excludeVideoAudio?: boolean }

export function buildGraph(p: Project, opt: GraphOptions = {}): Graph {
  const tracks: GraphTrack[] = p.tracks.slice(0, 24).map((t, index) => ({
    index, id: t.id, gainDb: t.gainDb, pan: t.pan, phase: t.phase, fx: t.fx, automation: t.automation ?? [], panAutomation: t.panAutomation ?? [], sends: t.sends ?? [-120, -120],
    mute: t.mute || (opt.muteTrackIds?.includes(t.id) ?? false) || (!!opt.soloTrackId && t.id !== opt.soloTrackId),
    solo: opt.soloTrackId ? false : t.solo,
  }));
  const idx = new Map(tracks.map(t => [t.id, t.index]));
  const media = new Set(p.media.map(m => m.id));
  const clips: GraphClip[] = [];
  for (const c of p.clips) {
    const ti = idx.get(c.trackId);
    if (ti === undefined || !media.has(c.mediaId)) continue;
    clips.push({ track: ti, mediaId: c.mediaId, start: c.start, srcOffset: c.srcOffset, length: c.length, gainDb: c.gainDb, fadeIn: c.fadeIn, fadeOut: c.fadeOut, muted: c.muted });
  }
  const fx = p.master.fx;
  return { tracks, clips, master: { gainDb: p.master.gainDb, fx: opt.ignoreMasterFx ? fx.map((v, i) => (i === 57 ? 1 : v)) : fx }, buses: (p.buses ?? []).slice(0, 2).map(b => ({ gainDb: opt.ignoreMasterFx || opt.soloTrackId ? -120 : b.gainDb, fx: b.fx })) };
}

/** Engine-like interface implemented by IbEngine (main thread) and the worklet. */
export interface EngineSink {
  clearClips(): void;
  setTrack(t: number, gainDb: number, pan: number, mute: boolean, solo: boolean, phase: boolean): void;
  addClip(t: number, buf: number, start: number, src: number, len: number, gainDb: number, fadeIn: number, fadeOut: number, muted: boolean): number;
  setFx(track: number, params: number[]): void;
  setAutomation(track: number, pts: { pos: number; db: number }[]): void;
  setPanAutomation(track: number, pts: { pos: number; pan: number }[]): void;
  setSends(track: number, aDb: number, bDb: number): void;
  setBusGain(bus: number, db: number): void;
  setMasterGain(db: number): void;
}

/** Push a graph into an engine. `bufferFor` maps mediaId -> loaded buffer id. */
export function applyGraph(e: EngineSink, g: Graph, bufferFor: (mediaId: string) => number | undefined, maxTracks = 24) {
  e.clearClips();
  // reset all tracks first so removed tracks fall silent
  for (let i = 0; i < maxTracks; i++) { e.setTrack(i, -120, 0, true, false, false); e.setAutomation(i, []); e.setPanAutomation(i, []); e.setSends(i, -120, -120); }
  for (const t of g.tracks) { e.setTrack(t.index, t.gainDb, t.pan, t.mute, t.solo, t.phase); e.setFx(t.index, t.fx); if (t.automation?.length) e.setAutomation(t.index, t.automation); if (t.panAutomation?.length) e.setPanAutomation(t.index, t.panAutomation); e.setSends(t.index, t.sends[0], t.sends[1]); }
  for (const c of g.clips) {
    const b = bufferFor(c.mediaId);
    if (b === undefined || b < 0) continue;
    e.addClip(c.track, b, c.start, c.srcOffset, c.length, c.gainDb, c.fadeIn, c.fadeOut, c.muted);
  }
  e.setFx(-1, g.master.fx);
  for (let b = 0; b < 2; b++) { const bus = g.buses?.[b]; if (bus) { e.setFx(-2 - b, bus.fx); e.setBusGain(b, bus.gainDb); } else e.setBusGain(b, -120); }
  e.setMasterGain(g.master.gainDb);
}
