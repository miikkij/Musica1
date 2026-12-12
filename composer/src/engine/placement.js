/** Placing sidebar clips on the timeline: drops, imports and insert-at-playhead. */
import * as player from '../audio/player.js';
import { displayName } from '../model/clipname.js';
import { addClipFromLibrary, doc } from '../store.js';
import { toast } from '../toast.js';
import { getCanvasPos, snap, trackAtY, tracks, xToTime } from './geometry.js';
import { requestDraw } from './render.js';
import { selectOnly } from './selection.js';
import { S } from './state.js';

/** fn(files, {track, startTime}) handles audio files dropped from the operating system. */
export function setFileDropHandler(fn) { S.fileDropHandler = fn; }

export async function onDrop(e) {
  e.preventDefault();
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length && !e.dataTransfer.types.includes('application/json')) {
    if (!S.fileDropHandler) return;
    const pos = getCanvasPos(e);
    const { track } = trackAtY(pos.y);
    await S.fileDropHandler(files, { track, startTime: snap(Math.max(0, xToTime(pos.x)), e.altKey) });
    return;
  }
  let clipData;
  try {
    clipData = JSON.parse(e.dataTransfer.getData('application/json'));
  } catch { return; }
  if (!clipData?.filename) return;

  const pos = getCanvasPos(e);
  const startTime = snap(Math.max(0, xToTime(pos.x)), e.altKey);
  const { track, index } = trackAtY(pos.y);
  if (track || index >= tracks().length) await placeLibraryClip(clipData, track, startTime);
}

/**
 * Put a sidebar clip (drag payload) on `track` at `startTime`, or on a new track when
 * `track` is null. One undo step; reports the result in a toast.
 */
export async function placeLibraryClip(clipData, track, startTime) {
  const meta = {};
  if (clipData.meta && typeof clipData.meta === 'object') Object.assign(meta, clipData.meta); // e.g. midi, prompt, seed
  if (clipData.bpm != null) meta.bpm = clipData.bpm;
  if (clipData.key) meta.key = clipData.key;
  try {
    if (track) {
      const placed = await addClipFromLibrary({ trackId: track.id, filename: clipData.filename, startTime, meta });
      toast(`Added to ${track.name}`, 'success', 2000);
      return placed;
    }
    const name = displayName(clipData.filename, clipData.meta || {}).slice(0, 20);
    const placed = await addClipFromLibrary({ newTrackName: name, filename: clipData.filename, startTime, meta });
    toast(`New track: ${placed.track.name}`, 'success', 2000);
    return placed;
  } catch (err) {
    if (err.stale) toast(`Not added: ${err.message}`, 'warning', 4000);
    else toast(`Failed to load ${clipData.filename}: ${err.message}`, 'error');
    return null;
  }
}

/**
 * Insert a sidebar clip without dragging (double-click, Shift+Enter): at the snapped
 * playhead, on the track selected last (its header or one of its clips), else on a new track.
 * The new clip becomes the selection.
 */
/** Place an imported or library clip on `track` (null: a new track) at `startTime`. */
export function placeClipAt(clipData, track, startTime) {
  return placeLibraryClip(clipData, track && doc.tracks.includes(track) ? track : null, Math.max(0, startTime));
}

export async function insertClipAtPlayhead(clipData) {
  if (!clipData?.filename) return null;
  const track = S.selectedTrack && doc.tracks.includes(S.selectedTrack) ? S.selectedTrack : null;
  const placed = await placeLibraryClip(clipData, track, snap(Math.max(0, player.getPlayhead())));
  if (placed) {
    selectOnly(placed.clip);
    S.selectedTrack = placed.track;
    requestDraw();
  }
  return placed;
}
