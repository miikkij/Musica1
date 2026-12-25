/**
 * Timeline AI actions (pure): what audio each action sends as context and where
 * the generated result goes on the timeline. No DOM, audio or network.
 *
 * Sources follow the backend generator contract: {project, start, end} renders that
 * range of a (mini) project with the contract-2 gain law, so trimmed, offset and
 * looped clips are sent exactly as they sound.
 */
import { clipEnd } from './loop.js';
import { fadeProgressFields } from './fades.js';
import { barsToSeconds } from './timebase.js';
import { sourcePositionAt } from './clipedit.js';

/** Timeline AI actions: menu action id -> generator capability. */
export const ACTIONS = {
  'ai-repaint': 'repaint',
  'ai-extend': 'extend',
  'ai-add-part': 'add_part',
  'ai-extract': 'extract_stem',
  'ai-song': 'song',
  'ai-retake': 'retake',
  'ai-edit-part': 'edit_part',
  'ai-cover': 'cover',
};

function clipSpec(clip, { keepMute = false } = {}) {
  return {
    filename: clip.filename,
    startTime: clip.startTime,
    offset: clip.offset || 0,
    duration: clip.duration,
    loopCount: clip.loopCount || 1,
    ...(clip.phase > 0 ? { phase: clip.phase } : {}),
    ...(clip.fadeIn > 0 ? { fadeIn: clip.fadeIn } : {}),
    ...(clip.fadeOut > 0 ? { fadeOut: clip.fadeOut } : {}),
    ...fadeProgressFields(clip),
    ...(clip.gain ? { gain: clip.gain } : {}), // clip gain: the source is sent as heard
    ...(keepMute && clip.mute ? { mute: true } : {}),
  };
}

/** One clip at unity gain, exactly as placed (offset, loops), from its start to its end. */
export function clipSource(clip) {
  return {
    project: { masterVolume: 1, tracks: [{ volume: 1, pan: 0, mute: false, solo: false, automation: [], clips: [clipSpec(clip)] }] },
    start: clip.startTime,
    end: clipEnd(clip),
  };
}

/** The audible arrangement (mute/solo/volume/pan/automation, master) between start and end. */
export function mixSource(doc, start, end) {
  return {
    project: {
      masterVolume: doc.masterVolume ?? 1,
      tracks: doc.tracks.filter((t) => !t.reference).map((t) => ({
        ...(t.eq ? { eq: t.eq } : {}),
        ...(t.reverb ? { reverb: t.reverb } : {}),
        volume: t.volume,
        pan: t.pan || 0,
        mute: !!t.mute,
        solo: !!t.solo,
        automation: (t.automation || []).map((p) => ({ time: p.time, value: p.value })),
        clips: t.clips.filter((c) => !c.missing).map((c) => clipSpec(c, { keepMute: true })),
      })),
    },
    start,
    end,
  };
}

// ── Bounce sources (POST /api/bounce) ────────────────────────────────────────

/**
 * One track as heard (its volume, pan, automation, clip mutes; no master, no solo of
 * others) from its first clip's start to its last clip's end, or null without clips.
 */
export function trackSource(track) {
  const clips = (track.clips || []).filter((c) => !c.missing && !c.mute);
  if (!clips.length) return null;
  const start = Math.min(...clips.map((c) => c.startTime));
  const end = Math.max(...clips.map(clipEnd));
  return {
    project: {
      masterVolume: 1,
      tracks: [{
        volume: track.volume ?? 1, pan: track.pan || 0, mute: false, solo: false,
        ...(track.eq ? { eq: track.eq } : {}), ...(track.reverb ? { reverb: track.reverb } : {}),
        automation: (track.automation || []).map((p) => ({ time: p.time, value: p.value })),
        clips: clips.map((c) => clipSpec(c)),
      }],
    },
    start,
    end,
  };
}

/**
 * The selected clips at unity track gain (each keeps its fades and clip gain; clips of
 * one track stay on one track, so overlaps crossfade as they do now), over their span.
 */
export function clipsSource(clips) {
  const live = clips.filter((c) => !c.missing && !c.mute);
  if (!live.length) return null;
  const byTrack = new Map();
  for (const c of live) {
    if (!byTrack.has(c.trackId)) byTrack.set(c.trackId, []);
    byTrack.get(c.trackId).push(clipSpec(c));
  }
  return {
    project: {
      masterVolume: 1,
      tracks: [...byTrack.values()].map((list) => ({ volume: 1, pan: 0, mute: false, solo: false, automation: [], clips: list })),
    },
    start: Math.min(...live.map((c) => c.startTime)),
    end: Math.max(...live.map(clipEnd)),
  };
}

