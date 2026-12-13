/** Clip selection (view state, never in the document or undo history), the clip clipboard and the selected automation point. */
import { copyClips, pastePlan } from '../model/clipboard.js';
import { deleteAutomationPoint, doc, duplicateClips, findClip, pasteClips, removeClips } from '../store.js';
import { snap, tracks } from './geometry.js';
import { requestDraw } from './render.js';
import { S } from './state.js';

/** The clip single-clip features act on: the last clicked selected clip. */
export function getSelectedClip() {
  if (S.primaryClipId && S.selection.has(S.primaryClipId)) return findClip(S.primaryClipId);
  const last = [...S.selection].pop();
  return last ? findClip(last) : null;
}

/** Every selected clip, in track order then by start time. */
export function getSelectedClips() {
  const out = [];
  for (const t of doc.tracks) {
    for (const c of [...t.clips].sort((a, b) => a.startTime - b.startTime)) if (S.selection.has(c.id)) out.push(c);
  }
  return out;
}

export function getSelectedTrack() { return S.selectedTrack; }
/** The take clip last clicked in a take lane: {trackId, takeId, clipId} or null. */
export function getTakeSelection() { return S.takeSelection ? { ...S.takeSelection } : null; }

export function selectOnly(clip) {
  S.selection = new Set(clip ? [clip.id] : []);
  S.primaryClipId = clip ? clip.id : null;
}

export function toggleSelected(clip) {
  if (S.selection.has(clip.id)) {
    S.selection.delete(clip.id);
    if (S.primaryClipId === clip.id) S.primaryClipId = [...S.selection].pop() ?? null;
  } else {
    S.selection.add(clip.id);
    S.primaryClipId = clip.id;
  }
}

/** Drop ids of clips that no longer exist (after undo, delete, ...). */
export function pruneSelection() {
  S.selection = new Set([...S.selection].filter(id => findClip(id)));
  if (!S.selection.has(S.primaryClipId)) S.primaryClipId = [...S.selection].pop() ?? null;
}

export function selectAllClips() {
  S.selection = new Set(doc.tracks.flatMap(t => t.clips.map(c => c.id)));
  requestDraw();
  return S.selection.size;
}

export function clearSelection() {
  selectOnly(null);
  requestDraw();
}

/** Delete the selected clips (one undo step). */
export function deleteSelection() {
  const ids = [...S.selection];
  const n = ids.length ? removeClips(ids) : 0;
  pruneSelection();
  return n;
}

/** Duplicate the selection right after the group; the copies become the selection. */
export function duplicateSelection() {
  const copies = duplicateClips(getSelectedClips().map(c => c.id));
  if (copies.length) {
    S.selection = new Set(copies.map(c => c.id));
    S.primaryClipId = copies[copies.length - 1].id;
    requestDraw();
  }
  return copies.length;
}

/** Copy the selection to the clip clipboard. Returns how many clips were copied. */
export function copySelection() {
  const cb = copyClips(doc.tracks, [...S.selection]);
  if (cb) S.clipboard = cb;
  return cb ? cb.items.length : 0;
}

/** Copy, then delete the selection (one undo step). */
export function cutSelection() {
  const n = copySelection();
  if (n) {
    removeClips([...S.selection], n === 1 ? 'Cut clip' : `Cut ${n} clips`);
    pruneSelection();
  }
  return n;
}

export function hasClipboard() { return !!S.clipboard; }

/**
 * Paste the clipboard at timeline time `time` (snapped), keeping the copied layout:
 * onto the clicked track when a track header was selected last, else onto the tracks
 * the clips came from. Missing tracks are created. One undo step; selects the paste.
 */
export function pasteClipboard(time) {
  if (!S.clipboard) return 0;
  const list = tracks();
  let base = -1;
  if (S.headerSelected && S.selectedTrack) base = list.indexOf(S.selectedTrack);
  if (base < 0) base = list.findIndex(t => t.id === S.clipboard.sourceTrackId);
  if (base < 0 && S.selectedTrack) base = list.indexOf(S.selectedTrack);
  if (base < 0) base = 0;
  const plan = pastePlan(S.clipboard, { time: snap(time), baseTrackIndex: base, trackCount: list.length });
  const created = pasteClips(plan);
  if (created.length) {
    S.selection = new Set(created.map(c => c.id));
    S.primaryClipId = created[created.length - 1].id;
    requestDraw();
  }
  return created.length;
}

/** Replace the clip selection with `ids` (e.g. Select Section Clips). */
export function selectClips(ids) {
  S.selection = new Set(ids.filter(id => findClip(id)));
  S.primaryClipId = [...S.selection].pop() ?? null;
  requestDraw();
  return S.selection.size;
}

export function deleteSelectedAutomationPoint() {
  if (!S.selectedAutomationPoint) return false;
  const { trackId, pointIndex } = S.selectedAutomationPoint;
  S.selectedAutomationPoint = null;
  return deleteAutomationPoint(trackId, pointIndex);
}

export function clearAutomationSelection() {
  S.selectedAutomationPoint = null;
  S.hoveredAutomationPoint = null;
  requestDraw();
}
