/**
 * Timebase helpers: seconds <-> pixels, musical time at a BPM and time signature, snapping.
 * Pure functions, no DOM or audio dependencies.
 */

export const DEFAULT_TIME_SIGNATURE = [4, 4];

/** Duration of one beat in seconds. The beat unit is the time signature denominator. */
export function beatDuration(bpm, timeSignature = DEFAULT_TIME_SIGNATURE) {
  const [, den] = timeSignature;
  return (60 / bpm) * (4 / den);
}

/** Duration of one bar in seconds. */
export function barDuration(bpm, timeSignature = DEFAULT_TIME_SIGNATURE) {
  return timeSignature[0] * beatDuration(bpm, timeSignature);
}

export function barsToSeconds(bars, bpm, timeSignature = DEFAULT_TIME_SIGNATURE) {
  return bars * barDuration(bpm, timeSignature);
}

export function secondsToBars(seconds, bpm, timeSignature = DEFAULT_TIME_SIGNATURE) {
  return seconds / barDuration(bpm, timeSignature);
}

/** Timeline time (s) -> canvas x (px). */
export function timeToX(time, { pixelsPerSecond, scrollX = 0, headerWidth = 0 }) {
  return headerWidth + time * pixelsPerSecond - scrollX;
}

/** Canvas x (px) -> timeline time (s). */
export function xToTime(x, { pixelsPerSecond, scrollX = 0, headerWidth = 0 }) {
  return (x - headerWidth + scrollX) / pixelsPerSecond;
}

/** Snap grids offered in the toolbar: a bar, note values, or no snapping. */
export const SNAP_DIVISIONS = ['bar', '1/2', '1/4', '1/8', '1/16', 'off'];
export const DEFAULT_SNAP = 'bar';

export function isSnapDivision(value) {
  return SNAP_DIVISIONS.includes(value);
}

/** Length of a note value ('1/4' = quarter note) at `bpm` quarter notes per minute. */
export function noteDuration(division, bpm) {
  const n = Number(String(division).split('/')[1]);
  return (60 / bpm) * (4 / n);
}

/** Grid step (seconds) of a snap division; 0 for 'off'. */
export function snapUnit(division, bpm, timeSignature = DEFAULT_TIME_SIGNATURE) {
  if (division === 'off' || !bpm) return 0;
  if (division === 'bar' || !isSnapDivision(division)) return barDuration(bpm, timeSignature);
  return noteDuration(division, bpm);
}

/**
 * Snap a time to the nearest grid line of `division` (default: bars). Note-value grids
 * restart at every bar line, so odd meters (3/4 with half notes, 7/8) stay aligned to
 * the bars. `enabled: false` or division 'off' only clamps. Never returns a negative time.
 */
export function snapTime(time, { enabled = true, division = DEFAULT_SNAP, bpm, timeSignature = DEFAULT_TIME_SIGNATURE } = {}) {
  const unit = enabled ? snapUnit(division, bpm, timeSignature) : 0;
  if (!(unit > 0) || !Number.isFinite(time)) return Math.max(0, Number.isFinite(time) ? time : 0);
  const bar = barDuration(bpm, timeSignature);
  if (unit >= bar - 1e-9) return Math.max(0, Math.round(time / bar) * bar);
  const barStart = Math.floor(time / bar + 1e-9) * bar;
  const rel = time - barStart;
  const below = barStart + Math.floor(rel / unit + 1e-9) * unit;
  const above = Math.min(barStart + Math.ceil(rel / unit - 1e-9) * unit, barStart + bar);
  return Math.max(0, time - below <= above - time ? below : above);
}

/** Format seconds as m:ss. */
export function formatTime(seconds) {
  const s = Math.max(0, seconds);
  const min = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${min}:${String(sec).padStart(2, '0')}`;
}

/** Ruler tick spacing (seconds) for a zoom level. */
export function rulerTickSeconds(pixelsPerSecond) {
  return pixelsPerSecond > 100 ? 1 : pixelsPerSecond > 40 ? 2 : 5;
}
