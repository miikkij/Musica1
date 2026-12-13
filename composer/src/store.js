/**
 * Document store: the project document, its undo history, and every mutating action.
 *
 * All edits end in commit(label): one committed action = one undo entry. Gestures
 * (drags) mutate the live objects freely and commit once on pointerup; continuous
 * controls (sliders, BPM typing) commit with a coalesceKey so a drag is one entry.
 *
 * Events (subscribe):
 *   'change'   the document changed (redraw, update mixer)
 *   'history'  undo/redo availability or labels changed
 *   'applied'  the whole document was replaced (load, undo, redo): resync UI and playback
 */

import { History } from './model/history.js';
import { serializeProject, deserializeProject, TRACK_COLORS, FALLBACK_CLIP_BARS } from './model/project.js';
import { DEFAULT_TIME_SIGNATURE, barDuration } from './model/timebase.js';
import { clipEnd, contentEnd, loopCountForLength } from './model/loop.js';
import { insertPoint, deletePoint } from './model/automation.js';
import { splitClipFields, trimStartFields } from './model/clipedit.js';
import { AI_SEAM_FADE, seamEdges, declickOptions, plainFadeProgress } from './model/fades.js';
import { groupSpan } from './model/selection.js';
import { sanitizeClipGain } from './model/mix.js';
import { planComp } from './model/comp.js';
import {
  planDuplicateSection, duplicateSectionAutomation, shiftLoopRegion, sortMarkers, MARKER_COLORS, MAX_MARKER_NAME,
  MAX_SECTION_PROMPT,
} from './model/markers.js';
import { newId } from './model/ids.js';
import { clampTrackHeight } from './model/trackheader.js';
import { loadAudioBuffer, getCachedBuffer, clearBufferCache, pinBuffers } from './audio/buffers.js';

// Document model (project format v2, see model/project.js):
//   track: { id, name, color, volume, pan, mute, solo, automation: [{time, value}], automationVisible, extra, clips[] }
//   clip:  { id, filename, startTime, offset, duration, loopCount, phase, fadeIn, fadeOut, mute, meta, extra }
//   marker: { id, time, name, color } (doc.markers, kept sorted by time)
// Runtime-only clip fields (never saved): trackId, buffer, missing.
export const doc = {
  bpm: 120,
  timeSignature: [...DEFAULT_TIME_SIGNATURE],
  masterVolume: 1,
  loopRegion: null,
  markers: [],
  tracks: [],
};

const history = new History();
const missingFiles = new Set();
// Bumped whenever the whole document is replaced (load, new). Async work started
// against one document (loads, drops, AI generations) checks it before writing into it.
let generation = 0;
// Generation of the load in progress (0 = none). Only the newest load counts: a New or a
// later load supersedes it, and the superseded load writes nothing when it finishes.
let activeLoad = 0;

const subs = { change: new Set(), history: new Set(), applied: new Set() };

export function subscribe(event, fn) {
  subs[event].add(fn);
  return () => subs[event].delete(fn);
}

function emit(event, arg) {
  // Every non-live change may add or remove files: keep the timeline's audio pinned.
  if (event === 'change' && !arg?.live) pinTimelineFiles();
  for (const fn of subs[event]) {
    try { fn(arg); } catch (e) { console.error(`store ${event} listener failed:`, e); }
  }
}

/** Every clip of a track: the main lane and its take lanes (takes are never played). */
export function allClipsOf(track) {
  return (track.takes || []).length ? [...track.clips, ...track.takes.flatMap(k => k.clips)] : track.clips;
}

let pinnedKey = '';
function pinTimelineFiles() {
  const files = new Set();
  for (const t of doc.tracks) for (const c of allClipsOf(t)) files.add(c.filename);
  const key = [...files].sort().join('\n');
  if (key === pinnedKey) return;
  pinnedKey = key;
  pinBuffers(files);
}

// ── Queries ──────────────────────────────────────────────────────────────────
export function isRestoring() { return activeLoad !== 0; }
/** Identity of the open document: changes on load and New, not on edits or undo. */
export function documentGeneration() { return generation; }
export function findTrack(id) { return doc.tracks.find(t => t.id === id) || null; }
export function findClip(id) {
  for (const t of doc.tracks) {
    const c = t.clips.find(x => x.id === id);
    if (c) return c;
  }
  return null;
}
export function trackOfClip(id) {
  return doc.tracks.find(t => t.clips.some(c => c.id === id)) || null;
}

/** Engine-owned part of the document; serializeProject() strips runtime fields. */
export function getState() {
  return {
    bpm: doc.bpm,
    timeSignature: [...doc.timeSignature],
    masterVolume: doc.masterVolume,
    loopRegion: doc.loopRegion ? { ...doc.loopRegion } : null,
    markers: doc.markers.map(m => ({ ...m })),
    tracks: doc.tracks,
  };
}

// ── Gestures ─────────────────────────────────────────────────────────────────
// A drag mutates the document live and commits once at the end. Anything else that commits,
// undoes or redoes meanwhile (a generation finishing, a key press) would capture or discard
// the half-dragged state, so the view registers a finisher that ends its gesture first.
let gestureFinisher = null;
let finishing = false;

/** `fn()` ends the active gesture (committing it), or does nothing when there is none. */
export function setGestureFinisher(fn) { gestureFinisher = fn; }

/**
 * End the active gesture now. Async work calls this right before it writes into the
 * document, so the drag is committed on its own and not mixed into the async edit.
 */
export function endGesture() { finishGesture(); }

