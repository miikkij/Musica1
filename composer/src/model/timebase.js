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

/**
 * Snap a time to the nearest bar when enabled. Never returns a negative time.
 */
export function snapTime(time, { enabled = true, bpm, timeSignature = DEFAULT_TIME_SIGNATURE } = {}) {
  if (!enabled || !bpm) return Math.max(0, time);
  const unit = barDuration(bpm, timeSignature);
  return Math.max(0, Math.round(time / unit) * unit);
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
