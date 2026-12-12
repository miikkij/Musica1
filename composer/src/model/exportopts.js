/**
 * Export dialog options: the ranges on offer (whole song, loop region, marker sections),
 * the download file name and the /api/export query. Pure module: no DOM, no audio.
 */
import { sectionList } from './markers.js';
import { formatTime } from './timebase.js';

export const LOUDNESS_TARGETS = [
  { value: null, label: 'Off: keep the mix level' },
  { value: -14, label: '-14 LUFS: streaming (Spotify, YouTube)' },
  { value: -16, label: '-16 LUFS: quieter streaming, podcasts' },
  { value: -9, label: '-9 LUFS: club / loud master' },
];

export const TRUE_PEAK_LIMIT_DB = -1;

const span = (a, b) => `${formatTime(a)}–${formatTime(b)}`;

/**
 * @param {{end: number, loopRegion?: {start,end}|null, markers?: object[], minLength?: number}} p
 * @returns {Array<{id: string, label: string, start: number|null, end: number|null}>}
 */
export function exportRanges({ end, loopRegion = null, markers = [], minLength = 1 }) {
  const out = [{ id: 'all', label: 'Whole song', start: null, end: null }];
  if (loopRegion && loopRegion.end > loopRegion.start) {
    out.push({ id: 'loop', label: `Loop region (${span(loopRegion.start, loopRegion.end)})`, start: loopRegion.start, end: loopRegion.end });
  }
  for (const s of sectionList(markers, end, minLength)) {
    out.push({ id: `section:${s.id}`, label: `Section: ${s.name} (${span(s.start, s.end)})`, start: s.start, end: s.end });
  }
  return out;
}

/** A safe download name: the project name (or "mix") plus the format's extension. */
export function exportFileName(name, format) {
  // eslint-disable-next-line no-control-regex -- strip control characters from file names
  const base = String(name || '').trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 100) || 'mix';
  const ext = `.${format}`;
  return base.toLowerCase().endsWith(ext) ? base : base + ext;
}

/** Query parameters for POST /api/export (strings, as URLSearchParams wants them). */
export function exportParams({ format, targetLufs = null, start = null, end = null }) {
  const p = { format };
  if (targetLufs != null) {
    p.target_lufs = String(targetLufs);
    p.true_peak_limit_db = String(TRUE_PEAK_LIMIT_DB);
  }
  if (start != null) p.start = String(start);
  if (end != null) p.end = String(end);
  return p;
}