function finishGesture() {
  if (!gestureFinisher || finishing) return;
  finishing = true;
  try { gestureFinisher(); } catch (e) { console.error('finishing the gesture failed:', e); } finally { finishing = false; }
}

// ── History ──────────────────────────────────────────────────────────────────
function snapshot() {
  return serializeProject(getState(), { history: true });
}

/** Record the current document as action `label`. Safe to call when nothing changed. */
export function commit(label, opts = {}) {
  if (activeLoad) return false;
  finishGesture();
  const changed = history.commit(label, snapshot(), opts);
  emit('change', { label });
  if (changed) emit('history', history.info());
  return changed;
}

/** Notify a live (uncommitted) change, e.g. during a drag. */
export function touch() {
  emit('change', { live: true });
}

export function resetHistory(label = 'Open') {
  history.reset(snapshot(), label);
  emit('history', history.info());
}

export function historyInfo() {
  return history.info();
}

/** JSON of the current undo-history state (compare with the saved state for "dirty"). */
export function currentSnapshotJson() {
  return history.current();
}

export function undo() {
  if (activeLoad) return null;
  finishGesture();
  const label = history.undoLabel();
  const snap = history.undo();
  if (!snap) return null;
  applySnapshot(snap);
  emit('history', history.info());
  return label;
}

export function redo() {
  if (activeLoad) return null;
  finishGesture();
  const label = history.redoLabel();
  const snap = history.redo();
  if (!snap) return null;
  applySnapshot(snap);
  emit('history', history.info());
  return label;
}

function fallbackDuration() {
  return FALLBACK_CLIP_BARS * barDuration(doc.bpm, doc.timeSignature);
}

/**
 * Give a clip its decoded buffer: from `reuse` (filename -> buffer of the clips being
 * replaced), the cache, or else loaded in the background.
 */
function attachAudio(clip, reuse = null) {
  const kept = reuse?.get(clip.filename);
  if (kept) {
    clip.buffer = kept;
    clip.missing = false;
    return;
  }
  if (missingFiles.has(clip.filename)) {
    clip.buffer = null;
    clip.missing = true;
    if (!(clip.duration > 0)) clip.duration = fallbackDuration();
    return;
  }
  const buf = getCachedBuffer(clip.filename);
  if (buf) {
    clip.buffer = buf;
    clip.missing = false;
    return;
  }
  clip.buffer = null;
  clip.missing = false;
  loadAudioBuffer(clip.filename).then(
    (b) => { clip.buffer = b; emit('change', { live: true }); },
    () => { missingFiles.add(clip.filename); clip.missing = true; emit('change', { live: true }); },
  );
}

/**
 * These files exist (again), e.g. a restored take or a re-import: clips that showed them
 * as missing load their audio. Not an edit (no undo step). Returns how many clips retried.
 */
export function filesAvailable(filenames) {
  const present = new Set(filenames);
  for (const f of present) missingFiles.delete(f);
  let retried = 0;
  for (const t of doc.tracks) {
    for (const c of allClipsOf(t)) {
      if (c.missing && present.has(c.filename)) {
        attachAudio(c);
        retried += 1;
      }
    }
  }
  if (retried) emit('change', { live: true });
  return retried;
}

/** Replace the document from a history snapshot, keeping view-only fields. */
function applySnapshot(snap) {
  const model = deserializeProject(snap);
  const prevVisible = new Map(doc.tracks.map(t => [t.id, t.automationVisible]));
  const prevTakes = new Map(doc.tracks.map(t => [t.id, t.takesVisible]));
  // The clips being replaced already hold their audio: reuse it, never decode again.
  const reuse = new Map();
  for (const t of doc.tracks) for (const c of allClipsOf(t)) if (c.buffer) reuse.set(c.filename, c.buffer);
  doc.bpm = model.bpm;
  doc.timeSignature = model.timeSignature;
  doc.masterVolume = model.masterVolume;
  doc.loopRegion = model.loopRegion;
  doc.markers = model.markers || [];
  doc.tracks = model.tracks.map(t => {
    t.automationVisible = prevVisible.get(t.id) ?? false;
    t.takesVisible = (prevTakes.get(t.id) ?? false) && (t.takes || []).length > 0;
    for (const c of allClipsOf(t)) {
      c.trackId = t.id;
      attachAudio(c, reuse);
    }
    return t;
  });
  emit('applied', { reason: 'history' });
  emit('change', {});
}

// ── Load / reset ─────────────────────────────────────────────────────────────
/**
 * Replace the document with `model` (output of deserializeProject), loading audio.
 * Clips whose audio cannot be loaded are kept, flagged `missing`, drawn as placeholders,
 * skipped by playback and saved unchanged.
 *
 * Loading is async. When New or another load happens meanwhile, this load is superseded:
 * it changes nothing and resolves with `stale: true`.
 * @returns {Promise<{missing: string[], stale?: boolean}>}
 */
