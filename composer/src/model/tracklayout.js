/**
 * Vertical track layout: where each track starts, and which track is at a given y.
 * Pure (no DOM): the engine rebuilds it once per document change instead of summing the
 * heights of all earlier tracks on every lookup (that was O(tracks²) per redraw).
 */

/**
 * @param {Array} tracks
 * @param {(track) => number} heightOf full height of a track (base + automation lane)
 * @param {number} gap space between tracks
 * @returns {{tops: Float64Array, heights: Float64Array, gap: number}} tops has tracks.length + 1
 *   entries; the last one is where a new track would start.
 */
export function buildTrackLayout(tracks, heightOf, gap) {
  const n = tracks.length;
  const tops = new Float64Array(n + 1);
  const heights = new Float64Array(n);
  let y = 0;
  for (let i = 0; i < n; i++) {
    tops[i] = y;
    heights[i] = heightOf(tracks[i]);
    y += heights[i] + gap;
  }
  tops[n] = y;
  return { tops, heights, gap };
}

/** Top of track `index` in content coordinates (index = length: below the last track). */
export function trackTop(layout, index) {
  const i = Math.max(0, Math.min(layout.tops.length - 1, index));
  return layout.tops[i];
}

/**
 * Track under content y (0 = top of the first track).
 * @returns {{index: number, relY: number, inTrack: boolean}} index = tracks.length below the
 *   last track; inTrack is false in the gap after a track or below all of them.
 */
export function trackIndexAt(layout, y) {
  const n = layout.heights.length;
  if (n === 0 || y >= layout.tops[n]) return { index: n, relY: 0, inTrack: false };
  if (y < 0) return { index: 0, relY: y, inTrack: false };
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {               // last track whose top <= y
    const mid = (lo + hi + 1) >> 1;
    if (layout.tops[mid] <= y) lo = mid; else hi = mid - 1;
  }
  const relY = y - layout.tops[lo];
  return { index: lo, relY, inTrack: relY < layout.heights[lo] };
}
