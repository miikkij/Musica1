/**
 * Clip editing math: trim the start, split, and where in its source a clip is at a time.
 *
 * Clip semantics (see loop.js): a clip loops the source segment [offset, offset+duration)
 * and lasts duration × loopCount seconds on the timeline. `phase` (seconds, 0 ≤ phase <
 * duration, default 0) is where in that segment the first pass starts, so a looped clip
 * can begin mid-loop: the source position heard at timeline time t is
 *   offset + ((phase + t - startTime) mod duration).
 * Trimming the start of a looped clip or splitting it keeps every sample in place by
 * moving the phase; single-pass clips move `offset` instead (so their segment shrinks).
 * Pure functions, no DOM or audio. Functions return new field sets; callers assign them.
 */
import { clipLength, clipEnd } from './loop.js';
import { splitFadeFields } from './fades.js';

/** Shortest clip a left-edge trim can leave (seconds). */
export const MIN_TRIM_LENGTH = 0.05;
const EPS = 1e-9;

const mod = (a, n) => ((a % n) + n) % n;

/** True when the clip wraps around its loop segment at least once (or starts mid-loop). */
export function isLooped(clip) {
  return (clip.phase || 0) > EPS || clip.loopCount > 1 + 1e-9;
}

/**
 * Source position (seconds into the file) heard at timeline time `t`, or null outside
 * the clip. Playback (passesInWindow) and export (_clip_samples) follow this mapping.
 */
export function sourcePositionAt(clip, t) {
  const rel = t - clip.startTime;
  if (!(clip.duration > 0) || rel < 0 || rel >= clipLength(clip)) return null;
  return (clip.offset || 0) + mod((clip.phase || 0) + rel, clip.duration);
}

/**
 * Canonical placement fields: phase in [0, duration), and a phased clip that never wraps
 * becomes a plain single-pass clip (offset moved by the phase). Same sound either way.
 * @returns {{startTime, offset, duration, loopCount, phase}}
 */
export function normalizePlacement({ startTime, offset = 0, duration, loopCount, phase = 0 }) {
  const out = { startTime, offset, duration, loopCount, phase: 0 };
  if (!(duration > 0)) return out;
  let p = mod(phase, duration);
  if (duration - p < 1e-7) p = 0; // float noise at the wrap point
  const length = duration * loopCount;
  if (p > EPS && p + length <= duration + 1e-7) {
    out.offset = offset + p;
    out.duration = duration - p;
    out.loopCount = length / out.duration;
    return out;
  }
  out.phase = p > EPS ? p : 0;
  return out;
}

/**
 * Fields after dragging the clip's left edge to `newStart` (its end stays put, the audio
 * doesn't move). Clamped to timeline 0, to `minLength` before the end, and, for a
 * single-pass clip, to the start of its source file (offset 0). A looped clip can also
 * be extended to the left: it gains passes before its start.
 * @returns {{startTime, offset, duration, loopCount, phase}}
 */
export function trimStartFields(clip, newStart, { minLength = MIN_TRIM_LENGTH } = {}) {
  const end = clipEnd(clip);
  const offset = clip.offset || 0;
  const dur = clip.duration;
  let start = Math.max(0, Math.min(newStart, end - minLength));
  if (!(dur > 0)) return { startTime: clip.startTime, offset, duration: dur, loopCount: clip.loopCount, phase: clip.phase || 0 };
  if (!isLooped(clip)) {
    start = Math.max(start, clip.startTime - offset); // can't reach before the file start
    const d = start - clip.startTime;
    const duration = dur - d;
    return normalizePlacement({ startTime: start, offset: offset + d, duration, loopCount: (end - start) / duration, phase: 0 });
  }
  const d = start - clip.startTime;
  return normalizePlacement({
    startTime: start, offset, duration: dur, loopCount: (end - start) / dur, phase: (clip.phase || 0) + d,
  });
}

/** Shortest piece a split may leave on either side (seconds). */
export const MIN_SPLIT_LENGTH = 0.01;

/** Whether `t` is far enough inside the clip to split it there. */
export function canSplitAt(clip, t, minLength = MIN_SPLIT_LENGTH) {
  return clip.duration > 0 && t - clip.startTime >= minLength && clipEnd(clip) - t >= minLength;
}

/**
 * Split a clip at timeline time `t`. Returns the fields of the left and right halves
 * (placement + fades), or null when `t` isn't inside the clip. Played one after the other,
 * the halves map every sample to the same source position as the original
 * (sourcePositionAt). Fades are split as curves (model/fades.js splitFadeFields): a cut
 * inside a fade leaves the first part of the curve on the left half and the rest on the
 * right (partial-fade progress fields), and the halves meet at a seamless seam (no
 * de-click), so the split is transparent. `declickIn` / `declickOut` are the clip's own
 * seams (seamEdges) so a scaled envelope is split as heard.
 * @returns {{left: object, right: object} | null}
 */
export function splitClipFields(clip, t, { minLength = MIN_SPLIT_LENGTH, declickIn = true, declickOut = true } = {}) {
  if (!canSplitAt(clip, t, minLength)) return null;
  const start = clip.startTime;
  const end = clipEnd(clip);
  const d = t - start;
  const dur = clip.duration;
  const offset = clip.offset || 0;
  const phase = clip.phase || 0;
  let left;
  let right;
  if (!isLooped(clip)) {
    // Single pass: each half gets its own part of the segment.
    left = normalizePlacement({ startTime: start, offset, duration: d, loopCount: 1, phase: 0 });
    right = normalizePlacement({ startTime: t, offset: offset + d, duration: dur - d, loopCount: (end - t) / (dur - d), phase: 0 });
  } else {
    // Looped: both halves keep the loop segment; the right one starts mid-loop.
    left = normalizePlacement({ startTime: start, offset, duration: dur, loopCount: d / dur, phase });
    right = normalizePlacement({ startTime: t, offset, duration: dur, loopCount: (end - t) / dur, phase: phase + d });
  }
  const fades = splitFadeFields(clip, d, { declickIn, declickOut });
  return { left: { ...left, ...fades.left }, right: { ...right, ...fades.right } };
}
