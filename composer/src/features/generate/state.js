/**
 * Shared generation state for the Generate panel, the clip library and the
 * timeline AI actions: the generator list (GET /api/generators, refreshed
 * periodically) and the persisted generation history.
 */
import { fetchGenerators } from '../../api.js';
import { generatorsEqual } from '../../model/genform.js';
import { addEntry, updateEntry, applyResult, parseHistory, variationGroups, metaForFile } from '../../model/genhistory.js';

const HISTORY_KEY = 'composer_gen_history';
const REFRESH_MS = 20000;

let generators = [];
let history = [];
const genListeners = new Set();
const historyListeners = new Set();
let refreshTimer = null;
let inflight = null;

try { history = parseHistory(localStorage.getItem(HISTORY_KEY) || '[]'); } catch { history = []; }

function emit(set, value) {
  for (const fn of set) {
    try { fn(value); } catch (e) { console.error('generation state listener failed', e); }
  }
}

// ── Generators ──────────────────────────────────────────────────────────────
export function getGenerators() { return generators; }

export function onGeneratorsChange(fn) {
  genListeners.add(fn);
  return () => genListeners.delete(fn);
}

/** Re-fetch the generator list (deduplicated). Failures keep the last list. */
export function refreshGenerators({ fresh = false } = {}) {
  if (inflight) return inflight;
  inflight = fetchGenerators({ fresh })
    .then((list) => {
      // Only a real change re-renders the panel (a rebuild would steal focus mid-typing).
      if (Array.isArray(list) && !generatorsEqual(list, generators)) {
        generators = list;
        emit(genListeners, generators);
      }
      return generators;
    })
    .catch(() => generators)
    .finally(() => { inflight = null; });
  return inflight;
}

export function startGeneratorPolling() {
  if (refreshTimer) return;
  refreshGenerators();
  refreshTimer = setInterval(() => { if (!document.hidden) refreshGenerators(); }, REFRESH_MS);
  window.addEventListener('focus', () => refreshGenerators());
}

/** First available generator advertising `capability`, or null. */
export function generatorFor(capability) {
  return generators.find((g) => g.available && g.capabilities?.includes(capability)) || null;
}

/** Why no generator can do `capability` (for tooltips). */
export function whyUnavailable(capability) {
  const capable = generators.filter((g) => g.capabilities?.includes(capability));
  if (!capable.length) return 'No generator supports this (install ACE-Step, see README "Optional generators")';
  return capable.map((g) => `${g.name}: ${g.reason || 'unavailable'}`).join('\n');
}

// ── History ─────────────────────────────────────────────────────────────────
export function getHistory() { return history; }

export function onHistoryChange(fn) {
  historyListeners.add(fn);
  return () => historyListeners.delete(fn);
}

function setHistory(next) {
  history = next;
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); } catch { /* full or blocked */ }
  emit(historyListeners, history);
}

export function recordJob(entry) { setHistory(addEntry(history, entry)); }
export function updateJob(id, patch) { setHistory(updateEntry(history, id, patch)); }
export function recordResult(id, result) { setHistory(applyResult(history, id, result)); }
export function getVariationGroups() { return variationGroups(history); }

/** Clip meta from this browser's generation history (prompt, seed, MIDI...). */
export function generationMeta(filename) {
  const meta = metaForFile(history, filename);
  if (!meta) return null;
  const keep = ['generator', 'mode', 'prompt', 'seed', 'midi', 'group', 'take', 'bpm', 'key', 'source'];
  return Object.fromEntries(Object.entries(meta).filter(([k, v]) => keep.includes(k) && v != null));
}
