// Project data model (schema-versioned). Positions/lengths are integer samples
// at project.sampleRate. Media payloads live outside the document (IndexedDB /
// archive), referenced by stable IDs; originals are never modified.
import { DEFAULT_RATE, FpsId } from './time';
import { fxDefaults, FX } from '../engine/fxparams';

export const SCHEMA_VERSION = 4;

export type ID = string;
export const uid = (): ID =>
  (globalThis.crypto && 'randomUUID' in globalThis.crypto)
    ? globalThis.crypto.randomUUID()
    : 'id-' + Math.random().toString(36).slice(2) + Date.now().toString(36);

export type MediaSource = 'import' | 'recording' | 'render' | 'process' | 'recovered' | 'fixture';
export interface MediaAsset {
  id: ID; name: string; kind: 'audio' | 'video'; mime: string; size: number;
  sampleRate: number; channels: number; frames: number; // decoded audio (0 if none)
  durationSec: number; width?: number; height?: number;
  source: MediaSource; parentId?: ID; createdAt: string; checksum?: string; note?: string;
}

export type TrackKind = 'original' | 'dialogue' | 'music' | 'fx' | 'audio';
export interface Track {
  id: ID; name: string; kind: TrackKind; color: string;
  gainDb: number; pan: number; mute: boolean; solo: boolean; arm: boolean; phase: boolean; locked: boolean;
  fx: number[]; characterId?: ID; height?: number;
  automation?: { pos: number; db: number }[];  // volume envelope (samples, dB)
  panAutomation?: { pos: number; pan: number }[];  // pan curve (samples, -1 left … 1 right); overrides the static pan
  sends?: [number, number];  // post-fader send levels to bus A/B in dB (-120 = off)
}

export interface AuxBus { name: string; gainDb: number; fx: number[] }

export interface Clip {
  id: ID; trackId: ID; mediaId: ID; name: string;
  start: number; srcOffset: number; length: number; // samples
  gainDb: number; fadeIn: number; fadeOut: number; muted: boolean;
  takeId?: ID; color?: string;
}

export type CueStatus = 'todo' | 'recorded' | 'approved' | 'retake';
export interface Cue {
  id: ID; number: number; start: number; end: number; characterId?: ID;
  original: string; translation: string; adapted: string; approved: string;
  emotion: string; notes: string; status: CueStatus; selectedTakeId?: ID;
  origin?: 'manual' | 'subtitle' | 'vad'; confidence?: number;
}

export type TakeStatus = 'new' | 'good' | 'approved' | 'rejected';
export interface Take {
  id: ID; cueId: ID; mediaId: ID; clipId?: ID; number: number; createdAt: string;
  rating: number; status: TakeStatus; latencyMs: number; note: string; input: 'microphone' | 'simulated' | 'import' | 'recovered';
  /** Automatic quality check (core/takeqc): 0..100 and plain-language issue codes. */
  qc?: { score: number; issues: { code: string; severity: number; value?: number }[] };
}

export interface Character {
  id: ID; name: string; aliases: string[]; actor: string; color: string;
  voice: string; pronunciation: string; notes: string; trackId?: ID; fxPreset?: string;
}

export interface SubtitleCue { id: ID; start: number; end: number; text: string; speaker?: string; style?: string }
export interface Marker { id: ID; pos: number; name: string; color: string }

export interface VideoRef {
  mediaId: ID; offset: number; // samples: timeline position where video t=0 sits
  audioMode: 'engine' | 'element';
  /** 'element' mode (long films): level of the film's own sound, 0..1 (default 1). */
  volume?: number;
  /** 'element' mode: compressed audio file (media id) played instead of the film's sound, e.g. the background without voices. */
  altAudioId?: ID;
}

