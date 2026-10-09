/**
 * Section markers UI: add / rename prompts, the colour swatches of the marker menu and the
 * section actions (select clips, duplicate, loop). Section math is in model/markers.js;
 * every edit is one store action (one undo step).
 */
import { toast, dialogPrompt } from '../toast.js';
import {
  doc, addMarker, renameMarker, setMarkerColor, duplicateSection, setLoopRegion, findMarker,
} from '../store.js';
import { sectionBounds, clipsInSection, nextPresetName, MARKER_PRESETS, MARKER_COLORS } from '../model/markers.js';
import { contentEnd } from '../model/loop.js';
import { barDuration } from '../model/timebase.js';
import { selectClips } from '../engine.js';

const COLOR_NAMES = ['Amber', 'Blue', 'Red', 'Green', 'Violet', 'Orange', 'Cyan', 'Grey'];

/** Bounds of the section that starts at marker `id` (the last one runs to the arrangement end). */
export function markerSection(id) {
  return sectionBounds(doc.markers, id, contentEnd(doc.tracks), barDuration(doc.bpm, doc.timeSignature));
}

/** Ask for a name (presets offered), then add a marker at `time`. */
export async function promptAddMarker(time) {
  const name = await dialogPrompt('Marker name:', nextPresetName(doc.markers), { suggestions: MARKER_PRESETS });
  if (name == null || !name.trim()) return null;
  return addMarker(time, name);
}

export async function promptRenameMarker(marker) {
  const name = await dialogPrompt('Rename marker:', marker.name, { suggestions: MARKER_PRESETS });
  if (name != null && name.trim() && findMarker(marker.id)) renameMarker(marker.id, name);
}

/** Select the clips that start inside the marker's section (multi-selection). */
export function selectSectionClips(id) {
  const b = markerSection(id);
  if (!b) return 0;
  const n = selectClips(clipsInSection(doc.tracks, b));
  toast(n ? `Selected ${n} clip${n === 1 ? '' : 's'} in "${b.marker.name}"` : `No clips start in "${b.marker.name}"`, 'info', 2000);
  return n;
}

export function duplicateSectionUI(id) {
  const res = duplicateSection(id);
  if (!res) {
    toast('Nothing to duplicate in this section', 'info', 2000);
    return null;
  }
  selectClips(res.copies.map(c => c.id));
  toast(`Duplicated section (${res.copies.length} clip${res.copies.length === 1 ? '' : 's'})`, 'success', 2000);
  return res;
}

/** Make the marker's section the loop region; `enableLoop()` turns looping on. */
export function loopSection(id, enableLoop) {
  const b = markerSection(id);
  if (!b) return;
  setLoopRegion({ start: b.start, end: b.end });
  enableLoop();
}

/** Fill the marker menu's colour row; `onPick(color)` runs on a click. */
export function initMarkerSwatches(container, onPick) {
  if (!container) return;
  container.replaceChildren();
  MARKER_COLORS.forEach((color, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ctx-swatch';
    b.style.background = color;
    b.dataset.color = color;
    b.title = COLOR_NAMES[i] || color;
    b.setAttribute('aria-label', `Marker colour: ${COLOR_NAMES[i] || color}`);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onPick(color);
    });
    container.appendChild(b);
  });
}

export function recolorMarker(id, color) {
  setMarkerColor(id, color);
}
