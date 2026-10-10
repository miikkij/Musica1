/**
 * Clip loop math. A clip plays `duration` seconds of its source starting at `offset`,
 * repeated `loopCount` times (fractional counts allowed: the last pass is cut short).
 * An optional `phase` starts the first pass mid-segment (see clipedit.js).
 * Pure functions, no DOM or audio dependencies.
 */

export const MIN_CLIP_LENGTH = 0.5;

/** Total length of a clip on the timeline (seconds). */
export function clipLength(clip) {
  return clip.duration * clip.loopCount;
}

/** Timeline time where the clip ends. */
export function clipEnd(clip) {
  return clip.startTime + clipLength(clip);
}

/** Loop count that makes a clip `length` seconds long (never shorter than MIN_CLIP_LENGTH). */
export function loopCountForLength(length, duration, minLength = MIN_CLIP_LENGTH) {
  if (!(duration > 0)) return 1;
  return Math.max(minLength, length) / duration;
}

/** Loop count after dragging the right edge by `deltaSeconds`. */
export function resizeLoopCount(clip, originalLoopCount, deltaSeconds) {
  return loopCountForLength(clip.duration * originalLoopCount + deltaSeconds, clip.duration);
}

/** Whether timeline time `t` falls inside the clip. */
export function clipContains(clip, t) {
  return t >= clip.startTime && t <= clipEnd(clip);
}

/** Latest clip end across tracks (0 when empty). */
export function contentEnd(tracks) {
  let end = 0;
  for (const track of tracks) {
    for (const clip of track.clips) {
      const e = clipEnd(clip);
      if (e > end) end = e;
    }
  }
  return end;
}

/**
 * Loop passes of a clip that need scheduling in the window [t0, t1).
 *
 * A pass starting inside the window is returned whole. When `fromStart` is true
 * (first window after play, seek or loop wrap), a pass already sounding at t0 is
 * returned too, starting at t0 with a matching buffer offset. Passes are cut at
 * `limit` (the loop region end), so nothing plays past the wrap point. With a
 * `phase` (see clipedit.js) the first pass starts mid-segment.
 *
 * Loop-wrap edges are flagged for a playback de-click ramp: `wrapOut` on a pass cut at
 * `limit` before the clip's own end, `wrapIn` on a pass resumed mid-way at t0 in the first
 * window after a wrap (`wrapped`).
 *
 * @returns {Array<{time:number, bufferOffset:number, length:number, wrapIn?:true, wrapOut?:true}>}
 */
export function passesInWindow(clip, t0, t1, { fromStart = false, limit = Infinity, wrapped = false } = {}) {
  const out = [];
  const dur = clip.duration;
  if (!(dur > 0) || !(clip.loopCount > 0)) return out;
  const end = Math.min(clipEnd(clip), limit);
  const phase = clip.phase || 0;
  const base = clip.startTime - phase; // where pass 0 would start without the phase
  const passes = Math.ceil((phase + clipLength(clip)) / dur - 1e-9);
  const offset = clip.offset || 0;
  for (let i = 0; i < passes; i++) {
    const nominal = base + i * dur;
    const passStart = Math.max(nominal, clip.startTime);
    if (passStart >= t1 || passStart >= end) break;
    const passEnd = Math.min(nominal + dur, end);
    if (passEnd <= t0) continue;
    const cut = limit < clipEnd(clip) - 1e-9 && passEnd >= limit - 1e-9 && nominal + dur > limit + 1e-9;
    let pass = null;
    if (passStart >= t0) {
      pass = { time: passStart, bufferOffset: offset + (passStart - nominal), length: passEnd - passStart };
    } else if (fromStart) {
      pass = { time: t0, bufferOffset: offset + (t0 - nominal), length: passEnd - t0 };
      if (wrapped) pass.wrapIn = true;
    }
    if (!pass) continue;
    if (cut) pass.wrapOut = true;
    out.push(pass);
  }
  return out;
}
