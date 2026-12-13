/**
 * Project format v2 (contract 3 in docs/superpowers/specs/2026-10-09-next-level-report.md).
 *
 * serializeProject(state)  -> plain v2 JSON
 * deserializeProject(json) -> document model, migrating v1 project files and old autosaves
 *
 * The document model is the v2 shape plus a few in-memory conveniences:
 *   project.extras   unknown top-level keys (keyNote, keyScale, targetLength, ...)
 *   track.extra      unknown track keys
 *   clip.extra       unknown clip keys
 * Unknown keys are kept as-is so newer files survive a round trip through older code.
 * Pure module: no DOM, no audio.
 */

import { newId } from './ids.js';
import { barDuration, DEFAULT_TIME_SIGNATURE } from './timebase.js';
import { cleanMarkers } from './markers.js';
import { clampTrackHeight } from './trackheader.js';
import { fadeProgressFields, FADE_PROGRESS_KEYS } from './fades.js';
import { sanitizeClipGain } from './mix.js';
import { sanitizeEq, sanitizeSend } from './effects.js';
import { sanitizeSynth } from './midiclip.js';

export const PROJECT_VERSION = 2;
export const TRACK_COLORS = ['#e94560', '#533483', '#0f3460', '#4caf82', '#fbbc04', '#17a2b8', '#dc3545', '#ff6b35'];
/** Bars assumed for a clip whose length is unknown (v1 file + missing audio). */
export const FALLBACK_CLIP_BARS = 4;

const PROJECT_KEYS = ['version', 'name', 'bpm', 'timeSignature', 'masterVolume', 'loopRegion', 'markers', 'generationOpts', 'tracks'];
const TRACK_KEYS = ['id', 'name', 'color', 'volume', 'pan', 'mute', 'solo', 'reference', 'eq', 'reverb', 'height', 'automation', 'clips', 'takes'];
const CLIP_KEYS = ['id', 'filename', 'startTime', 'offset', 'duration', 'loopCount', 'phase', 'fadeIn', 'fadeOut',
  ...FADE_PROGRESS_KEYS, 'gain', 'synth', 'meta', 'mute'];
/** Legacy keys consumed by migration; dropped instead of preserved. */
const LEGACY_PROJECT_KEYS = ['engine', 'nextTrackId', 'nextClipId', 'pixelsPerSecond'];
const LEGACY_TRACK_KEYS = ['muted', 'automationVisible', 'takesVisible'];
const LEGACY_CLIP_KEYS = ['file', 'startBar', 'trackId', 'originalDuration', 'buffer', 'peaks', 'peakLevels', 'missing'];

const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function pickExtra(obj, known, legacy = []) {
  const extra = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (!known.includes(k) && !legacy.includes(k)) extra[k] = v;
  }
  return extra;
}

/** Clip ids are POSIX paths relative to the generations root (contract 1). */
export function normalizeFilename(name) {
  if (typeof name !== 'string') return '';
  return name.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
}

function cleanPoints(points) {
  if (!Array.isArray(points)) return [];
  return points
    .filter(p => isObj(p) && Number.isFinite(p.time) && Number.isFinite(p.value))
    .map(p => ({ time: Math.max(0, p.time), value: clamp(p.value, 0, 1) }))
    .sort((a, b) => a.time - b.time);
}

function cleanTimeSignature(ts) {
  if (Array.isArray(ts) && ts.length === 2 && ts.every(n => Number.isInteger(n) && n > 0 && n <= 32)) {
    return [ts[0], ts[1]];
  }
  return [...DEFAULT_TIME_SIGNATURE];
}

function cleanLoopRegion(r) {
  if (!isObj(r)) return null;
  const start = num(r.start, NaN);
  const end = num(r.end, NaN);
  if (!(start >= 0) || !(end > start)) return null;
  return { start, end };
}

function uniqueId(id, seen) {
  let out = (typeof id === 'string' && id) ? id : newId();
  while (seen.has(out)) out = newId();
  seen.add(out);
  return out;
}