export interface ProjectSettings {
  /** Bring exports to the loudness profile target with a true-peak limiter (default on). */
  normalizeExport?: boolean;
  preRollMs: number; postRollMs: number; beeps: boolean; countdown: boolean;
  latencyMs: number; autoNext: boolean; snap: boolean; loopCue: boolean;
  loudnessProfile: string; recordFormat: 'wav16' | 'wav24' | 'wav32f';
  autoAnalyze?: boolean;  // run auto-preparation after importing a video (default true)
  autoProcess?: Partial<{ enabled: boolean; declick: boolean; denoise: boolean; align: boolean; matchEq: boolean; normalize: boolean; duck: boolean; fit: boolean; room: boolean }>;
}

export interface Project {
  schema: number; id: ID; name: string; createdAt: string; modifiedAt: string;
  sampleRate: number; fps: FpsId;
  media: MediaAsset[]; video?: VideoRef;
  tracks: Track[]; clips: Clip[]; cues: Cue[]; takes: Take[]; characters: Character[];
  subtitles: SubtitleCue[]; markers: Marker[];
  master: { gainDb: number; fx: number[] };
  buses: AuxBus[];
  macros?: import('./macros').Macro[];
  glossary?: import('./library').GlossaryTerm[];
  analysis?: { engine?: 'silero' | 'energy'; at: string; speechRegions: [number, number][]; regionSpeaker: number[]; sceneCuts: number[]; original?: { lufs: number; tp: number; noise: number; lra: number }; speakers: { k: number; silhouette: number; assigned: number } };
  settings: ProjectSettings;
}

export const TRACK_COLORS = ['#d6a36c', '#62b88a', '#6c9bd6', '#c27bd6', '#d6706c', '#6cd6c9', '#d6c96c', '#9aa5b1'];

export function defaultBuses(): AuxBus[] {
  const a = fxDefaults(); a[FX.REV_ON] = 1; a[FX.REV_MIX] = 1; a[FX.REV_SIZE] = 0.7; a[FX.REV_PRE] = 20; a[FX.HP_ON] = 1; a[FX.HP_FREQ] = 200;
  const b = fxDefaults(); b[FX.DLY_ON] = 1; b[FX.DLY_MIX] = 1; b[FX.DLY_TIME] = 320; b[FX.DLY_FB] = 0.3; b[FX.LP_ON] = 1; b[FX.LP_FREQ] = 6000;
  return [{ name: 'Bus A · Reverb', gainDb: 0, fx: a }, { name: 'Bus B · Delay', gainDb: 0, fx: b }];
}

export function defaultSettings(): ProjectSettings {
  return { preRollMs: 2000, postRollMs: 1000, beeps: true, countdown: true, latencyMs: 0, autoNext: false, snap: true, loopCue: false, loudnessProfile: 'ebu-r128', recordFormat: 'wav24' };
}

export function makeTrack(name: string, kind: TrackKind, idx = 0): Track {
  return { id: uid(), name, kind, color: TRACK_COLORS[idx % TRACK_COLORS.length], gainDb: 0, pan: 0, mute: false, solo: false, arm: false, phase: false, locked: false, fx: fxDefaults(), sends: [-120, -120] };
}

export function createProject(name: string, fps: FpsId = '25'): Project {
  const now = new Date().toISOString();
  const masterFx = fxDefaults();
  return {
    schema: SCHEMA_VERSION, id: uid(), name, createdAt: now, modifiedAt: now,
    sampleRate: DEFAULT_RATE, fps, media: [], tracks: [], clips: [], cues: [], takes: [], characters: [],
    subtitles: [], markers: [], master: { gainDb: 0, fx: masterFx }, buses: defaultBuses(), settings: defaultSettings(),
  };
}

export class ProjectFormatError extends Error {}

