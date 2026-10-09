/**
 * Short, readable clip names for the timeline and library. Pure module.
 *
 * Minimal version (the clip-library work owns the full one): the file's base name
 * without folders or extension, underscores as spaces, without a leading
 * `YYYYMMDD_HHMMSS_` timestamp or a trailing `_xxxxxxxx` hex hash, at most 5 words.
 */

/** The file name without its folders, e.g. `Loops/a_b.wav` -> `a_b.wav`. */
export function fullName(filename) {
  return String(filename ?? '').split('/').pop();
}

/** Short display name for a clip file (meta is accepted for richer versions). */
export function displayName(filename, meta = {}) {
  const file = fullName(filename);
  const base = file
    .replace(/\.[^.]+$/, '')
    .replace(/^\d{8}_\d{6}_/, '')
    .replace(/_[0-9a-f]{8}$/i, '');
  const words = base.replace(/_+/g, ' ').trim().split(/\s+/).filter(Boolean);
  return words.slice(0, 5).join(' ') || file;
}
