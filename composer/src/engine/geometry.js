/** Timeline geometry: track layout, time <-> x, snapping, and hit tests (what is under a point). */
import { clipEnvelope } from '../model/fades.js';
import { clipContains, clipEnd } from '../model/loop.js';
import { snapTime, timeToX as tbTimeToX, xToTime as tbXToTime } from '../model/timebase.js';
import { clampTrackHeight, headerHitTest, headerLayout } from '../model/trackheader.js';
import { buildTrackLayout, trackIndexAt, trackTop } from '../model/tracklayout.js';
import { doc } from '../store.js';
import {
  AUTOMATION_LANE_HEIGHT, CLIP_PADDING, FADE_HANDLE_BAND, FADE_HANDLE_GRAB, LOOP_EDGE_GRAB,
  MARKER_FONT, MARKER_LANE_H, RESIZE_HANDLE_WIDTH, RULER_HEIGHT, TAKE_LANE_HEIGHT, TRACK_GAP, TRACK_HEADER_WIDTH,
  TRACK_HEIGHT,
} from './constants.js';
import { S } from './state.js';

export const tracks = () => doc.tracks;

/** Height of a track's clip row (its header), without the automation lane. */
export function baseHeight(track) {
  return track.height ? clampTrackHeight(track.height) : TRACK_HEIGHT;
}

/** Height of a track's shown take lanes (below the automation lane), 0 when hidden. */
export function takesHeight(track) {
  return track.takesVisible && (track.takes || []).length ? track.takes.length * TAKE_LANE_HEIGHT : 0;
}

export function getTrackHeight(track) {
  return baseHeight(track) + (track.automationVisible ? AUTOMATION_LANE_HEIGHT : 0) + takesHeight(track);
}

/** Offset of a track's first take lane from the track top. */
export function takesTop(track) {
  return baseHeight(track) + (track.automationVisible ? AUTOMATION_LANE_HEIGHT : 0);
}

/** Height of everything below the ruler: tracks plus the "add track" drop zone. */
export function contentHeight() {
  return trackYOffset(tracks().length) + TRACK_HEIGHT;
}

export function viewHeight() {
  if (!S.canvas) return 0;
  return S.canvas.height / (window.devicePixelRatio || 1) - RULER_HEIGHT;
}

export function maxScrollY() {
  return Math.max(0, contentHeight() - viewHeight());
}

export function clampScrollY() {
  S.scrollY = Math.max(0, Math.min(maxScrollY(), S.scrollY));
}

// Track tops, rebuilt lazily after any change (document, view toggle, live drag, redraw).
export function invalidateLayout() { S.trackLayoutCache = null; }

export function layout() {
  if (!S.trackLayoutCache) S.trackLayoutCache = buildTrackLayout(tracks(), getTrackHeight, TRACK_GAP);
  return S.trackLayoutCache;
}

export function trackYOffset(index) {
  return trackTop(layout(), index);
}

/** Snap to the toolbar grid; `bypass` (Alt held during a drag) skips snapping. */
export function snap(time, bypass = false) {
  return snapTime(time, { enabled: !bypass, division: S.snapDivision, bpm: doc.bpm, timeSignature: doc.timeSignature });
}

export function viewport() {
  return { pixelsPerSecond: S.pixelsPerSecond, scrollX: S.scrollX, headerWidth: TRACK_HEADER_WIDTH };
}

export function timeToX(time) {
  return tbTimeToX(time, viewport());
}

export function xToTime(x) {
  return tbXToTime(x, viewport());
}

/** Track under screen y (accounts for vertical scroll). */
export function trackAtY(y) {
  const list = tracks();
  const none = { track: null, relY: 0, inAutomationLane: false, inTakeLane: false, takeIndex: -1 };
  if (y < RULER_HEIGHT) return { ...none, index: -1 };
  const hit = trackIndexAt(layout(), y - RULER_HEIGHT + S.scrollY);
  if (hit.index >= list.length) return { ...none, index: list.length };
  // The gap below a track counts as the next track (as the old linear scan did).
  const index = hit.inTrack ? hit.index : hit.index + 1;
  if (index >= list.length) return { ...none, index: list.length };
  const relY = hit.inTrack ? hit.relY : 0;
  const t = list[index];
  const base = baseHeight(t);
  const lanesTop = takesTop(t);
  const inTakeLane = takesHeight(t) > 0 && relY >= lanesTop;
  return {
    track: t, index, relY,
    inAutomationLane: !!t.automationVisible && relY >= base && relY < base + AUTOMATION_LANE_HEIGHT,
    inTakeLane,
    takeIndex: inTakeLane ? Math.min(t.takes.length - 1, Math.floor((relY - lanesTop) / TAKE_LANE_HEIGHT)) : -1,
  };
}

