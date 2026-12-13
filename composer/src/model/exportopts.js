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

/** WAV sample formats the export dialog offers (backend `subtype`). */
export const WAV_DEPTHS = [
  { value: 'PCM_16', label: '16-bit' },
  { value: 'PCM_24', label: '24-bit' },
  { value: 'FLOAT', label: '32-bit float (keeps peaks over 0 dB)' },
];
export const DEFAULT_WAV_DEPTH = 'PCM_24';

/**
 * Query parameters for POST /api/export (strings, as URLSearchParams wants them).
 * `subtype` is sent for WAV unless 16-bit (the backend default); `limit: false` asks for
 * an unlimited render (per-track stems, so they add up to the mix).
 */
export function exportParams({ format, targetLufs = null, start = null, end = null, subtype = null, limit = true }) {
  const p = { format };
  if (format === 'wav' && subtype && subtype !== 'PCM_16') p.subtype = subtype;
  if (limit === false) p.limit = 'false';
  if (targetLufs != null) {
    p.target_lufs = String(targetLufs);
    p.true_peak_limit_db = String(TRUE_PEAK_LIMIT_DB);
  }
  if (start != null) p.start = String(start);
  if (end != null) p.end = String(end);
  return p;
}

/**
 * Per-track export ("one file per track"): one single-track project for every track that
 * is heard in the mix (mute and solo as in playback), each named after its track. The
 * master volume and the range stay the same and nothing is limited (exportParams
 * `limit: false`), so the stems line up with the mix and add up to it.
 * @param {object} project v2 project (buildProject)
 * @param {string} baseName file name without extension
 * @param {'wav'|'mp3'} format
 * @returns {{trackName: string, fileName: string, project: object}[]}
 */
export function trackStemExports(project, baseName, format) {
  const tracks = (project.tracks || []).filter((t) => !t.reference && (t.clips || []).some((c) => !c.mute));
  const anySolo = tracks.some((t) => t.solo);
  const heard = tracks.filter((t) => !t.mute && (!anySolo || t.solo));
  const used = new Map();
  return heard.map((t, i) => {
    const label = String(t.name || `Track ${i + 1}`).trim() || `Track ${i + 1}`;
    const n = (used.get(label.toLowerCase()) || 0) + 1;
    used.set(label.toLowerCase(), n);
    const stem = n > 1 ? `${label} ${n}` : label;
    const base = String(baseName || 'mix').replace(/\.(wav|mp3)$/i, '');
    return {
      trackName: label,
      fileName: exportFileName(`${base} - ${stem}`, format),
      project: { ...project, tracks: [{ ...t, mute: false, solo: false }] },
    };
  });
}
