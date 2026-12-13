/**
 * Keyboard-only timeline: which clip the arrow keys go to, the step of a nudge or trim,
 * and what the live region announces. Pure, no DOM (engine/keyboard.js and main.js use it).
 */
import { clipEnd } from './loop.js';
import { snapUnit } from './timebase.js';
import { formatPosition } from './ruler.js';
import { displayName } from './clipname.js';
import { clipGainLabel } from './mix.js';

/** Fade step of I / Alt+I and O / Alt+O (seconds). */
export const FADE_STEP = 0.05;
/** Nudge / trim step with the snap grid off (seconds). */
export const FREE_STEP = 0.1;

const byStart = (a, b) => a.startTime - b.startTime || clipEnd(a) - clipEnd(b);

/** The previous (dir −1) or next (+1) clip on the clip's track, by start time, or null. */
export function neighbourClip(tracks, clipId, dir) {
  for (const t of tracks) {
    const list = [...t.clips].sort(byStart);
    const i = list.findIndex((c) => c.id === clipId);
    if (i >= 0) return list[i + dir] || null;
  }
  return null;
}

/**
 * The clip to go to on the next track with clips above (dir −1) or below (+1): the one
 * under the current clip's start, else the nearest by start. Null when there is none.
 */
export function clipOnAdjacentTrack(tracks, clipId, dir) {
  const from = tracks.findIndex((t) => t.clips.some((c) => c.id === clipId));
  if (from < 0) return null;
  const clip = tracks[from].clips.find((c) => c.id === clipId);
  for (let i = from + dir; i >= 0 && i < tracks.length; i += dir) {
    const list = tracks[i].clips;
    if (!list.length) continue;
    const under = list.find((c) => c.startTime <= clip.startTime + 1e-9 && clipEnd(c) > clip.startTime);
    if (under) return under;
    return [...list].sort((a, b) => Math.abs(a.startTime - clip.startTime) - Math.abs(b.startTime - clip.startTime))[0];
  }
  return null;
}

/** Where the arrows start without a selection: the selected track's first clip, else the first clip. */
export function firstClip(tracks, preferredTrackId = null) {
  const pref = tracks.find((t) => t.id === preferredTrackId && t.clips.length);
  const track = pref || tracks.find((t) => t.clips.length);
  return track ? [...track.clips].sort(byStart)[0] : null;
}

/** One step of the snap grid (seconds), FREE_STEP with the grid off. */
export function gridStep(division, bpm, timeSignature) {
  return snapUnit(division, bpm, timeSignature) || FREE_STEP;
}

/** The track index after moving by `delta`, or null when it would leave the tracks. */
export function trackAfterMove(trackIndex, delta, trackCount) {
  const to = trackIndex + delta;
  return to >= 0 && to < trackCount ? to : null;
}

/** What the live region says about a clip: name, track, position, length, state. */
export function describeClip(clip, track, { bpm, timeSignature } = {}, { selected = 1 } = {}) {
  if (!clip) return 'No clip selected';
  const len = clipEnd(clip) - clip.startTime;
  const parts = [
    `${displayName(clip.filename, clip.meta)} on ${track?.name || 'a track'}`,
    `at bar ${formatPosition(clip.startTime, bpm, timeSignature).split('.').slice(0, 2).join(' beat ')}`,
    `${len.toFixed(2)} seconds`,
  ];
  if (clip.loopCount > 1.001) parts.push(`looped ${+clip.loopCount.toFixed(2)} times`);
  if (clip.fadeIn > 0) parts.push(`fade in ${Math.round(clip.fadeIn * 1000)} ms`);
  if (clip.fadeOut > 0) parts.push(`fade out ${Math.round(clip.fadeOut * 1000)} ms`);
  const gain = clipGainLabel(clip.gain);
  if (gain) parts.push(`gain ${gain}`);
  if (clip.mute) parts.push('muted');
  if (clip.missing) parts.push('audio missing');
  const text = parts.join(', ');
  return selected > 1 ? `${text}. ${selected} clips selected` : text;
}