/** A file-system friendly name for a bounce: "<what> bounce" (letters, digits, spaces). */
export function bounceName(label) {
  const base = String(label || '').replace(/[^\w\- ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return `${base || 'Mix'} bounce`;
}

/** Part of `region` that overlaps the clip, or null (needs at least `minLength` s). */
export function regionInClip(clip, region, minLength = 0.5) {
  if (!region) return null;
  const start = Math.max(region.start, clip.startTime);
  const end = Math.min(region.end, clipEnd(clip));
  return end - start >= minLength ? { start, end } : null;
}

/**
 * Regenerate `region` of `clip`. The backend repaints that window inside the clip's
 * own render and returns the whole render; only the region is placed, on a new track.
 */
export function repaintPlan(clip, region) {
  const source = clipSource(clip);
  const regionStart = region.start - clip.startTime;
  const regionEnd = region.end - clip.startTime;
  return {
    params: { source, region_start: round3(regionStart), region_end: round3(regionEnd) },
    place: { startTime: region.start, offset: regionStart, duration: region.end - region.start },
  };
}

/** Continue `clip` by `bars` bars; the result is the clip plus the new part, which is appended. */
export function extendPlan(clip, bars, bpm, timeSignature) {
  const seconds = barsToSeconds(bars, bpm, timeSignature);
  const source = clipSource(clip);
  const length = source.end - source.start;
  return {
    params: { source, extend_seconds: round3(seconds) },
    place: { startTime: source.end, offset: length, duration: seconds },
  };
}

/** New instrument over `region` of the mix, placed at the region start. */
export function addPartPlan(doc, region) {
  return {
    params: { source: mixSource(doc, region.start, region.end) },
    place: { startTime: region.start, offset: 0, duration: region.end - region.start },
  };
}

/** Isolate one instrument from a clip (as placed), aligned under the clip. */
export function extractPlan(clip) {
  const source = clipSource(clip);
  return {
    params: { source },
    place: { startTime: clip.startTime, offset: 0, duration: source.end - source.start },
  };
}

/**
 * Rewrite a song ACE Music Flash made, from the playhead on: ACE Music keeps the song up
 * to that point (its own session, `meta.aceMusicSession`) and writes the rest again. The
 * new take is placed like the clip, on a new track, and the clip is muted for A/B.
 * @returns {{params, place, keep}|{error: string}}
 */
export function retakePlan(clip, playhead) {
  const session = clip?.meta?.aceMusicSession;
  if (!session) return { error: 'Only songs ACE Music Flash made can be rewritten from a point' };
  const at = sourcePositionAt(clip, playhead);
  if (at === null) return { error: 'Put the playhead inside the clip, where the rewrite should start' };
  const songEnd = (clip.offset || 0) + clip.duration;
  if (at < 1 || at > songEnd - 1) return { error: 'Put the playhead at least 1 s from the start and end of the song' };
  return {
    keep: at,
    params: { source_session: session, keep_seconds: round3(at) },
    place: { startTime: clip.startTime, offset: clip.offset || 0, duration: clip.duration },
  };
}

/** Shortest part that can be edited, and the music a new part needs before it (s). */
export const MIN_EDIT_PART = 0.5;

/**
 * What "Edit Part of Song" can work on: the part of a Flash song under the drawn region
 * (rewrite, cut out) and the playhead inside it (insert), in seconds of the song's file.
 * @returns {{session, part: {start, end}|null, insertAt: number|null, partError, insertError}|{error: string}}
 */
export function editTargets(clip, region, playhead) {
  const session = clip?.meta?.aceMusicSession;
  if (!session) return { error: 'Only songs ACE Music Flash made can be edited in part' };
  let part = null;
  let partError = 'Draw a region over the part first (Select mode, key 3)';
  const range = regionInClip(clip, region, MIN_EDIT_PART);
  if (range) {
    const start = sourcePositionAt(clip, range.start);
    const end = start + (range.end - range.start);
    if (start === null || end > (clip.offset || 0) + clip.duration + 1e-6) partError = 'Draw the region inside one pass of the looped clip';
    else { part = { start: round3(start), end: round3(end) }; partError = ''; }
  }
  const at = sourcePositionAt(clip, playhead);
  const insertAt = at !== null && at >= MIN_EDIT_PART ? round3(at) : null;
  const insertError = insertAt === null ? 'Put the playhead inside the clip, where the new music should start' : '';
  if (!part && insertAt === null) return { error: `${partError}, or put the playhead inside the clip to insert music` };
  return { session, part, insertAt, partError, insertError };
}

/**
 * The request for one edit: `op` is 'rewrite' (the part again, `length` s long), 'cut' or
 * 'insert' (`length` s of new music at the playhead). Everything outside stays the
 * original's audio. The new song is placed like the clip, longer or shorter by the change.
 * @returns {{params, place, change: number}|{error: string}}
 */
export function editPartPlan(clip, targets, { op, length }) {
  const range = op === 'insert' ? { start: targets.insertAt, end: targets.insertAt } : targets.part;
  if (!range || range.start === null) return { error: op === 'insert' ? targets.insertError : targets.partError };
  const old = range.end - range.start;
  const fresh = op === 'cut' ? 0 : Number(length);
  if (op !== 'cut') {
    if (!(fresh >= MIN_EDIT_PART && fresh <= 300)) return { error: `The new part must be ${MIN_EDIT_PART} to 300 seconds long` };
    if (range.start < MIN_EDIT_PART) return { error: 'New music needs some of the song before it: start the region later (only cutting out works from the beginning)' };
  }
  const change = round3(fresh - old);
  const duration = clip.duration + change;
  if (duration < MIN_EDIT_PART) return { error: 'Nothing of the clip would be left' };
  return {
    params: {
      source_session: targets.session, part_start: range.start, part_end: range.end,
      ...(op === 'rewrite' && Math.abs(change) < 0.0005 ? {} : { part_length: round3(fresh) }),
    },
    place: { startTime: clip.startTime, offset: clip.offset || 0, duration },
    change,
  };
}

/**
 * A cover: a new song that follows a clip's score (melody, chords, tempo, key, form) in
 * another style, made from the clip's whole file. Placed at the clip's start on a new
 * track, the clip muted for A/B. The backend reads the score next to the file
 * (<stem>.abc, a Flash song); with `coverAny` (the generator reports SheetSage2 set up)
 * any clip works: it transcribes the file first.
 * @param {object} clip
 * @param {{coverAny?: boolean}} [opts]
 * @returns {{params, place, transcribe: boolean}|{error: string}}
 */
export function coverPlan(clip, { coverAny = false } = {}) {
  const meta = clip?.meta || {};
  const ownScore = Boolean(meta.score || meta.aceMusicSession);
  if (!clip?.filename) return { error: 'No clip' };
  if (!ownScore && !coverAny) {
    return { error: 'Covers follow a score: only Flash songs (made with Score first), '
      + 'or any clip once SheetSage2 is set up in ACE Music (README: Covers of any clip)' };
  }
  return {
    params: { source_clip: clip.filename, ...(meta.aceMusicSession ? { source_session: meta.aceMusicSession } : {}) },
    place: { startTime: clip.startTime, offset: 0 },
    transcribe: !meta.score,
  };
}

/** Project values every action sends (generators ignore what they don't use). */
export function projectParams(project) {
  const ts = project.timeSignature || [4, 4];
  return {
    bpm: Math.round(project.bpm),
    ...(project.keyNote ? { key: `${project.keyNote} ${project.keyScale || 'minor'}` } : {}),
    time_signature: `${ts[0]}/${ts[1]}`,
  };
}

/** Menu state for each action: enabled when an available generator has the capability. */
export function actionStates(generators) {
  const states = {};
  for (const [action, cap] of Object.entries(ACTIONS)) {
    const capable = (generators || []).filter((g) => g.capabilities?.includes(cap));
    const ready = capable.find((g) => g.available);
    states[action] = ready
      ? { enabled: true, generator: ready, title: `Uses ${ready.name}` }
      : {
        enabled: false,
        generator: null,
        title: capable.length
          ? capable.map((g) => `${g.name}: ${g.reason || 'unavailable'}`).join('\n')
          : 'No generator supports this. Install ACE Music or ACE-Step (README: Generators).',
      };
  }
  return states;
}

function round3(x) {
  return Math.round(x * 1000) / 1000;
}
