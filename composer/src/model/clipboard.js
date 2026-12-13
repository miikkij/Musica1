/**
 * Clip clipboard (copy / cut / paste) as plain data. Pure functions, no DOM or audio.
 *
 * A clipboard keeps each clip's document fields with its position relative to the
 * group: `trackOffset` from the topmost copied track and `timeOffset` from the earliest
 * start. Pasting lays the group out at a time on a base track, keeping that shape.
 */
import { FADE_PROGRESS_KEYS } from './fades.js';

/** Document fields a pasted clip gets (ids and runtime fields are left out). */
const COPY_KEYS = ['filename', 'offset', 'duration', 'loopCount', 'phase', 'fadeIn', 'fadeOut', ...FADE_PROGRESS_KEYS, 'gain', 'synth', 'mute'];

/**
 * Copy the clips with these ids.
 * @returns {{items: Array<{trackOffset:number, timeOffset:number, clip:object}>, sourceTrackId: string} | null}
 */
export function copyClips(tracks, ids) {
  const want = new Set(ids);
  const found = [];
  tracks.forEach((track, trackIndex) => {
    for (const clip of track.clips) if (want.has(clip.id)) found.push({ clip, trackIndex });
  });
  if (!found.length) return null;
  const firstTrack = Math.min(...found.map(f => f.trackIndex));
  const firstTime = Math.min(...found.map(f => f.clip.startTime));
  return {
    sourceTrackId: tracks[firstTrack].id,
    items: found.map(({ clip, trackIndex }) => {
      const data = {};
      for (const k of COPY_KEYS) if (clip[k] !== undefined) data[k] = clip[k];
      data.meta = structuredClone(clip.meta || {});
      data.extra = structuredClone(clip.extra || {});
      return { trackOffset: trackIndex - firstTrack, timeOffset: clip.startTime - firstTime, clip: data };
    }),
  };
}

/**
 * Where each clipboard clip goes when pasted at `time` with its topmost track on
 * `baseTrackIndex`. `newTracks` is how many tracks must be appended first.
 * @returns {{placements: Array<{trackIndex:number, startTime:number, clip:object}>, newTracks:number}}
 */
export function pastePlan(clipboard, { time, baseTrackIndex, trackCount }) {
  if (!clipboard?.items?.length) return { placements: [], newTracks: 0 };
  const base = Math.max(0, Math.min(baseTrackIndex, trackCount));
  const placements = clipboard.items.map(it => ({
    trackIndex: base + it.trackOffset,
    startTime: Math.max(0, time + it.timeOffset),
    clip: { ...it.clip, meta: structuredClone(it.clip.meta || {}), extra: structuredClone(it.clip.extra || {}) },
  }));
  const needed = Math.max(...placements.map(p => p.trackIndex)) + 1;
  return { placements, newTracks: Math.max(0, needed - trackCount) };
}
