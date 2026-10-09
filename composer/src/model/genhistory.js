/**
 * Generation history (pure): the Generate panel's recent jobs, the variation
 * groups shown in the clip library, and per-file generation meta (prompt, seed,
 * MIDI) that is attached to a clip when it is dropped on the timeline.
 *
 * Entry: {id, generator, mode, label, prompt, state, message, files[], items[], group, created}
 * items[]: {filename, midi, meta} as returned by the backend job result.
 */

export const MAX_ENTRIES = 20;
const STATES = new Set(['queued', 'running', 'done', 'error', 'cancelled']);

/** Newest first; an entry with the same id replaces the old one. */
export function addEntry(history, entry, max = MAX_ENTRIES) {
  const rest = history.filter((e) => e.id !== entry.id);
  return [{ files: [], items: [], state: 'queued', message: '', created: Date.now(), ...entry }, ...rest].slice(0, max);
}

export function updateEntry(history, id, patch) {
  return history.map((e) => (e.id === id ? { ...e, ...patch } : e));
}

/** Fold a finished job's result into the entry (files, items, group). */
export function applyResult(history, id, result) {
  const items = Array.isArray(result?.items) ? result.items : [];
  const files = Array.isArray(result?.files) ? result.files : items.map((i) => i.filename);
  return updateEntry(history, id, { state: 'done', files, items, group: result?.meta?.group ?? null, message: '' });
}

/** Done variation runs with at least two takes, newest first (for the library). */
export function variationGroups(history) {
  return history.filter((e) => e.state === 'done' && e.mode === 'variations' && e.files.length > 1);
}

/** Generation meta for a clip file, if this browser generated it. */
export function metaForFile(history, filename) {
  for (const e of history) {
    const item = e.items.find((i) => i.filename === filename);
    if (item) {
      const meta = { ...(item.meta || {}) };
      if (item.midi && !meta.midi) meta.midi = item.midi;
      return meta;
    }
  }
  return null;
}

/** Meta keys a generated clip carries onto the timeline. derivedFrom/sourceBpm/sourceMidi
 * (match-tempo takes) let Match Tempo / Transpose re-render from the original file. */
export const CLIP_META_KEYS = ['generator', 'mode', 'prompt', 'seed', 'midi', 'group', 'take', 'bpm', 'key', 'source',
  'derivedFrom', 'sourceBpm', 'sourceMidi'];

/** Clip meta for a library drag: the generation meta of `filename`, known keys only, no nulls. */
export function clipMetaFor(history, filename) {
  const meta = metaForFile(history, filename);
  if (!meta) return null;
  return Object.fromEntries(Object.entries(meta).filter(([k, v]) => CLIP_META_KEYS.includes(k) && v != null));
}

/** Parse stored history defensively (localStorage can hold anything). */
export function parseHistory(raw) {
  let data;
  try { data = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(data)) return [];
  return data
    .filter((e) => e && typeof e.id === 'string' && STATES.has(e.state))
    .map((e) => ({
      ...e,
      files: Array.isArray(e.files) ? e.files.filter((f) => typeof f === 'string') : [],
      items: Array.isArray(e.items) ? e.items.filter((i) => i && typeof i.filename === 'string') : [],
      message: typeof e.message === 'string' ? e.message : '',
    }))
    .slice(0, MAX_ENTRIES);
}

/** Entries still queued/running (to re-track after a page reload). */
export function pendingEntries(history) {
  return history.filter((e) => e.state === 'queued' || e.state === 'running');
}

/** Next take for "Audition": cycles through `files` starting at 0. */
export function nextTake(files, current) {
  if (!files.length) return -1;
  const i = files.indexOf(current);
  return i === -1 ? 0 : (i + 1 < files.length ? i + 1 : -1);
}