function migrateClip(c, ctx) {
  const filename = normalizeFilename(c.filename ?? c.file);
  if (!filename) return null;
  let startTime = num(c.startTime, NaN);
  if (!Number.isFinite(startTime)) {
    // Oldest format: 1-based startBar.
    const bar = num(c.startBar, 1);
    startTime = Math.max(0, bar - 1) * barDuration(ctx.bpm, ctx.timeSignature);
  }
  const duration = num(c.duration, 0);
  let phase = Math.max(0, num(c.phase, 0));
  if (duration > 0) phase %= duration;
  return {
    id: uniqueId(c.id, ctx.seenIds),
    filename,
    startTime: Math.max(0, startTime),
    offset: Math.max(0, num(c.offset, 0)),
    duration: duration > 0 ? duration : 0,
    loopCount: num(c.loopCount, 1) > 0 ? c.loopCount : 1,
    phase,
    fadeIn: Math.max(0, num(c.fadeIn, 0)),
    fadeOut: Math.max(0, num(c.fadeOut, 0)),
    // Partial fades (model/fades.js): sanitised; absent = a plain fade.
    ...fadeProgressFields({ ...c, fadeIn: num(c.fadeIn, 0), fadeOut: num(c.fadeOut, 0) }),
    gain: sanitizeClipGain(c.gain),
    // MIDI clip (model/midiclip.js): the notes and instrument its audio was rendered from.
    ...(sanitizeSynth(c.synth) ? { synth: sanitizeSynth(c.synth) } : {}),
    meta: isObj(c.meta) ? { ...c.meta } : {},
    mute: c.mute === true,
    extra: pickExtra(c, CLIP_KEYS, LEGACY_CLIP_KEYS),
  };
}

function migrateTrack(t, index, ctx) {
  let automation = [];
  let automationVisible = false;
  if (Array.isArray(t.automation)) {
    automation = cleanPoints(t.automation);
  } else if (isObj(t.automation)) {
    // v1 autosave: { visible, parameter: 'volume', points }
    automation = cleanPoints(t.automation.points);
    automationVisible = !!t.automation.visible;
  }
  if (typeof t.automationVisible === 'boolean') automationVisible = t.automationVisible;

  return {
    id: uniqueId(t.id, ctx.seenIds),
    name: typeof t.name === 'string' && t.name ? t.name : `Track ${index + 1}`,
    color: typeof t.color === 'string' && t.color ? t.color : TRACK_COLORS[index % TRACK_COLORS.length],
    volume: clamp(num(t.volume, 1), 0, 1),
    pan: clamp(num(t.pan, 0), -1, 1),
    mute: !!(t.mute ?? t.muted),
    solo: !!t.solo,
    // A/B reference track: never rendered or exported; omitted when false.
    ...(t.reference === true ? { reference: true } : {}),
    // Track effects (model/effects.js): EQ and reverb send; omitted when they do nothing.
    ...(sanitizeEq(t.eq) ? { eq: sanitizeEq(t.eq) } : {}),
    ...(sanitizeSend(t.reverb) ? { reverb: sanitizeSend(t.reverb) } : {}),
    // Optional track height in px (header bottom-edge drag); absent = default.
    ...(typeof t.height === 'number' && Number.isFinite(t.height) ? { height: clampTrackHeight(t.height) } : {}),
    automation,
    automationVisible,
    extra: pickExtra(t, TRACK_KEYS, LEGACY_TRACK_KEYS),
    clips: (Array.isArray(t.clips) ? t.clips : [])
      .filter(isObj)
      .map(c => migrateClip(c, ctx))
      .filter(Boolean),
    // Take lanes (model/comp.js): [{id, name, clips}], never played; empty lanes are dropped.
    takes: migrateTakes(t.takes, ctx),
    takesVisible: t.takesVisible === true,
  };
}

function migrateTakes(takes, ctx) {
  if (!Array.isArray(takes)) return [];
  return takes.filter(isObj).map((take, i) => ({
    id: uniqueId(take.id, ctx.seenIds),
    name: typeof take.name === 'string' && take.name ? take.name.slice(0, 60) : `Take ${i + 1}`,
    clips: (Array.isArray(take.clips) ? take.clips : []).filter(isObj).map(c => migrateClip(c, ctx)).filter(Boolean),
  })).filter((take) => take.clips.length);
}

/**
 * Accepts: v2 project, v1 project file (top-level bpm/keyNote/..., optional tracks),
 * v1 autosave ({...projectState, engine: {tracks, pixelsPerSecond}, generationOpts}).
 * @returns {object} document model
 */
export function deserializeProject(json) {
  const src = isObj(json) ? json : {};
  const legacyEngine = isObj(src.engine) ? src.engine : null;
  const bpm = clamp(num(src.bpm, 120), 20, 400);
  const timeSignature = cleanTimeSignature(src.timeSignature);
  const ctx = { bpm, timeSignature, seenIds: new Set() };

  const rawTracks = Array.isArray(src.tracks) ? src.tracks
    : (legacyEngine && Array.isArray(legacyEngine.tracks)) ? legacyEngine.tracks : [];

  const doc = {
    version: PROJECT_VERSION,
    name: typeof src.name === 'string' ? src.name : '',
    bpm,
    timeSignature,
    masterVolume: clamp(num(src.masterVolume, 1), 0, 1),
    loopRegion: cleanLoopRegion(src.loopRegion),
    // Section markers on the ruler (model/markers.js); absent in older files.
    markers: cleanMarkers(src.markers),
    generationOpts: isObj(src.generationOpts) ? { ...src.generationOpts } : {},
    extras: pickExtra(src, PROJECT_KEYS, LEGACY_PROJECT_KEYS),
    tracks: rawTracks.filter(isObj).map((t, i) => migrateTrack(t, i, ctx)),
  };
  return doc;
}

