/**
 * Take lanes and comping. Pure planning, no DOM (store.js applies the plans).
 *
 * A track's takes live in `track.takes` ([{id, name, clips}]), outside `track.clips`, so
 * playback, export and every clip tool only ever see the main lane. Comping copies part
 * of a take onto the main lane: the main-lane clips are cut out over the range and the
 * take's piece goes in, overlapping its neighbours by `xfade` seconds so the automatic
 * equal-power crossfade (model/fades.js crossfadeEdges) joins them.
 */
import { clipEnd } from './loop.js';
import { splitClipFields } from './clipedit.js';

/** Crossfade length at comp seams (seconds). */
export const COMP_XFADE = 0.02;
/** Fade on a comp edge with nothing next to it (seconds), so it never clicks. */
export const COMP_EDGE_FADE = 0.01;
/** Shortest comp range (seconds). */
export const MIN_COMP = 0.05;

const EPS = 1e-6;

/** The part of `clip` between timeline times a and b (a < b inside the clip), as clip fields. */
export function clipPiece(clip, a, b) {
  let piece = { ...clip };
  if (a > clip.startTime + EPS) {
    const parts = splitClipFields(piece, a, { minLength: EPS });
    if (!parts) return null;
    piece = { ...piece, ...parts.right };
  }
  if (b < clipEnd(piece) - EPS) {
    const parts = splitClipFields(piece, b, { minLength: EPS });
    if (!parts) return null;
    piece = { ...piece, ...parts.left };
  }
  return piece;
}

/**
 * Plan a comp: use `takeClip` between timeline times start and end on the main lane.
 * @param {object[]} mainClips the track's main-lane clips
 * @returns {{range: {start:number, end:number}, remove: string[], update: Array<{id:string, fields:object}>,
 *   add: object[]} | null} null when the range doesn't overlap the take by MIN_COMP
 */
export function planComp(mainClips, takeClip, start, end, { xfade = COMP_XFADE } = {}) {
  const s = Math.max(start, takeClip.startTime);
  const e = Math.min(end, clipEnd(takeClip));
  if (!(e - s >= MIN_COMP)) return null;
  const half = Math.min(xfade / 2, (e - s) / 4);
  const cutA = s + half; // the main lane keeps audio up to here (overlap into the piece)
  const cutB = e - half; // and again from here
  const remove = [];
  const update = [];
  const add = [];
  const kept = []; // [start, end] of what stays on the main lane
  for (const c of mainClips) {
    const cs = c.startTime;
    const ce = clipEnd(c);
    if (ce <= cutA + EPS || cs >= cutB - EPS) {
      kept.push([cs, ce]); // untouched
      continue;
    }
    const keepLeft = cs < cutA - EPS ? clipPiece(c, cs, cutA) : null;
    const keepRight = ce > cutB + EPS ? clipPiece(c, cutB, ce) : null;
    if (keepLeft) kept.push([cs, cutA]);
    if (keepRight) kept.push([cutB, ce]);
    if (keepLeft && keepRight) {
      update.push({ id: c.id, fields: stripId(keepLeft) });
      add.push({ ...stripId(keepRight), from: c.id });
    } else if (keepLeft || keepRight) {
      update.push({ id: c.id, fields: stripId(keepLeft || keepRight) });
    } else {
      remove.push(c.id);
    }
  }
  // Audio right before / after the range: the piece overlaps it and they crossfade.
  const leftNeighbour = kept.some(([a, b]) => a < s - EPS && b > s - half + EPS);
  const rightNeighbour = kept.some(([a, b]) => b > e + EPS && a < e + half - EPS);
  // The take's piece reaches half a crossfade past the range on each side (where it can).
  const pa = leftNeighbour ? Math.max(takeClip.startTime, s - half) : s;
  const pb = rightNeighbour ? Math.min(clipEnd(takeClip), e + half) : e;
  const piece = clipPiece(takeClip, pa, pb);
  if (!piece) return null;
  const fields = stripId(piece);
  // Edges with nothing next to them get a short fade; overlapped ones crossfade by themselves.
  if (!leftNeighbour) Object.assign(fields, { fadeIn: Math.max(fields.fadeIn || 0, COMP_EDGE_FADE), fadeInFrom: 0, fadeInTo: 1 });
  if (!rightNeighbour) Object.assign(fields, { fadeOut: Math.max(fields.fadeOut || 0, COMP_EDGE_FADE), fadeOutFrom: 1, fadeOutTo: 0 });
  add.push({ ...fields, from: takeClip.id, comp: true });
  return { range: { start: s, end: e }, remove, update, add };
}

function stripId(c) {
  const { id: _id, trackId: _t, buffer: _b, missing: _m, ...rest } = c;
  return rest;
}