export async function loadDocument(model) {
  const myLoad = ++generation;
  activeLoad = myLoad;
  try {
    const tracks = (model.tracks || []).map(t => ({
      ...t,
      automation: (t.automation || []).map(p => ({ ...p })),
      extra: { ...(t.extra || {}) },
      clips: (t.clips || []).map(c => ({
        ...c, meta: { ...(c.meta || {}) }, extra: { ...(c.extra || {}) }, trackId: t.id,
      })),
      takes: (t.takes || []).map(k => ({
        ...k,
        clips: (k.clips || []).map(c => ({ ...c, meta: { ...(c.meta || {}) }, extra: { ...(c.extra || {}) }, trackId: t.id })),
      })),
    }));
    const files = [...new Set(tracks.flatMap(t => allClipsOf(t).map(c => c.filename)))];
    const results = await Promise.allSettled(files.map(f => loadAudioBuffer(f)));
    if (myLoad !== generation) return { missing: [], stale: true };
    const buffers = new Map();
    const missing = [];
    missingFiles.clear();
    files.forEach((f, i) => {
      if (results[i].status === 'fulfilled') buffers.set(f, results[i].value);
      else { missing.push(f); missingFiles.add(f); }
    });

    doc.bpm = model.bpm ?? doc.bpm;
    doc.timeSignature = [...(model.timeSignature || DEFAULT_TIME_SIGNATURE)];
    doc.masterVolume = model.masterVolume ?? 1;
    doc.loopRegion = model.loopRegion ? { ...model.loopRegion } : null;
    doc.markers = (model.markers || []).map(m => ({ ...m }));

    for (const t of tracks) {
      for (const c of allClipsOf(t)) {
        const buffer = buffers.get(c.filename);
        if (buffer) {
          const available = Math.max(0, buffer.duration - (c.offset || 0));
          if (!(c.duration > 0) || c.duration > available + 1e-3) c.duration = available;
          c.buffer = buffer;
          c.missing = false;
        } else {
          if (!(c.duration > 0)) c.duration = fallbackDuration();
          c.buffer = null;
          c.missing = true;
        }
      }
    }
    doc.tracks = tracks;
  } finally {
    if (activeLoad === myLoad) activeLoad = 0;
  }
  resetHistory('Open project');
  emit('applied', { reason: 'load' });
  emit('change', {});
  return { missing: [...missingFiles] };
}

/** Empty document, cold buffer cache, fresh history. */
export function clearDocument() {
  generation += 1;
  activeLoad = 0; // a load still in flight is superseded and will write nothing
  doc.bpm = 120;
  doc.timeSignature = [...DEFAULT_TIME_SIGNATURE];
  doc.masterVolume = 1;
  doc.loopRegion = null;
  doc.markers = [];
  doc.tracks = [];
  missingFiles.clear();
  clearBufferCache();
  resetHistory('New project');
  emit('applied', { reason: 'new' });
  emit('change', {});
}

// ── Actions ──────────────────────────────────────────────────────────────────
function makeTrack(name) {
  return {
    id: newId(),
    name: name || `Track ${doc.tracks.length + 1}`,
    color: TRACK_COLORS[doc.tracks.length % TRACK_COLORS.length],
    volume: 1,
    pan: 0,
    mute: false,
    solo: false,
    automation: [],
    automationVisible: false,
    extra: {},
    clips: [],
    takes: [],
    takesVisible: false,
  };
}

/** Add an empty track (not committed: callers usually add a clip in the same action). */
export function createTrack(name) {
  const track = makeTrack(name);
  doc.tracks.push(track);
  return track;
}

export function addTrack(name) {
  const track = createTrack(name);
  commit('Add track');
  return track;
}

/**
 * Load `filename` and place it on a track. With `newTrackName`, a new track is created
 * for it (only once the audio has loaded, so a failed load leaves no empty track).
 * One undo entry. Throws when the audio can't be loaded, and a StaleDocumentError when a
 * project is loading or New/Load happened while the audio loaded (nothing is placed).
 */
export async function addClipFromLibrary({ trackId = null, newTrackName = null, filename, startTime, meta = {} }) {
  const expect = generation;
  const checkStale = () => {
    if (activeLoad) throw new StaleDocumentError('A project is loading');
    if (expect !== generation) throw new StaleDocumentError('The project changed while the clip loaded');
  };
  checkStale();
  const buffer = await loadAudioBuffer(filename);
  missingFiles.delete(filename);
  checkStale();
  finishGesture();
  const track = trackId ? findTrack(trackId) : createTrack(newTrackName);
  if (!track) throw new StaleDocumentError('The target track was deleted');
  const clip = {
    id: newId(),
    trackId: track.id,
    filename,
    startTime: Math.max(0, startTime),
    offset: 0,
    duration: buffer.duration,
    loopCount: 1,
    meta: { ...meta },
    extra: {},
    buffer,
    missing: false,
  };
  track.clips.push(clip);
  commit('Add clip');
  return { track, clip };
}

/** The document changed under an async action; its result must not be placed. */
export class StaleDocumentError extends Error {
  constructor(message) {
    super(message);
    this.stale = true;
  }
}

/**
 * Place a generated file (timeline AI actions): on `trackId`, or on a new track named
 * `newTrackName`, playing `duration` s of the file from `offset`. `muteClipId`
 * mutes that clip in the same step (the original stays for A/B). One undo entry.
 *
 * `expectGeneration` (from documentGeneration() when the action started): if another
 * project was loaded or New was used since, or `trackId` no longer exists, nothing is
 * placed and a StaleDocumentError is thrown. Throws when the audio can't be loaded.
 */
