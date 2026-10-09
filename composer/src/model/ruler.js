/**
 * Ruler ticks (bars/beats or time) and the position readouts (bar.beat.tick, mm:ss.mmm).
 * Pure module: no DOM, no audio.
 */
import { barDuration, beatDuration, formatTime, rulerTickSeconds } from './timebase.js';

export const RULER_MODES = ['bars', 'time'];
export const TICKS_PER_BEAT = 960;

const BAR_LABEL_MIN_PX = 34;   // room for a bar number
const BEAT_LABEL_MIN_PX = 44;  // room for "12.3"
const BEAT_TICK_MIN_PX = 8;
const EPS = 1e-9;

export function isRulerMode(mode) {
  return RULER_MODES.includes(mode);
}

/**
 * Ticks for the visible range [t0, t1].
 * Bars mode: bar lines labelled 1, 2, 3 ... (every 2/4/8... bars when zoomed out), beat
 * ticks when they are at least 8 px apart, labelled "bar.beat" when 44 px apart.
 * Time mode: m:ss at a zoom-dependent step.
 * @returns {Array<{time: number, label: string|null, major: boolean}>}
 */
export function rulerTicks({ mode = 'bars', bpm, timeSignature = [4, 4], pixelsPerSecond, t0 = 0, t1 }) {
  const out = [];
  const from = Math.max(0, t0);
  if (mode === 'time' || !(bpm > 0)) {
    const step = rulerTickSeconds(pixelsPerSecond);
    for (let t = Math.ceil(from / step - EPS) * step; t <= t1 + EPS; t += step) {
      out.push({ time: t, label: formatTime(t), major: true });
    }
    return out;
  }
  const bar = barDuration(bpm, timeSignature);
  const beat = beatDuration(bpm, timeSignature);
  const perBar = timeSignature[0];
  const pxBar = bar * pixelsPerSecond;
  const pxBeat = beat * pixelsPerSecond;
  let every = 1;
  while (every * pxBar < BAR_LABEL_MIN_PX && every < 1024) every *= 2;
  const showBeats = every === 1 && pxBeat >= BEAT_TICK_MIN_PX;
  const labelBeats = showBeats && pxBeat >= BEAT_LABEL_MIN_PX;
  const barTickStep = pxBar >= 6 ? 1 : every;

  const firstBar = Math.max(0, Math.floor(from / bar + EPS));
  for (let b = firstBar; b * bar <= t1 + EPS; b++) {
    const barTime = b * bar;
    if (barTime >= from - EPS && b % barTickStep === 0) {
      out.push({ time: barTime, label: b % every === 0 ? String(b + 1) : null, major: true });
    }
    if (!showBeats) continue;
    for (let k = 1; k < perBar; k++) {
      const t = barTime + k * beat;
      if (t < from - EPS) continue;
      if (t > t1 + EPS) break;
      out.push({ time: t, label: labelBeats ? `${b + 1}.${k + 1}` : null, major: false });
    }
  }
  return out;
}

/** Musical position "bar.beat.tick" (1-based bars and beats, TICKS_PER_BEAT ticks). */
export function formatPosition(seconds, bpm, timeSignature = [4, 4]) {
  const t = Math.max(0, seconds || 0);
  if (!(bpm > 0)) return '1.1.000';
  const beat = beatDuration(bpm, timeSignature);
  const totalTicks = Math.floor(t / beat * TICKS_PER_BEAT + 1e-6);
  const beats = Math.floor(totalTicks / TICKS_PER_BEAT);
  const tick = totalTicks - beats * TICKS_PER_BEAT;
  const perBar = timeSignature[0];
  const bar = Math.floor(beats / perBar);
  return `${bar + 1}.${(beats % perBar) + 1}.${String(tick).padStart(3, '0')}`;
}

/** Clock position "mm:ss.mmm" (minutes grow past 99 if needed). */
export function formatClock(seconds) {
  const ms = Math.round(Math.max(0, seconds || 0) * 1000);
  const min = Math.floor(ms / 60000);
  const sec = Math.floor((ms % 60000) / 1000);
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}