/** View state carried by a v1 autosave (zoom), if any. */
export function legacyView(json) {
  const pps = json?.engine?.pixelsPerSecond;
  return Number.isFinite(pps) ? { pixelsPerSecond: pps } : {};
}

function serializeClip(c) {
  return {
    ...(c.extra || {}),
    id: c.id,
    filename: c.filename,
    startTime: c.startTime,
    offset: c.offset || 0,
    duration: c.duration || 0,
    loopCount: c.loopCount,
    // Where the first loop pass starts inside the segment (left-trimmed/split loops); omitted when 0.
    ...(c.phase > 0 ? { phase: c.phase } : {}),
    // Equal-power fades in seconds (model/fades.js); omitted when 0.
    ...(c.fadeIn > 0 ? { fadeIn: c.fadeIn } : {}),
    ...(c.fadeOut > 0 ? { fadeOut: c.fadeOut } : {}),
    // Partial fades (split inside a fade): only the non-default progress values.
    ...fadeProgressFields(c),
    // Clip gain in dB (contract 2, multiplies the fade envelope); omitted at unity.
    ...(sanitizeClipGain(c.gain) !== 0 ? { gain: sanitizeClipGain(c.gain) } : {}),
    ...(c.synth ? { synth: { instrument: c.synth.instrument, notes: c.synth.notes.map(n => ({ ...n })) } } : {}),
    meta: { ...(c.meta || {}) },
    // Per-clip mute (e.g. the original under a regenerated region); omitted when off.
    ...(c.mute ? { mute: true } : {}),
  };
}

/**
 * Document model (runtime fields allowed, they are dropped) -> v2 JSON.
 * Options: { history: true } omits view-only and non-undoable fields
 * (name, generationOpts, extras, automationVisible) for undo snapshots.
 */
export function serializeProject(state, { history = false } = {}) {
  const tracks = (state.tracks || []).map(t => {
    const out = {
      ...(t.extra || {}),
      id: t.id,
      name: t.name,
      color: t.color,
      volume: t.volume,
      pan: t.pan || 0,
      mute: !!t.mute,
      solo: !!t.solo,
      ...(t.reference ? { reference: true } : {}),
      ...(sanitizeEq(t.eq) ? { eq: sanitizeEq(t.eq) } : {}),
      ...(sanitizeSend(t.reverb) ? { reverb: sanitizeSend(t.reverb) } : {}),
      ...(t.height ? { height: t.height } : {}),
      automation: (t.automation || []).map(p => ({ time: p.time, value: p.value })),
      clips: (t.clips || []).map(serializeClip),
      ...((t.takes || []).length ? {
        takes: t.takes.map(k => ({ id: k.id, name: k.name, clips: (k.clips || []).map(serializeClip) })),
      } : {}),
    };
    if (!history && t.automationVisible) out.automationVisible = true;
    if (!history && t.takesVisible && (t.takes || []).length) out.takesVisible = true;
    return out;
  });

  const base = {
    version: PROJECT_VERSION,
    bpm: state.bpm,
    timeSignature: [...(state.timeSignature || DEFAULT_TIME_SIGNATURE)],
    masterVolume: state.masterVolume ?? 1,
    loopRegion: state.loopRegion ? { start: state.loopRegion.start, end: state.loopRegion.end } : null,
    // Section markers, sorted by time; omitted when there are none.
    ...(state.markers?.length ? {
      markers: [...state.markers].sort((a, b) => a.time - b.time)
        .map(m => ({ ...(m.extra || {}), id: m.id, time: m.time, name: m.name, color: m.color, ...(m.prompt ? { prompt: m.prompt } : {}) })),
    } : {}),
    tracks,
  };
  if (history) return base;
  return {
    ...(state.extras || {}),
    ...base,
    name: state.name || '',
    generationOpts: { ...(state.generationOpts || {}) },
  };
}

/** Every distinct clip filename referenced by a document. */
export function referencedFiles(doc) {
  const set = new Set();
  for (const t of doc.tracks || []) for (const c of t.clips || []) set.add(c.filename);
  return [...set];
}