export async function placeGeneratedClip({
  trackId = null, newTrackName = null, filename, startTime, offset = 0, duration = null,
  meta = {}, muteClipId = null, label = 'AI clip', expectGeneration = null,
  fadeIn = AI_SEAM_FADE, fadeOut = AI_SEAM_FADE,
}) {
  const checkStale = () => {
    if (expectGeneration !== null && expectGeneration !== generation) {
      throw new StaleDocumentError('The project changed while generating');
    }
    if (trackId && !findTrack(trackId)) throw new StaleDocumentError('The target track was deleted');
  };
  checkStale();
  const buffer = await loadAudioBuffer(filename);
  missingFiles.delete(filename);
  checkStale(); // loading is async: check again right before writing
  finishGesture();
  const track = (trackId && findTrack(trackId)) || createTrack(newTrackName);
  const off = Math.max(0, Math.min(offset, buffer.duration - 0.05));
  const available = buffer.duration - off;
  const clip = {
    id: newId(),
    trackId: track.id,
    filename,
    startTime: Math.max(0, startTime),
    offset: off,
    duration: duration > 0 ? Math.min(duration, available) : available,
    loopCount: 1,
    fadeIn, // soft seams against the material around a regenerated region
    fadeOut,
    meta: { ...meta },
    extra: {},
    buffer,
    missing: false,
  };
  track.clips.push(clip);
  const muted = muteClipId ? findClip(muteClipId) : null;
  if (muted && muted !== clip) muted.mute = true;
  commit(label);
  return { track, clip };
}

/**
 * Place a bounced file (POST /api/bounce) on a new track right below `afterTrackId` (else
 * at the end), at `startTime`, the whole file, no fades (it sounds exactly like what it
 * replaces). `muteTrackId` / `muteClipIds` are muted in the same step. One undo entry.
 * Throws a StaleDocumentError when another project was opened since `expectGeneration`.
 */
export async function placeBounced({
  filename, startTime, trackName, afterTrackId = null, muteTrackId = null, muteClipIds = [],
  meta = {}, label = 'Bounce', expectGeneration = null, synth = null,
}) {
  const checkStale = () => {
    if (activeLoad) throw new StaleDocumentError('A project is loading');
    if (expectGeneration !== null && expectGeneration !== generation) throw new StaleDocumentError('The project changed while bouncing');
  };
  checkStale();
  const buffer = await loadAudioBuffer(filename);
  missingFiles.delete(filename);
  checkStale();
  finishGesture();
  const track = makeTrack(trackName);
  const after = afterTrackId ? doc.tracks.findIndex(t => t.id === afterTrackId) : -1;
  if (after >= 0) doc.tracks.splice(after + 1, 0, track);
  else doc.tracks.push(track);
  const clip = {
    id: newId(), trackId: track.id, filename, startTime: Math.max(0, startTime), offset: 0,
    duration: buffer.duration, loopCount: 1, meta: { ...meta }, extra: {}, buffer, missing: false,
    ...(synth ? { synth } : {}),
  };
  track.clips.push(clip);
  const mutedTrack = muteTrackId ? findTrack(muteTrackId) : null;
  if (mutedTrack && mutedTrack !== track) mutedTrack.mute = true;
  for (const id of muteClipIds) {
    const c = findClip(id);
    if (c && c !== clip) c.mute = true;
  }
  commit(label);
  return { track, clip };
}

export function removeClip(clipId) {
  for (const track of doc.tracks) {
    const idx = track.clips.findIndex(c => c.id === clipId);
    if (idx !== -1) {
      track.clips.splice(idx, 1);
      commit('Delete clip');
      return true;
    }
  }
  return false;
}

const plural = (n, one, many = `${one}s`) => (n === 1 ? one : `${n} ${many}`);

/** Delete several clips. One undo entry. Returns how many were removed. */
export function removeClips(clipIds, label = null) {
  const ids = new Set(clipIds);
  let n = 0;
  for (const track of doc.tracks) {
    const before = track.clips.length;
    track.clips = track.clips.filter(c => !ids.has(c.id));
    n += before - track.clips.length;
  }
  if (n) commit(label || `Delete ${plural(n, 'clip')}`);
  return n;
}

function copyOfClip(clip, startTime) {
  return {
    ...clip,
    meta: structuredClone(clip.meta || {}),
    extra: structuredClone(clip.extra || {}),
    id: newId(),
    startTime,
  };
}

/**
 * Duplicate several clips as a group, placed right after the group's end on the same
 * tracks (relative positions kept). One undo entry. Returns the copies.
 */
export function duplicateClips(clipIds) {
  const clips = clipIds.map(findClip).filter(Boolean);
  const span = groupSpan(clips);
  if (!span) return [];
  const shift = span.end - span.start;
  const copies = clips.map((clip) => {
    const copy = copyOfClip(clip, clip.startTime + shift);
    trackOfClip(clip.id).clips.push(copy);
    return copy;
  });
  commit(copies.length === 1 ? 'Duplicate clip' : `Duplicate ${copies.length} clips`);
  return copies;
}

/**
 * Paste planned clips (model/clipboard.js pastePlan): appends `newTracks` tracks first,
 * then adds each clip on its track. One undo entry. Returns the new clips.
 */
export function pasteClips({ placements, newTracks }, label = 'Paste') {
  if (!placements?.length) return [];
  for (let i = 0; i < newTracks; i++) createTrack();
  const created = placements.map(({ trackIndex, startTime, clip }) => {
    const track = doc.tracks[trackIndex];
    const c = { ...clip, id: newId(), trackId: track.id, startTime };
    attachAudio(c);
    track.clips.push(c);
    return c;
  });
  commit(created.length === 1 ? `${label} clip` : `${label} ${created.length} clips`);
  return created;
}

/** Mute or unmute several clips. One undo entry. */
export function setClipsMute(clipIds, mute) {
  const clips = clipIds.map(findClip).filter(Boolean);
  if (!clips.length) return;
  for (const c of clips) c.mute = !!mute;
  commit(`${mute ? 'Mute' : 'Unmute'} ${plural(clips.length, 'clip')}`);
}