/** Migrate any supported older document to SCHEMA_VERSION and validate. */
export function migrateProject(raw: unknown): Project {
  if (!raw || typeof raw !== 'object') throw new ProjectFormatError('Project is not an object');
  const p = structuredClone(raw) as any;
  const v = Number(p.schema ?? 1);
  if (!Number.isFinite(v) || v < 1) throw new ProjectFormatError('Unknown schema version');
  if (v > SCHEMA_VERSION) throw new ProjectFormatError(`Project schema ${v} is newer than this app (${SCHEMA_VERSION})`);
  if (v < 2) {
    // v1: times were stored in seconds (float). Convert to integer samples.
    const r = p.sampleRate || DEFAULT_RATE;
    for (const c of p.clips ?? []) { c.start = Math.round(c.start * r); c.length = Math.round(c.length * r); c.srcOffset = Math.round((c.srcOffset ?? 0) * r); }
    for (const c of p.cues ?? []) { c.start = Math.round(c.start * r); c.end = Math.round(c.end * r); }
    p.schema = 2;
  }
  if (p.schema < 3) {
    // v2 -> v3: takes gained `input`, settings gained loudnessProfile/recordFormat, cues gained origin.
    for (const t of p.takes ?? []) t.input ??= 'microphone';
    p.settings = { ...defaultSettings(), ...(p.settings ?? {}) };
    p.schema = 3;
  }
  if (p.schema < 4) {
    // v3 -> v4: aux buses + per-track sends
    p.buses = defaultBuses();
    for (const t of p.tracks ?? []) t.sends ??= [-120, -120];
    p.schema = 4;
  }
  if (!Array.isArray(p.buses) || p.buses.length < 2) p.buses = defaultBuses();
  p.settings = { ...defaultSettings(), ...(p.settings ?? {}) };
  for (const k of ['media', 'tracks', 'clips', 'cues', 'takes', 'characters', 'subtitles', 'markers']) {
    if (p[k] == null) p[k] = [];
    if (!Array.isArray(p[k])) throw new ProjectFormatError(`Field ${k} must be an array`);
  }
  if (typeof p.id !== 'string' || typeof p.name !== 'string') throw new ProjectFormatError('Missing id/name');
  p.sampleRate = Number(p.sampleRate) || DEFAULT_RATE;
  p.master ??= { gainDb: 0, fx: fxDefaults() };
  const fxLen = fxDefaults().length;
  const fixFx = (fx: any) => { const d = fxDefaults(); if (Array.isArray(fx)) for (let i = 0; i < Math.min(fx.length, fxLen); i++) if (Number.isFinite(fx[i])) d[i] = fx[i]; return d; };
  p.master.fx = fixFx(p.master.fx);
  for (const t of p.tracks) t.fx = fixFx(t.fx);
  for (const b of p.buses) b.fx = fixFx(b.fx);
  const ints = (o: any, keys: string[]) => keys.forEach(k => { if (!Number.isFinite(o[k])) throw new ProjectFormatError(`Invalid ${k}`); o[k] = Math.round(o[k]); });
  const trackIds = new Set(p.tracks.map((t: Track) => t.id));
  const mediaIds = new Set(p.media.map((m: MediaAsset) => m.id));
  p.clips = p.clips.filter((c: Clip) => trackIds.has(c.trackId));
  for (const c of p.clips) { ints(c, ['start', 'srcOffset', 'length']); c.fadeIn = Math.round(c.fadeIn || 0); c.fadeOut = Math.round(c.fadeOut || 0); c.missing = !mediaIds.has(c.mediaId) || undefined; }
  for (const c of p.cues) ints(c, ['start', 'end']);
  return p as Project;
}

export function serializeProject(p: Project): string {
  return JSON.stringify(p);
}

// ---- lookups ---------------------------------------------------------------
export const byId = <T extends { id: ID }>(arr: T[], id?: ID) => (id ? arr.find(x => x.id === id) : undefined);
export const projectEnd = (p: Project) => {
  let end = 0;
  for (const c of p.clips) end = Math.max(end, c.start + c.length);
  for (const c of p.cues) end = Math.max(end, c.end);
  const v = p.video && byId(p.media, p.video.mediaId);
  if (v && p.video) end = Math.max(end, p.video.offset + Math.round(v.durationSec * p.sampleRate));
  return end;
};
export const cueText = (c: Cue) => c.approved || c.adapted || c.translation || c.original;
