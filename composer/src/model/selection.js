/**
 * Multi-clip selection helpers: group moves, rubber-band hits, duplicate placement.
 * Selection itself is view state (engine.js), never part of the document or history.
 * Pure functions, no DOM or audio.
 */
import { clipEnd } from './loop.js';

/**
 * Deltas for dragging a group of clips. The group's leftmost clip is snapped (so a
 * single clip snaps its own start, as before) and the group never goes before 0.
 * A track change applies only when every clip's target track exists; otherwise the
 * last valid track delta is kept.
 * @param {Array<{startTime:number, trackIndex:number}>} items  positions at drag start
 * @returns {{timeDelta:number, trackDelta:number}}
 */
export function planGroupMove(items, { rawTimeDelta = 0, rawTrackDelta = 0, trackCount, snap = (t) => Math.max(0, t), lastTrackDelta = 0 }) {
  if (!items.length) return { timeDelta: 0, trackDelta: 0 };
  const left = Math.min(...items.map(i => i.startTime));
  const newLeft = Math.max(0, snap(left + rawTimeDelta));
  const minTrack = Math.min(...items.map(i => i.trackIndex));
  const maxTrack = Math.max(...items.map(i => i.trackIndex));
  const fits = (d) => minTrack + d >= 0 && maxTrack + d < trackCount;
  const trackDelta = fits(rawTrackDelta) ? rawTrackDelta : fits(lastTrackDelta) ? lastTrackDelta : 0;
  return { timeDelta: newLeft - left, trackDelta };
}

/**
 * Ids of clips touched by a rubber band covering times [t0, t1] on tracks
 * trackFrom..trackTo (indices, inclusive; order doesn't matter).
 */
export function clipsInRect(tracks, { t0, t1, trackFrom, trackTo }) {
  const [ta, tb] = t0 <= t1 ? [t0, t1] : [t1, t0];
  const [ra, rb] = trackFrom <= trackTo ? [trackFrom, trackTo] : [trackTo, trackFrom];
  const ids = [];
  for (let i = Math.max(0, ra); i <= Math.min(tracks.length - 1, rb); i++) {
    for (const clip of tracks[i].clips) {
      if (clip.startTime < tb && clipEnd(clip) > ta) ids.push(clip.id);
    }
  }
  return ids;
}

/** Time span of a set of clips: { start, end } (null when empty). */
export function groupSpan(clips) {
  if (!clips.length) return null;
  return {
    start: Math.min(...clips.map(c => c.startTime)),
    end: Math.max(...clips.map(c => clipEnd(c))),
  };
}
