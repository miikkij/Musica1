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