/** The take clip under (x, y) in a take lane: {track, take, clip} (clip null on an empty part), or null. */
export function takeAtPos(x, y) {
  const { track, inTakeLane, takeIndex } = trackAtY(y);
  if (!track || !inTakeLane) return null;
  const take = track.takes[takeIndex];
  const time = xToTime(x);
  return { track, take, clip: take.clips.find(c => clipContains(c, time)) || null, time };
}

/**
 * Edge zone of `clip` at x: 'start' (trim the start) or 'end' (loop-extend / shorten).
 * Zones are RESIZE_HANDLE_WIDTH wide, narrower on short clips so the middle stays grabbable.
 */
export function clipEdgeAt(clip, x) {
  const x1 = timeToX(clip.startTime);
  const x2 = timeToX(clipEnd(clip));
  const zone = Math.min(RESIZE_HANDLE_WIDTH, (x2 - x1) / 3);
  if (x >= x2 - zone && x <= x2) return 'end';
  if (x >= x1 && x <= x1 + zone) return 'start';
  return null;
}

/** Screen y of the top of track `index`'s clips. */
export function clipTopY(index) {
  return RULER_HEIGHT + trackYOffset(index) + CLIP_PADDING - S.scrollY;
}

/** Fade handle positions (x) of a clip: at the explicit fade lengths from each end. */
export function fadeHandleXs(clip) {
  const { fadeIn, fadeOut } = clipEnvelope(clip, 0);
  return { in: timeToX(clip.startTime + fadeIn), out: timeToX(clipEnd(clip) - fadeOut) };
}

/** Fade handle ('in' | 'out') of the clip under (x, y), or null. Handles sit on the clip's top corners. */
export function fadeHandleAt(x, y) {
  const { track, index, inAutomationLane, inTakeLane } = trackAtY(y);
  if (!track || inAutomationLane || inTakeLane) return null;
  const top = clipTopY(index);
  if (y < top - 2 || y > top + FADE_HANDLE_BAND) return null;
  for (const clip of track.clips) {
    if (clip.missing) continue;
    const x1 = timeToX(clip.startTime);
    const x2 = timeToX(clipEnd(clip));
    if (x < x1 - FADE_HANDLE_GRAB || x > x2 + FADE_HANDLE_GRAB) continue;
    const h = fadeHandleXs(clip);
    const dIn = Math.abs(x - h.in);
    const dOut = Math.abs(x - h.out);
    if (dIn <= FADE_HANDLE_GRAB && dIn <= dOut) return { clip, which: 'in' };
    if (dOut <= FADE_HANDLE_GRAB) return { clip, which: 'out' };
  }
  return null;
}

export const CLIP_STATE_KEYS = ['startTime', 'offset', 'duration', 'loopCount', 'phase'];

export const clipPlacement = (c) => Object.fromEntries(CLIP_STATE_KEYS.map(k => [k, c[k] || 0]));

export const samePlacement = (a, b) => CLIP_STATE_KEYS.every(k => Math.abs((a[k] || 0) - (b[k] || 0)) < 1e-9);

export function clipAtPos(x, y) {
  const { track, inAutomationLane, inTakeLane } = trackAtY(y);
  if (!track || inAutomationLane || inTakeLane) return null;
  const time = xToTime(x);
  for (const clip of track.clips) {
    if (clipContains(clip, time)) return clip;
  }
  return null;
}

export const layoutCache = new Map(); // header height -> headerLayout (no allocation per frame)

export function layoutFor(h) {
  let L = layoutCache.get(h);
  if (!L) {
    L = headerLayout(h);
    layoutCache.set(h, L);
  }
  return L;
}

/** Which loop-region edge (if any) is within grabbing distance of ruler x. */
export function loopEdgeAt(x) {
  const r = doc.loopRegion;
  if (!r) return null;
  if (Math.abs(x - timeToX(r.start)) <= LOOP_EDGE_GRAB) return 'start';
  if (Math.abs(x - timeToX(r.end)) <= LOOP_EDGE_GRAB) return 'end';
  return null;
}