/**
 * Set clip gains (dB, contract 2) from a Map or object of clip id -> dB. One undo entry.
 * Values are sanitised (finite, -48..+24); unknown ids are skipped. Returns how many changed.
 */
export function setClipGains(gains, label = 'Clip gain') {
  const entries = gains instanceof Map ? [...gains] : Object.entries(gains);
  let changed = 0;
  for (const [id, db] of entries) {
    const clip = findClip(id);
    if (!clip) continue;
    const v = sanitizeClipGain(db);
    if ((clip.gain || 0) === v) continue;
    clip.gain = v;
    changed += 1;
  }
  if (changed) commit(label);
  return changed;
}

/**
 * A MIDI clip's new notes or instrument, with the render that plays them (POST /api/midi/render).
 * Loads the render first; one undo entry. Throws a StaleDocumentError when the clip is gone.
 */
export async function setClipSynth(clipId, synth, filename, label = 'Edit notes') {
  const buffer = await loadAudioBuffer(filename);
  const clip = findClip(clipId);
  if (!clip) throw new StaleDocumentError('The clip was deleted');
  finishGesture();
  Object.assign(clip, { synth, filename, buffer, missing: false });
  missingFiles.delete(filename);
  commit(label);
  return clip;
}

/** Set the loop count of several clips. One undo entry. */
export function setClipsLoopCount(clipIds, loopCount, label = 'Loop clip') {
  const clips = clipIds.map(findClip).filter(Boolean);
  if (!clips.length) return;
  for (const c of clips) c.loopCount = loopCount;
  commit(label);
}

/** Loop several clips so each ends at timeline time `end` (clips starting after it are left alone). */
export function loopClipsUntil(clipIds, end) {
  const clips = clipIds.map(findClip).filter(c => c && end > c.startTime);
  if (!clips.length) return;
  for (const c of clips) c.loopCount = loopCountForLength(end - c.startTime, c.duration);
  commit('Loop to fill');
}

export function duplicateClip(clipId, startTime = null) {
  const track = trackOfClip(clipId);
  if (!track) return null;
  const clip = track.clips.find(c => c.id === clipId);
  const copy = {
    ...clip,
    meta: structuredClone(clip.meta || {}),
    extra: structuredClone(clip.extra || {}),
    id: newId(),
    startTime: startTime ?? clipEnd(clip),
  };
  track.clips.push(copy);
  commit('Duplicate clip');
  return copy;
}

/**
 * Split every clip in `clipIds` that timeline time `t` falls inside. The original keeps
 * its id as the left half; the right half is a new clip. One undo entry.
 * @returns {object[]} the new right halves
 */
export function splitClips(clipIds, t) {
  const created = [];
  for (const id of clipIds) {
    const track = trackOfClip(id);
    const clip = track?.clips.find(c => c.id === id);
    const parts = clip ? splitClipFields(clip, t, declickOptions(seamEdges(track.clips), clip)) : null;
    if (!parts) continue;
    const right = {
      ...clip, ...parts.right, id: newId(), meta: structuredClone(clip.meta || {}), extra: structuredClone(clip.extra || {}),
    };
    Object.assign(clip, parts.left);
    track.clips.push(right);
    created.push(right);
  }
  if (created.length) commit(created.length === 1 ? 'Split clip' : `Split ${created.length} clips`);
  return created;
}

/** Move a clip (live, uncommitted) to another track, keeping its object identity. */
export function moveClipToTrack(clipId, newTrackId) {
  const from = trackOfClip(clipId);
  const to = findTrack(newTrackId);
  if (!from || !to || from === to) return;
  const idx = from.clips.findIndex(c => c.id === clipId);
  const [clip] = from.clips.splice(idx, 1);
  clip.trackId = to.id;
  to.clips.push(clip);
}

export function setClipMute(clipId, mute) {
  const clip = findClip(clipId);
  if (!clip) return;
  clip.mute = !!mute;
  commit(mute ? 'Mute clip' : 'Unmute clip');
}

/** Set a clip's fade-in and/or fade-out (seconds, ≥ 0). One undo entry. */
export function setClipFades(clipId, { fadeIn, fadeOut }, label = 'Clip fade') {
  const clip = findClip(clipId);
  if (!clip) return;
  // A new fade length is a plain fade again (drops partial progress from a split).
  if (fadeIn !== undefined) Object.assign(clip, { fadeIn: Math.max(0, fadeIn) }, plainFadeProgress('in'));
  if (fadeOut !== undefined) Object.assign(clip, { fadeOut: Math.max(0, fadeOut) }, plainFadeProgress('out'));
  commit(label);
}

export function setClipLoopCount(clipId, loopCount, label = 'Loop clip') {
  const clip = findClip(clipId);
  if (!clip) return;
  clip.loopCount = loopCount;
  commit(label);
}

/** Loop a clip so it ends at timeline time `end`. */
export function loopClipUntil(clipId, end) {
  const clip = findClip(clipId);
  if (!clip) return;
  setClipLoopCount(clipId, loopCountForLength(end - clip.startTime, clip.duration), 'Loop to fill');
}

// ── Keyboard edits (engine/keyboard.js): one undo step per key burst (coalesceKey) ─────

/** Move clips by `dt` seconds (never before 0, the group keeps its spacing). */
export function nudgeClips(clipIds, dt, { coalesceKey = null } = {}) {
  const clips = clipIds.map(findClip).filter(Boolean);
  if (!clips.length || !dt) return false;
  const shift = Math.max(dt, -Math.min(...clips.map(c => c.startTime)));
  if (Math.abs(shift) < 1e-9) return false;
  for (const c of clips) c.startTime += shift;
  commit(`Nudge ${plural(clips.length, 'clip')}`, { coalesceKey });
  return true;
}

