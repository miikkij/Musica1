/**
 * Take lanes and comping (model/comp.js, store.js take actions).
 *
 * Takes are stacked under their track (track.takes) and never play. Comping copies part
 * of a take onto the main lane with crossfades: "Use This Take for the Loop Region" (or a
 * double-click on the take, which uses the loop region where it overlaps), or "Use This
 * Take" for the whole take clip. Clips move to a take lane from the clip menu; Generate
 * into Loop Region (features/generate-region.js) fills lanes with variations.
 */
import { addContextMenuItems, setItemState } from '../context-menu.js';
import { getSelectedClips, getSelectedTrack, getTakeSelection } from '../engine.js';
import {
  doc, findTrack, findTake, compTake, deleteTake, moveClipsToTakeLane, setTakesVisible,
} from '../store.js';
import { toast } from '../toast.js';
import { togglePreview } from './library/preview.js';
import { clipEnd } from '../model/loop.js';
import { MIN_COMP } from '../model/comp.js';

function selectedTake() {
  const sel = getTakeSelection();
  if (!sel) return null;
  const take = findTake(sel.trackId, sel.takeId);
  const clip = take?.clips.find((c) => c.id === sel.clipId);
  return clip ? { ...sel, take, clip } : null;
}

function regionOverlap(clip) {
  const r = doc.loopRegion;
  if (!r) return null;
  const s = Math.max(r.start, clip.startTime);
  const e = Math.min(r.end, clipEnd(clip));
  return e - s >= MIN_COMP ? { start: s, end: e } : null;
}

function useTakeForRegion() {
  const t = selectedTake();
  if (!t) return toast('Click a take clip first', 'warning');
  const range = regionOverlap(t.clip);
  if (!range) return toast('Draw a loop region over the take first (Select mode)', 'warning');
  if (!compTake(t.trackId, t.takeId, t.clipId, range.start, range.end)) toast('Nothing to comp there', 'warning');
}

function useWholeTake() {
  const t = selectedTake();
  if (!t) return toast('Click a take clip first', 'warning');
  if (!compTake(t.trackId, t.takeId, t.clipId)) toast('Nothing to comp there', 'warning');
}

function previewTake() {
  const t = selectedTake();
  if (t) togglePreview(t.clip.filename, { label: t.take.name });
}

function deleteSelectedTake() {
  const t = selectedTake();
  if (t) deleteTake(t.trackId, t.takeId);
}

function moveToTakeLane() {
  const clips = getSelectedClips();
  if (!clips.length) return toast('Select clips first', 'warning');
  moveClipsToTakeLane(clips.map((c) => c.id));
}

/** Show/hide the take lanes of a track (track menu). */
export function toggleTakeLanes(trackId = getSelectedTrack()?.id) {
  const track = trackId ? findTrack(trackId) : null;
  if (!track?.takes?.length) return toast('This track has no takes (clip menu: Move to a Take Lane)', 'info');
  setTakesVisible(track.id, !track.takesVisible);
}

/** Track menu label for this track. */
export function takeLanesMenuState(track) {
  const n = track?.takes?.length || 0;
  if (!n) return { text: 'Show Take Lanes', disabled: true, title: 'No takes yet: move clips to a take lane or generate into the loop region' };
  return { text: `${track.takesVisible ? 'Hide' : 'Show'} Take Lanes (${n})`, disabled: false, title: '' };
}

/** Before the take menu opens: grey out what needs a loop region. */
export function refreshTakeMenu() {
  const t = selectedTake();
  setItemState('take-use-region', t && regionOverlap(t.clip)
    ? { disabled: false, title: 'Comp this take over the loop region (crossfaded in)' }
    : { disabled: true, title: 'Draw a loop region over the take (Select mode)' });
}

export function takeLaneCommands() {
  return [
    { id: 'take-lane', label: 'Move the selected clips to a take lane', group: 'Clip', keywords: 'comp takes playlist lane', enabled: () => getSelectedClips().length > 0 || 'Select clips first', run: moveToTakeLane },
    { id: 'take-use-region', label: 'Use the selected take for the loop region', group: 'Clip', keywords: 'comp takes', enabled: () => !!selectedTake() || 'Click a take clip first', run: useTakeForRegion },
    { id: 'take-lanes-toggle', label: 'Show / hide the take lanes of the selected track', group: 'Track', keywords: 'comp takes lanes', enabled: () => !!getSelectedTrack()?.takes?.length || 'Select a track with takes', run: () => toggleTakeLanes() },
  ];
}

export function initTakeLanes() {
  addContextMenuItems('clip', [{ action: 'take-lane', label: 'Move to a Take Lane', onClick: moveToTakeLane }]);
  addContextMenuItems('take', [
    { action: 'take-use-region', label: 'Use This Take for the Loop Region', onClick: useTakeForRegion },
    { action: 'take-use-all', label: 'Use This Take (Whole Clip)', onClick: useWholeTake },
    { action: 'take-preview', label: 'Preview Take', onClick: previewTake },
    { action: 'take-delete', label: 'Delete Take Lane', onClick: deleteSelectedTake },
  ]);
}