/** Width of marker i's flag: its name, but never running into the next marker. */
export function markerFlagWidth(i) {
  const { ctx } = S;
  const list = doc.markers;
  const m = list[i];
  const next = list[i + 1];
  const room = next ? (next.time - m.time) * S.pixelsPerSecond - 2 : Infinity;
  ctx.save();
  ctx.font = MARKER_FONT;
  const text = ctx.measureText(m.name).width;
  ctx.restore();
  return Math.max(10, Math.min(text + 10, room));
}

/** The marker whose flag is at canvas (x, y), or null (computed live, never from a stale frame). */
export function markerAt(x, y) {
  const { ctx } = S;
  if (!ctx || y < 0 || y > MARKER_LANE_H || x < TRACK_HEADER_WIDTH) return null;
  const list = doc.markers;
  for (let i = list.length - 1; i >= 0; i--) {
    const x1 = timeToX(list[i].time);
    if (x >= x1 - 3 && x <= x1 + markerFlagWidth(i)) return list[i];
  }
  return null;
}

/** Thin vertical scrollbar on the right when tracks overflow. */
export function vScrollThumb(displayH) {
  const viewH = displayH - RULER_HEIGHT;
  const total = contentHeight();
  if (total <= viewH) return null;
  const h = Math.max(24, (viewH / total) * viewH);
  const y = RULER_HEIGHT + (S.scrollY / (total - viewH)) * (viewH - h);
  return { y, h };
}

/** Header control under canvas x and track-relative y. */
export function headerControlAt(track, x, relY) {
  return headerHitTest(headerLayout(baseHeight(track)), x, relY);
}

export function headerVolumeAt(track, x) {
  const r = headerLayout(baseHeight(track)).volume;
  return Math.max(0, Math.min(1, (x - r.x) / r.w));
}

export function automationLaneBounds(trackIndex) {
  const autoY = RULER_HEIGHT + trackYOffset(trackIndex) + baseHeight(tracks()[trackIndex]);
  return { autoY, laneTop: autoY + 2, laneBottom: autoY + AUTOMATION_LANE_HEIGHT - 2 };
}

export function automationPointAtPos(x, y) {
  const list = tracks();
  for (let i = 0; i < list.length; i++) {
    const track = list[i];
    if (!track.automationVisible || track.automation.length === 0) continue;
    const { laneTop, laneBottom } = automationLaneBounds(i);
    const laneH = laneBottom - laneTop;
    for (let j = 0; j < track.automation.length; j++) {
      const p = track.automation[j];
      const px = timeToX(p.time);
      const py = laneBottom - p.value * laneH - S.scrollY;
      if (Math.hypot(x - px, y - py) <= 8) {
        return { track, trackIndex: i, pointIndex: j, point: p };
      }
    }
  }
  return null;
}

/** Automation value (0..1) for screen y inside a track's lane. */
export function automationValueAtY(trackIndex, y) {
  const { laneTop, laneBottom } = automationLaneBounds(trackIndex);
  const cy = y + S.scrollY;
  return Math.max(0, Math.min(1, (laneBottom - cy) / (laneBottom - laneTop)));
}

export function getCanvasPos(e) {
  const rect = S.canvas.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

/**
 * What is under a client (page) position? For context menus.
 * @returns {{area: 'header'|'clip'|'track'|'ruler'|'empty'|null, track?: object, clip?: object, time?: number}}
 */
export function hitTest(clientX, clientY) {
  if (!S.canvas) return { area: null };
  const r = S.canvas.getBoundingClientRect();
  const x = clientX - r.left;
  const y = clientY - r.top;
  if (x < 0 || y < 0 || x > r.width || y > r.height) return { area: null };
  if (y < RULER_HEIGHT) {
    if (x < TRACK_HEADER_WIDTH) return { area: null };
    return { area: 'ruler', time: Math.max(0, xToTime(x)), marker: markerAt(x, y) };
  }
  const { track, inTakeLane } = trackAtY(y);
  if (x < TRACK_HEADER_WIDTH) return track ? { area: 'header', track } : { area: 'empty' };
  const time = Math.max(0, xToTime(x));
  if (inTakeLane) {
    const hit = takeAtPos(x, y);
    return { area: 'take', track, take: hit.take, clip: hit.clip, time };
  }
  const clip = clipAtPos(x, y);
  if (clip) return { area: 'clip', track, clip, time };
  return track ? { area: 'track', track, time } : { area: 'empty', time };
}
