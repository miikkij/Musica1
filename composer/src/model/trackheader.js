/**
 * Track header geometry and control math: layout and hit-testing of the header controls,
 * the volume readout in dB (the stored volume stays a 0..1 gain), the pan knob drag and
 * the track height limits. Pure module: no DOM, no audio.
 */

export const HEADER_WIDTH = 160;
export const TRACK_HEIGHT_DEFAULT = 90;
export const TRACK_HEIGHT_MIN = 72;
export const TRACK_HEIGHT_MAX = 240;
/** Bottom-edge band (px) of a header that resizes the track. */
export const RESIZE_EDGE = 5;
/** Below this height the level meter row is hidden. */
const METER_MIN_HEIGHT = 86;
const SILENCE_DB = -80;
const PAN_PX = 100;       // vertical drag distance for a full half-turn (0 -> R100)
const PAN_DETENT = 0.03;

/** Stored gain (0..1) to dB; 0 is -Infinity. */
export function volumeToDb(v) {
  return v > 0 ? 20 * Math.log10(v) : -Infinity;
}

/** "-6.0 dB", "0.0 dB", "-∞ dB" (below -80 dB). */
export function formatDb(v) {
  const db = volumeToDb(v);
  if (!(db > SILENCE_DB)) return '-∞ dB';
  const r = Math.round(db * 10) / 10;
  return `${(Object.is(r, -0) ? 0 : r).toFixed(1)} dB`;
}

/** Pan after dragging the knob `dy` px (screen y, so up is negative = turn right). */
export function panAfterDrag(startPan, dy) {
  const p = Math.max(-1, Math.min(1, (startPan || 0) - dy / PAN_PX));
  return Math.abs(p) < PAN_DETENT ? 0 : p;
}

/** A valid track height (px): rounded, within min/max; anything else is the default. */
export function clampTrackHeight(h) {
  if (typeof h !== 'number' || !Number.isFinite(h)) return TRACK_HEIGHT_DEFAULT;
  return Math.max(TRACK_HEIGHT_MIN, Math.min(TRACK_HEIGHT_MAX, Math.round(h)));
}

/**
 * Control rectangles (relative to the track's top-left) for a header `height` px tall.
 * Every clickable control is at least 20×20 px.
 */
export function headerLayout(height = TRACK_HEIGHT_DEFAULT) {
  return {
    height,
    strip: { x: 0, y: 0, w: 5, h: height },
    swatch: { x: 4, y: 3, w: 20, h: 20 },
    name: { x: 28, y: 3, w: 106, h: 20 },
    del: { x: 136, y: 3, w: 22, h: 20 },
    mute: { x: 8, y: 27, w: 24, h: 20 },
    solo: { x: 36, y: 27, w: 24, h: 20 },
    auto: { x: 64, y: 27, w: 36, h: 20 },
    pan: { x: 104, y: 27, w: 24, h: 20 },
    panLabel: { x: 129, y: 27, w: 29, h: 20 },
    volume: { x: 8, y: 50, w: 96, h: 20 },
    dbLabel: { x: 111, y: 50, w: 47, h: 20 },
    meter: height >= METER_MIN_HEIGHT ? { x: 8, y: 74, w: 150, h: 6 } : null,
  };
}

const inside = (r, x, y) => !!r && x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

/**
 * What is at (x, y) in a header laid out by headerLayout()?
 * @returns {'resize'|'color'|'delete'|'mute'|'solo'|'auto'|'pan'|'volume'|'name'|null}
 */
export function headerHitTest(layout, x, y) {
  if (y >= layout.height - RESIZE_EDGE && y <= layout.height + 1) return 'resize';
  if (y < 0 || y > layout.height) return null;
  if (inside(layout.swatch, x, y) || x < layout.strip.w + 1) return 'color';
  if (inside(layout.del, x, y)) return 'delete';
  if (inside(layout.mute, x, y)) return 'mute';
  if (inside(layout.solo, x, y)) return 'solo';
  if (inside(layout.auto, x, y)) return 'auto';
  if (inside(layout.pan, x, y) || inside(layout.panLabel, x, y)) return 'pan';
  if (inside(layout.volume, x, y)) return 'volume';
  return 'name';
}
