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

let inserter = null;

/** The timeline's insert function (engine.insertClipAtPlayhead), set once by main.js. */
export function setClipInserter(fn) { inserter = fn; }

/**
 * Let `el` place its clip without a drag: double-click or Shift+Enter inserts it at the
 * playhead (on the selected track, else a new one). Keyboard users had no way to add a clip.
 */
export function attachClipInsert(el, getPayload) {
  const insert = () => { if (inserter) inserter(getPayload()); };
  el.addEventListener('dblclick', (e) => {
    if (e.target.closest('button')) return; // the row's own controls (preview, loop)
    insert();
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.shiftKey && e.target === el) {
      e.preventDefault();
      e.stopPropagation();
      insert();
    }
  });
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
