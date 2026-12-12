/**
 * Clip library search and filter chips (pure, no DOM).
 *
 * Clip items are GET /api/clips list items ({filename, folder, meta: {bpm, key, ...}}).
 * Filter state: {query, folder, fitsTempo, fitsKey, favorites}, persisted per browser.
 * A starred take carries `favorite: true` (GET /api/clips).
 */
import { parseKey, keysCompatible } from './musickey.js';

export const FOLDER_CHIPS = [
  { id: 'all', label: 'All' },
  { id: 'loops', label: 'Loops' },
  { id: 'oneshots', label: 'One-shots' },
  { id: 'ace', label: 'ACE' },
  { id: 'stems', label: 'Stems' },
  { id: 'other', label: 'Other' },
];

export const DEFAULT_FILTER = Object.freeze({ query: '', folder: 'all', fitsTempo: false, fitsKey: false, favorites: false });

const FOLDER_IDS = new Set(FOLDER_CHIPS.map((c) => c.id));
const BPM_TOLERANCE = 0.5;

/**
 * Folder chip of a clip folder: Loops/, One_Shots/, ACE/..., Stems/..., else other.
 * Batch_Generation/{Loops,One_Shots}/<run> and Stretched/<src folder> follow their source.
 */
export function folderCategory(folder) {
  const parts = String(folder || '').split('/').filter(Boolean).map((p) => p.toLowerCase());
  if (parts[0] === 'batch_generation' || parts[0] === 'stretched') parts.shift();
  const head = parts[0] || '';
  if (head === 'loops') return 'loops';
  if (head === 'one_shots' || head === 'oneshots' || head === 'one-shots') return 'oneshots';
  if (head === 'ace') return 'ace';
  if (head === 'stems') return 'stems';
  return 'other';
}

/** Lower-cased search words; all of them must match (AND). */
export function searchTerms(query) {
  return String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
}

/** Does `haystack` (any strings) contain every term? */
export function matchesTerms(terms, ...haystack) {
  if (!terms.length) return true;
  const text = haystack.filter((h) => typeof h === 'string' && h).join(' \u0000 ').toLowerCase();
  return terms.every((t) => text.includes(t));
}

/** Tempo fits the project: within ±0.5 BPM of it, or of half/double time. Unknown: no. */
export function tempoFits(bpm, projectBpm, tolerance = BPM_TOLERANCE) {
  if (!(bpm > 0) || !(projectBpm > 0)) return false;
  return [bpm, bpm * 2, bpm / 2].some((b) => Math.abs(b - projectBpm) <= tolerance);
}

/** Key fits the project key (same pitch set: same or relative key). Unknown: no. */
export function keyFits(key, projectKey) {
  if (!parseKey(key) || !parseKey(projectKey)) return false;
  return keysCompatible(key, projectKey);
}

/**
 * Filter clips.
 * @param {object[]} clips
 * @param {{query?: string, folder?: string, fitsTempo?: boolean, fitsKey?: boolean}} filter
 * @param {{projectBpm?: number, projectKey?: string|null,
 *          nameOf?: (clip) => string, promptOf?: (clip) => string}} ctx
 *   nameOf: display name; promptOf: the generation prompt, if known.
 *   "Fits key" is ignored while the project has no key.
 */
export function filterClips(clips, filter = {}, ctx = {}) {
  const terms = searchTerms(filter.query);
  const folder = FOLDER_IDS.has(filter.folder) ? filter.folder : 'all';
  const useKey = !!filter.fitsKey && !!parseKey(ctx.projectKey);
  return (clips || []).filter((clip) => {
    if (folder !== 'all' && folderCategory(clip.folder) !== folder) return false;
    if (filter.favorites && clip.favorite !== true) return false;
    const meta = clip.meta || {};
    if (filter.fitsTempo && !tempoFits(meta.bpm ?? clip.bpm, ctx.projectBpm)) return false;
    if (useKey && !keyFits(meta.key, ctx.projectKey)) return false;
    if (terms.length) {
      const prompt = ctx.promptOf?.(clip) || meta.prompt || '';
      if (!matchesTerms(terms, ctx.nameOf?.(clip), clip.filename, clip.folder, prompt)) return false;
    }
    return true;
  });
}

/** True when anything narrows the list (for the "12 / 52" count and an empty-state hint). */
export function isFiltering(filter, ctx = {}) {
  return !!(searchTerms(filter?.query).length || (filter?.folder && filter.folder !== 'all')
    || filter?.fitsTempo || filter?.favorites || (filter?.fitsKey && parseKey(ctx.projectKey)));
}

/** Stored filter state (localStorage can hold anything): validated, with defaults. */
export function parseLibraryFilter(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { data = null; }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ...DEFAULT_FILTER };
  return {
    query: typeof data.query === 'string' ? data.query.slice(0, 200) : '',
    folder: FOLDER_IDS.has(data.folder) ? data.folder : 'all',
    fitsTempo: data.fitsTempo === true,
    fitsKey: data.fitsKey === true,
    favorites: data.favorites === true,
  };
}
