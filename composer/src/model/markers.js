/**
 * Section markers on the ruler: sanitising, section math and the Duplicate Section plan.
 *
 * A marker is { id, time, name, color } plus, in memory, `extra` (unknown fields from the
 * file, kept and saved back like tracks' and clips'). Its section spans from its time until the next
 * marker at a later time; the last section runs to the arrangement end (at least
 * `minLength`, so a marker after the last clip still has a usable section).
 * Pure module: no DOM, no audio.
 */
import { newId } from './ids.js';

export const MARKER_PRESETS = ['Intro', 'Verse', 'Chorus', 'Bridge', 'Drop', 'Outro'];
export const MARKER_COLORS = ['#fbbc04', '#4dabf7', '#e94560', '#4caf82', '#b197fc', '#ff8c42', '#3bc9db', '#adb5bd'];
export const MAX_MARKER_NAME = 40;
/** Longest section prompt (a marker's `prompt`, for Generate Section Takes). */
export const MAX_SECTION_PROMPT = 300;

const EPS = 1e-6;
const HEX = /^#[0-9a-f]{6}$/i;
const MARKER_KEYS = new Set(['id', 'time', 'name', 'color', 'prompt']);

/** Sanitise untrusted marker data (project files, autosaves). Always returns a sorted array. */
export function cleanMarkers(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  raw.forEach((x, i) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return;
    if (typeof x.time !== 'number' || !Number.isFinite(x.time)) return;
    let id = typeof x.id === 'string' && x.id ? x.id : newId();
    while (seen.has(id)) id = newId();
    seen.add(id);
    const name = typeof x.name === 'string' && x.name.trim() ? x.name.trim().slice(0, MAX_MARKER_NAME) : 'Marker';
    const color = typeof x.color === 'string' && HEX.test(x.color) ? x.color : MARKER_COLORS[i % MARKER_COLORS.length];
    const marker = { id, time: Math.max(0, x.time), name, color };
    // A section prompt (Generate Section Takes): optional text, omitted when empty.
    const prompt = typeof x.prompt === 'string' ? x.prompt.trim().slice(0, MAX_SECTION_PROMPT) : '';
    if (prompt) marker.prompt = prompt;
    // Unknown fields survive (in memory as `extra`, like tracks and clips).
    const extra = {};
    for (const [k, v] of Object.entries(x)) {
      if (!MARKER_KEYS.has(k)) extra[k] = v;
    }
    if (Object.keys(extra).length) marker.extra = extra;
    out.push(marker);
  });
  return sortMarkers(out);
}

/** Markers by time (stable), as a new array. */
export function sortMarkers(markers) {
  return [...(markers || [])].sort((a, b) => a.time - b.time);
}

/**
 * Bounds of the section that starts at marker `id`.
 * @returns {{start:number, end:number, marker:object, index:number}|null}
 */
export function sectionBounds(markers, id, arrangementEnd = 0, minLength = 1) {
  const sorted = sortMarkers(markers);
  const index = sorted.findIndex(x => x.id === id);
  if (index < 0) return null;
  const marker = sorted[index];
  const next = sorted.slice(index + 1).find(x => x.time > marker.time + EPS);
  const end = next ? next.time : Math.max(arrangementEnd, marker.time + minLength);
  return { start: marker.time, end, marker, index };
}

/** The section containing time `t`, or null before the first marker. */
export function sectionAt(markers, t, arrangementEnd = 0, minLength = 1) {
  const sorted = sortMarkers(markers);
  let found = null;
  for (const x of sorted) {
    if (x.time <= t + EPS) found = x;
    else break;
  }
  return found ? sectionBounds(sorted, found.id, arrangementEnd, minLength) : null;
}

/** Every section in time order: [{id, name, color, start, end}]. */
export function sectionList(markers, arrangementEnd = 0, minLength = 1) {
  const sorted = sortMarkers(markers);
  return sorted.map((x) => {
    const b = sectionBounds(sorted, x.id, arrangementEnd, minLength);
    return { id: x.id, name: x.name, color: x.color, start: b.start, end: b.end };
  });
}

/** Ids of the clips that start inside [start, end). */
export function clipsInSection(tracks, { start, end }) {
  const ids = [];
  for (const t of tracks || []) {
    for (const c of t.clips || []) {
      if (c.startTime >= start - EPS && c.startTime < end - EPS) ids.push(c.id);
    }
  }
  return ids;
}

/**
 * Duplicate Section: copy the clips that start in the section (and the markers in it)
 * to right after it, and shift every clip and marker at or after the section end right
 * by the section length. Clips that start before the section are left alone. Automation
 * and the loop region follow with duplicateSectionAutomation / shiftLoopRegion.
 * @returns {{start, end, length, copyClipIds, shiftClipIds, copyMarkers: {name,color,time}[], shiftMarkerIds}|null}
 */
export function planDuplicateSection(tracks, markers, id, arrangementEnd = 0, minLength = 1) {
  const b = sectionBounds(markers, id, arrangementEnd, minLength);
  if (!b) return null;
  const { start, end } = b;
  const length = end - start;
  const copyClipIds = clipsInSection(tracks, { start, end });
  const shiftClipIds = [];
  for (const t of tracks || []) {
    for (const c of t.clips || []) if (c.startTime >= end - EPS) shiftClipIds.push(c.id);
  }
  const sorted = sortMarkers(markers);
  const copyMarkers = sorted
    .filter(x => x.time >= start - EPS && x.time < end - EPS)
    .map(x => ({ name: x.name, color: x.color, time: x.time + length, ...(x.prompt ? { prompt: x.prompt } : {}), ...(x.extra ? { extra: structuredClone(x.extra) } : {}) }));
  const shiftMarkerIds = sorted.filter(x => x.time >= end - EPS).map(x => x.id);
  return { start, end, length, copyClipIds, shiftClipIds, copyMarkers, shiftMarkerIds };
}

/**
 * Volume automation after Duplicate Section (plan from planDuplicateSection): points at or
 * after the section end shift right by the section length, and the section's own points are
 * copied into the duplicate, so the copy sounds like the original. Returns a new sorted array.
 */
export function duplicateSectionAutomation(points, { start, end, length }) {
  const out = [];
  for (const p of points || []) {
    if (p.time >= end - EPS) {
      out.push({ ...p, time: p.time + length });
    } else {
      out.push({ ...p });
      if (p.time >= start - EPS) out.push({ ...p, time: p.time + length });
    }
  }
  return out.sort((a, b) => a.time - b.time);
}

/**
 * The loop region after Duplicate Section: shifted right by the section length when it
 * starts at or after the section end; left alone when it straddles or lies before it.
 */
export function shiftLoopRegion(region, { end, length }) {
  if (!region) return region;
  if (region.start >= end - EPS) return { ...region, start: region.start + length, end: region.end + length };
  return region;
}

/** The first preset name not used yet (cycles back to Intro when all are used). */
export function nextPresetName(markers) {
  const used = new Set((markers || []).map(x => x.name));
  return MARKER_PRESETS.find(n => !used.has(n)) || MARKER_PRESETS[0];
}

