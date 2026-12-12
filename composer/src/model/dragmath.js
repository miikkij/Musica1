/**
 * The math behind timeline drags, without DOM or pixels: the engine converts the pointer to
 * timeline seconds and applies what these return. Covered by test/dragmath.test.js.
 */
import { loopCountForLength } from './loop.js';

/** Shortest loop region a drag may leave (seconds). */
export const MIN_LOOP_REGION = 0.05;

/**
 * Loop region after dragging one of its edges to time `t` (already snapped).
 * Dragging an edge past the other one swaps them; a region shorter than MIN_LOOP_REGION
 * keeps `current` (the region before this move).
 * @param {{start: number, end: number}} before region when the drag started
 * @param {'start'|'end'} edge
 * @param {number} t
 * @param {{start: number, end: number}|null} current
 */
export function loopRegionAfterEdgeDrag(before, edge, t, current) {
  const r = { ...before, [edge]: t };
  if (r.end - r.start >= MIN_LOOP_REGION) return r;
  if (edge === 'start' && t > r.end) return { start: r.end, end: t };
  if (edge === 'end' && t < r.start) return { start: t, end: r.start };
  return current;
}

/**
 * Fade length when its handle is at timeline time `t`: from the clip start (fade in) or back
 * from the clip end (fade out), never negative and never overlapping the other fade.
 * @param {{startTime: number, fadeIn?: number, fadeOut?: number}} clip
 * @param {number} clipEndTime
 * @param {'in'|'out'} which
 * @param {number} t
 */
export function fadeLengthAt(clip, clipEndTime, which, t) {
  const len = clipEndTime - clip.startTime;
  const other = which === 'in' ? clip.fadeOut || 0 : clip.fadeIn || 0;
  const raw = which === 'in' ? t - clip.startTime : clipEndTime - t;
  return Math.max(0, Math.min(len - other, raw));
}

/**
 * Loop count while dragging a clip's right edge: the new end is the original end moved by
 * `deltaSeconds`, then snapped by `snap`; a move under the click threshold keeps the count.
 * @param {{startTime: number, duration: number}} clip
 * @param {number} originalLoopCount
 * @param {number} deltaSeconds pointer movement since the drag started
 * @param {boolean} moved false while the pointer is still within the click threshold
 * @param {(t: number) => number} snap
 */
export function loopCountAfterDrag(clip, originalLoopCount, deltaSeconds, moved, snap) {
  if (!moved) return originalLoopCount;
  const rawEnd = clip.startTime + clip.duration * originalLoopCount + deltaSeconds;
  return loopCountForLength(snap(rawEnd) - clip.startTime, clip.duration);
}
