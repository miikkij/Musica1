/**
 * Timeline view math: zoom limits, zoom-to-fit and follow-playhead paging.
 * Pure module: no DOM, no audio.
 */

export const MIN_PPS = 10;
export const MAX_PPS = 400;
const EMPTY_SECONDS = 4;
const RIGHT_MARGIN = 0.03; // page when the playhead is this close to the right edge
const LEAD_IN = 0.1;       // after paging, the playhead sits this far from the left

export function clampZoom(pps) {
  return Math.max(MIN_PPS, Math.min(MAX_PPS, pps));
}

/** Pixels per second that show `contentEnd` seconds in `viewWidth` px. */
export function fitZoom(contentEnd, viewWidth) {
  const seconds = contentEnd > 0 ? contentEnd : EMPTY_SECONDS;
  return clampZoom(viewWidth / seconds);
}

/**
 * New horizontal scroll (px) so the playhead stays in view while playing, or null when
 * no scroll is needed. Pages: the playhead lands LEAD_IN of the width from the left.
 */
export function followScrollX({ playhead, pixelsPerSecond, viewWidth, scrollX }) {
  const x = playhead * pixelsPerSecond - scrollX;
  if (x >= 0 && x <= viewWidth * (1 - RIGHT_MARGIN)) return null;
  return Math.max(0, playhead * pixelsPerSecond - viewWidth * LEAD_IN);
}
