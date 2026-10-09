/**
 * The one drag path from the sidebar to the timeline: library rows and the Generate
 * panel's result rows both use it, so a dropped clip carries the same data
 * (engine.js onDrop reads `application/json`: filename, duration, bpm, key, meta).
 */
import { generationMeta } from '../generate/state.js';

const dragStartListeners = new Set();

/** fn() runs when any sidebar clip drag starts (e.g. to stop a preview). */
export function onClipDragStart(fn) {
  dragStartListeners.add(fn);
  return () => dragStartListeners.delete(fn);
}

/**
 * Drop payload for a clip: a GET /api/clips item, or a generation result item
 * ({filename, midi, meta}). Generation meta of this browser (prompt, seed, MIDI...) is added.
 */
export function clipPayload(clip, extraMeta = {}) {
  const meta = {
    ...(clip.midi ? { midi: clip.midi } : {}),
    ...(generationMeta(clip.filename) || {}),
    ...extraMeta,
  };
  return {
    filename: clip.filename,
    duration: clip.duration ?? null,
    bpm: clip.bpm ?? clip.meta?.bpm ?? null,
    key: clip.meta?.key ?? null,
    meta,
  };
}

/** Make `el` draggable onto the timeline; `getPayload()` is read at drag start. */
export function attachClipDrag(el, getPayload) {
  el.draggable = true;
  el.addEventListener('dragstart', (e) => {
    if (e.target !== el) return; // a nested control started its own drag
    for (const fn of dragStartListeners) {
      try { fn(); } catch (err) { console.error('drag start listener failed', err); }
    }
    e.dataTransfer.setData('application/json', JSON.stringify(getPayload()));
    e.dataTransfer.effectAllowed = 'copy';
  });
}