/** Move clips `delta` tracks up (−) or down (+); nothing when any would leave the tracks. */
export function moveClipsByTracks(clipIds, delta) {
  const moves = clipIds.map(id => {
    const from = doc.tracks.indexOf(trackOfClip(id));
    return { id, from, to: from + delta };
  }).filter(m => m.from >= 0);
  if (!moves.length || moves.some(m => m.to < 0 || m.to >= doc.tracks.length)) return false;
  for (const m of moves) {
    const src = doc.tracks[m.from];
    const i = src.clips.findIndex(c => c.id === m.id);
    const [clip] = src.clips.splice(i, 1);
    clip.trackId = doc.tracks[m.to].id;
    doc.tracks[m.to].clips.push(clip);
  }
  commit(`Move ${plural(moves.length, 'clip')} to another track`);
  return true;
}

/**
 * Trim a clip's start (`which` 'start': left trim, as the left-edge drag) or end ('end':
 * shorten, or loop on past the file, as the right-edge drag) by `dt` seconds.
 */
export function trimClipBy(clipId, which, dt, { coalesceKey = null } = {}) {
  const clip = findClip(clipId);
  if (!clip || !dt) return false;
  if (which === 'start') {
    Object.assign(clip, trimStartFields(clip, clip.startTime + dt));
  } else {
    clip.loopCount = loopCountForLength(clipEnd(clip) + dt - clip.startTime, clip.duration);
  }
  commit(which === 'start' ? 'Trim clip start' : 'Trim clip end', { coalesceKey });
  return true;
}

/** Lengthen (+) or shorten (−) the fade in or out of clips by `dt` seconds (a plain fade again). */
export function adjustFades(clipIds, which, dt, { coalesceKey = null } = {}) {
  const clips = clipIds.map(findClip).filter(Boolean);
  if (!clips.length) return false;
  for (const c of clips) {
    const len = clipEnd(c) - c.startTime;
    const key = which === 'in' ? 'fadeIn' : 'fadeOut';
    c[key] = Math.max(0, Math.min(len, (c[key] || 0) + dt));
    Object.assign(c, plainFadeProgress(which));
  }
  commit(which === 'in' ? 'Clip fade in' : 'Clip fade out', { coalesceKey });
  return true;
}

export function removeTrack(trackId) {
  const idx = doc.tracks.findIndex(t => t.id === trackId);
  if (idx === -1) return false;
  doc.tracks.splice(idx, 1);
  commit('Delete track');
  return true;
}

export function renameTrack(trackId, name) {
  const t = findTrack(trackId);
  if (!t || !name) return;
  t.name = name;
  commit('Rename track');
}

export function moveTrack(trackId, delta) {
  const i = doc.tracks.findIndex(t => t.id === trackId);
  const j = i + delta;
  if (i === -1 || j < 0 || j >= doc.tracks.length) return false;
  const [t] = doc.tracks.splice(i, 1);
  doc.tracks.splice(j, 0, t);
  commit(delta < 0 ? 'Move track up' : 'Move track down');
  return true;
}

export function setTrackMute(trackId, mute) {
  const t = findTrack(trackId);
  if (!t) return;
  t.mute = mute;
  commit(mute ? 'Mute track' : 'Unmute track');
}

export function setTrackSolo(trackId, solo) {
  const t = findTrack(trackId);
  if (!t) return;
  t.solo = solo;
  commit(solo ? 'Solo track' : 'Unsolo track');
}

/**
 * Track volume / pan as one undo entry each. Pass a `coalesceKey` only for a burst of
 * continuous input within one gesture (e.g. arrow keys on a slider); separate gestures
 * and resets must not share a key, or they would merge into one undo step.
 */
export function setTrackVolume(trackId, volume, { label = 'Track volume', coalesceKey = null } = {}) {
  const t = findTrack(trackId);
  if (!t) return;
  t.volume = Math.max(0, Math.min(1, volume));
  commit(label, { coalesceKey });
}

export function setTrackPan(trackId, pan, { label = 'Track pan', coalesceKey = null } = {}) {
  const t = findTrack(trackId);
  if (!t) return;
  t.pan = Math.max(-1, Math.min(1, pan));
  commit(label, { coalesceKey });
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export function setTrackColor(trackId, color) {
  const t = findTrack(trackId);
  if (!t || !HEX_COLOR.test(color) || t.color === color) return;
  t.color = color;
  commit('Track colour');
}

/** Set a track's height in px, or `null` for the default. One undo entry. */
export function setTrackHeight(trackId, height) {
  const t = findTrack(trackId);
  if (!t) return;
  const next = height == null ? undefined : clampTrackHeight(height);
  if (t.height === next) return;
  if (next === undefined) delete t.height;
  else t.height = next;
  commit(next === undefined ? 'Reset track height' : 'Track height');
}

/** Master volume; `coalesceKey` merges the input events of one slider gesture (see main.js). */
export function setMasterVolume(v, { coalesceKey = null } = {}) {
  doc.masterVolume = Math.max(0, Math.min(1, v));
  commit('Master volume', { coalesceKey });
}

export function setBpm(bpm) {
  doc.bpm = bpm;
  commit('Change BPM', { coalesceKey: 'bpm' });
}

export function setTimeSignature(ts) {
  doc.timeSignature = [ts[0], ts[1]];
  commit('Time signature');
}

export function setLoopRegion(region) {
  doc.loopRegion = region && region.end > region.start
    ? { start: Math.max(0, region.start), end: region.end }
    : null;
  commit(doc.loopRegion ? 'Set loop region' : 'Clear loop region');
}

export function addAutomationPoint(trackId, time, value) {
  const t = findTrack(trackId);
  if (!t) return -1;
  const idx = insertPoint(t.automation, time, value);
  commit('Add automation point');
  return idx;
}

export function deleteAutomationPoint(trackId, index) {
  const t = findTrack(trackId);
  if (!t || !deletePoint(t.automation, index)) return false;
  commit('Delete automation point');
  return true;
}

/** View-only toggle: not an undoable edit. */
export function toggleAutomationLane(trackId) {
  const t = findTrack(trackId);
  if (!t) return;
  t.automationVisible = !t.automationVisible;
  emit('change', { view: true });
}

// ── Take lanes (model/comp.js) ───────────────────────────────────────────────

/** Show or hide a track's take lanes (view state, not an undo step). */
export function setTakesVisible(trackId, on) {
  const t = findTrack(trackId);
  if (!t) return;
  t.takesVisible = !!on && (t.takes || []).length > 0;
  emit('change', { view: true });
}

export function findTake(trackId, takeId) {
  return findTrack(trackId)?.takes?.find(k => k.id === takeId) || null;
}

/**
 * Move clips off the main lane into a new take lane of their track (one lane per track
 * involved). The lanes show. One undo entry. Returns how many clips moved.
 */
export function moveClipsToTakeLane(clipIds) {
  const want = new Set(clipIds);
  let moved = 0;
  for (const t of doc.tracks) {
    const clips = t.clips.filter(c => want.has(c.id));
    if (!clips.length) continue;
    t.clips = t.clips.filter(c => !want.has(c.id));
    t.takes = t.takes || [];
    t.takes.push({ id: newId(), name: `Take ${t.takes.length + 1}`, clips: clips.map(c => ({ ...c, mute: false })) });
    t.takesVisible = true;
    moved += clips.length;
  }
  if (moved) commit(moved === 1 ? 'Move clip to a take lane' : `Move ${moved} clips to take lanes`);
  return moved;
}

/**
 * Add take lanes to a track from files: [{name, filename, startTime, duration, offset?, meta?}]
 * (e.g. variations generated into the loop region). Loads the audio first; the first take
 * can also be comped in over [start, end) in the same step. One undo entry.
 * Throws a StaleDocumentError after New/Load (`expectGeneration`) or when the track is gone.
 */
export async function addTakeLanes({ trackId, newTrackName = null, takes, compFirst = null, label = 'Add takes', expectGeneration = null }) {
  const checkStale = () => {
    if (activeLoad) throw new StaleDocumentError('A project is loading');
    if (expectGeneration !== null && expectGeneration !== generation) throw new StaleDocumentError('The project changed while generating');
    if (trackId && !findTrack(trackId)) throw new StaleDocumentError('The target track was deleted');
  };
  checkStale();
  const buffers = await Promise.all(takes.map(k => loadAudioBuffer(k.filename)));
  for (const k of takes) missingFiles.delete(k.filename);
  checkStale();
  finishGesture();
  const track = (trackId && findTrack(trackId)) || createTrack(newTrackName);
  track.takes = track.takes || [];
  const added = takes.map((k, i) => {
    const offset = Math.max(0, k.offset || 0);
    const available = Math.max(0.05, buffers[i].duration - offset);
    const clip = {
      id: newId(), trackId: track.id, filename: k.filename, startTime: Math.max(0, k.startTime), offset,
      duration: k.duration > 0 ? Math.min(k.duration, available) : available, loopCount: 1,
      meta: { ...(k.meta || {}) }, extra: {}, buffer: buffers[i], missing: false,
    };
    const take = { id: newId(), name: k.name || `Take ${track.takes.length + 1}`, clips: [clip] };
    track.takes.push(take);
    return take;
  });
  track.takesVisible = true;
  if (compFirst && added.length) applyComp(track, added[0].clips[0], compFirst.start, compFirst.end);
  commit(label);
  return { track, takes: added };
}

/**
 * Place a recording (an imported file) at `startTime`, `offset` seconds into the file: on the
 * track `trackId` (else a new track "Recording"), or as a new take lane of that track when
 * clips already play there. One undo entry. Returns {track, clip, take}.
 */
export async function placeRecording({ trackId = null, filename, startTime, offset = 0, duration, expectGeneration = null }) {
  if (expectGeneration !== null && expectGeneration !== generation) throw new StaleDocumentError('The project changed while recording');
  const buffer = await loadAudioBuffer(filename);
  missingFiles.delete(filename);
  if (expectGeneration !== null && expectGeneration !== generation) throw new StaleDocumentError('The project changed while recording');
  finishGesture();
  const track = (trackId && findTrack(trackId)) || createTrack('Recording');
  const end = startTime + duration;
  const clip = {
    id: newId(), trackId: track.id, filename, startTime, offset, duration: Math.min(duration, buffer.duration - offset),
    loopCount: 1, meta: { recorded: true }, extra: {}, buffer, missing: false,
  };
  const busy = track.clips.some(c => c.startTime < end && clipEnd(c) > startTime);
  let take = null;
  if (busy) {
    track.takes = track.takes || [];
    take = { id: newId(), name: `Take ${track.takes.length + 1}`, clips: [clip] };
    track.takes.push(take);
    track.takesVisible = true;
  } else {
    track.clips.push(clip);
  }
  commit(busy ? 'Record a take' : 'Record');
  return { track, clip, take };
}

/** Apply a comp plan to `track` (no commit). Returns the new main-lane clip or null. */
function applyComp(track, takeClip, start, end) {
  const plan = planComp(track.clips, takeClip, start, end);
  if (!plan) return null;
  const byId = new Map(track.clips.map(c => [c.id, c]));
  track.clips = track.clips.filter(c => !plan.remove.includes(c.id));
  for (const { id, fields } of plan.update) Object.assign(byId.get(id), fields);
  let placed = null;
  for (const { from, comp, ...fields } of plan.add) {
    const src = from === takeClip.id ? takeClip : byId.get(from);
    const clip = {
      ...fields, id: newId(), trackId: track.id, meta: structuredClone(src?.meta || {}), extra: structuredClone(src?.extra || {}),
      buffer: src?.buffer || null, missing: !!src?.missing, mute: false,
    };
    track.clips.push(clip);
    if (comp) placed = clip;
  }
  return placed;
}

/**
 * Comp: use the take clip over [start, end) (default: the whole take clip) on its track's
 * main lane, crossfaded in. One undo entry. Returns the placed clip or null.
 */
export function compTake(trackId, takeId, clipId, start = null, end = null) {
  const track = findTrack(trackId);
  const take = track && findTake(trackId, takeId);
  const clip = take?.clips.find(c => c.id === clipId);
  if (!clip) return null;
  finishGesture();
  const placed = applyComp(track, clip, start ?? clip.startTime, end ?? clipEnd(clip));
  if (placed) commit(`Comp ${take.name}`);
  return placed;
}

/** Delete a take lane. One undo entry. */
export function deleteTake(trackId, takeId) {
  const track = findTrack(trackId);
  if (!track?.takes) return false;
  const i = track.takes.findIndex(k => k.id === takeId);
  if (i < 0) return false;
  const [take] = track.takes.splice(i, 1);
  if (!track.takes.length) track.takesVisible = false;
  commit(`Delete ${take.name}`);
  return true;
}

// ── Section markers ──────────────────────────────────────────────────────────
export function findMarker(id) { return doc.markers.find(m => m.id === id) || null; }

/** Re-sort after a live marker drag (call before committing). */
export function sortMarkersInPlace() {
  doc.markers = sortMarkers(doc.markers);
}

const markerName = (name) => String(name || '').trim().slice(0, MAX_MARKER_NAME) || 'Marker';

/** Add a section marker at timeline time `time`. One undo entry. */
export function addMarker(time, name, color = null) {
  const marker = {
    id: newId(),
    time: Math.max(0, time),
    name: markerName(name),
    color: color || MARKER_COLORS[doc.markers.length % MARKER_COLORS.length],
  };
  doc.markers = sortMarkers([...doc.markers, marker]);
  commit('Add marker');
  return marker;
}

export function renameMarker(id, name) {
  const m = findMarker(id);
  if (!m || !String(name || '').trim()) return;
  m.name = markerName(name);
  commit('Rename marker');
}

export function setMarkerColor(id, color) {
  const m = findMarker(id);
  if (!m || !/^#[0-9a-f]{6}$/i.test(color)) return;
  m.color = color;
  commit('Marker color');
}

/** Set or clear a section's prompt (Generate Section Takes). One undo entry. */
export function setMarkerPrompt(id, prompt) {
  const m = findMarker(id);
  if (!m) return;
  const text = String(prompt || '').trim().slice(0, MAX_SECTION_PROMPT);
  if ((m.prompt || '') === text) return;
  if (text) m.prompt = text; else delete m.prompt;
  commit(text ? 'Section prompt' : 'Clear section prompt');
}

export function deleteMarker(id) {
  const before = doc.markers.length;
  doc.markers = doc.markers.filter(m => m.id !== id);
  if (doc.markers.length !== before) commit('Delete marker');
}

/**
 * Duplicate the section that starts at marker `id` (model/markers.js planDuplicateSection):
 * its clips, markers and automation points are copied right after it; later clips, markers,
 * automation and a loop region that starts after it shift right by the section length.
 * One undo entry. Returns { copies, plan } or null.
 */
export function duplicateSection(id) {
  const marker = findMarker(id);
  if (!marker) return null;
  const minLength = barDuration(doc.bpm, doc.timeSignature);
  const plan = planDuplicateSection(doc.tracks, doc.markers, id, contentEnd(doc.tracks), minLength);
  if (!plan || !(plan.length > 0)) return null;
  const sources = plan.copyClipIds.map(cid => ({ clip: findClip(cid), track: trackOfClip(cid) }));
  const shift = new Set(plan.shiftClipIds);
  for (const t of doc.tracks) for (const c of t.clips) if (shift.has(c.id)) c.startTime += plan.length;
  const copies = sources.map(({ clip, track }) => {
    const copy = copyOfClip(clip, clip.startTime + plan.length);
    track.clips.push(copy);
    return copy;
  });
  const shiftMarkers = new Set(plan.shiftMarkerIds);
  for (const m of doc.markers) if (shiftMarkers.has(m.id)) m.time += plan.length;
  doc.markers = sortMarkers([...doc.markers, ...plan.copyMarkers.map(m => ({ id: newId(), ...m }))]);
  for (const t of doc.tracks) {
    if (t.automation && t.automation.length) t.automation = duplicateSectionAutomation(t.automation, plan);
  }
  doc.loopRegion = shiftLoopRegion(doc.loopRegion, plan);
  commit(`Duplicate section "${marker.name}"`);
  return { copies, plan };
}
