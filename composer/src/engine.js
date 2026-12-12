/**
 * Canvas-based DAW timeline: drawing and pointer interaction.
 * The document lives in store.js (every edit commits there); playback in audio/player.js.
 */

import { toast, dialogPrompt, showDialog } from './toast.js';
import {
  snapTime, timeToX as tbTimeToX, xToTime as tbXToTime, barDuration, beatDuration,
  DEFAULT_SNAP, isSnapDivision,
} from './model/timebase.js';
import { clipEnd, clipContains, contentEnd } from './model/loop.js';
import { trimStartFields } from './model/clipedit.js';
import { clipEnvelope, fadeGainAt, plainFadeProgress } from './model/fades.js';
import { planGroupMove, clipsInRect } from './model/selection.js';
import { copyClips, pastePlan } from './model/clipboard.js';
import { displayName } from './model/clipname.js';
import { buildTrackLayout, trackTop, trackIndexAt } from './model/tracklayout.js';
import { loopRegionAfterEdgeDrag, fadeLengthAt, loopCountAfterDrag } from './model/dragmath.js';
import { rulerTicks, isRulerMode } from './model/ruler.js';
import { clampZoom, fitZoom, followScrollX } from './model/view.js';
import { drawClipWaveform } from './view/waveform.js';
import { setOnPeaksReady } from './audio/peaks-source.js';
import { panLabel } from './model/mix.js';
import {
  headerLayout, headerHitTest, formatDb, panAfterDrag, clampTrackHeight, TRACK_HEIGHT_DEFAULT,
} from './model/trackheader.js';
import {
  doc, subscribe, commit, touch, setGestureFinisher, findTrack, findClip, moveClipToTrack, addClipFromLibrary,
  setTrackMute, setTrackSolo, toggleAutomationLane, addAutomationPoint, deleteAutomationPoint, renameTrack,
  removeTrack, setTrackPan, setTrackVolume, setLoopRegion, setClipFades, setTrackHeight,
  removeClips, duplicateClips, pasteClips, trackOfClip, sortMarkersInPlace,
} from './store.js';
import * as player from './audio/player.js';

// ── View state ───────────────────────────────────────────────────────────────
let pixelsPerSecond = 80;
let scrollX = 0;
let scrollY = 0; // vertical scroll of the track area (the ruler stays fixed)
let snapDivision = DEFAULT_SNAP; // 'bar' | '1/2' | '1/4' | '1/8' | '1/16' | 'off' (view pref)

// Interaction state
let mode = 'cursor';  // 'cursor' | 'move' | 'select'
// Clip selection is view state (never in the document or undo history).
let selection = new Set();   // selected clip ids
let primaryClipId = null;    // last clicked clip: what single-clip features act on
let selectedTrack = null;
let headerSelected = false;  // the last click was on a track header (paste goes there)
let clipboard = null;        // model/clipboard.js copyClips() result
let dragState = null;
let selectRegion = null; // { start, end }
let selectedAutomationPoint = null; // { trackId, pointIndex } or null
let hoveredAutomationPoint = null;  // { trackId, pointIndex } or null
let hoveredEdge = null;             // { clipId, edge: 'start' | 'end' } under the pointer (Move mode)
let hoveredClipId = null;           // clip under the pointer in Move mode (shows its fade handles)
let hoveredFade = null;             // { clipId, which: 'in' | 'out' } fade handle under the pointer
let rulerMode = 'bars'; // 'bars' | 'time' (view pref)
let followPlayhead = false; // auto-scroll while playing (view pref)
let onMarkerDblClick = null;
let onRulerModeChange = null;
let onTrackColorClick = null; // fn(track, clientX, clientY): open the colour palette
let onSelectCallback = null;
let onChangeCallback = null;
let clipDecorator = null; // features can draw extras (badges) on top of each clip

// Layout constants
const TRACK_HEIGHT = TRACK_HEIGHT_DEFAULT; // default; a track may carry its own `height`
const TRACK_HEADER_WIDTH = 160;
const TRACK_GAP = 2;
const RULER_HEIGHT = 40;
const MARKER_LANE_H = 15;  // top strip of the ruler: section marker flags
const LOOP_BAND_TOP = MARKER_LANE_H;
const CLIP_PADDING = 2;
const RESIZE_HANDLE_WIDTH = 8;
const LOOP_BAND_HEIGHT = 6;
const VSCROLL_WIDTH = 6;
const LOOP_EDGE_GRAB = 5;
const AUTOMATION_LANE_HEIGHT = 40;

// DOM elements
let container = null;
let canvas = null;    // static layer: ruler, tracks, clips, regions
let ctx = null;
let overlay = null;   // playhead layer, redrawn every frame during playback
let octx = null;
let drawQueued = false;
let overlayQueued = false;
let renderVersion = 0; // bumps on every static redraw
const drawListeners = []; // run after every static redraw (the minimap follows it)

const tracks = () => doc.tracks;

/** Height of a track's clip row (its header), without the automation lane. */
function baseHeight(track) {
  return track.height ? clampTrackHeight(track.height) : TRACK_HEIGHT;
}

function getTrackHeight(track) {
  return baseHeight(track) + (track.automationVisible ? AUTOMATION_LANE_HEIGHT : 0);
}

/** Height of everything below the ruler: tracks plus the "add track" drop zone. */
function contentHeight() {
  return trackYOffset(tracks().length) + TRACK_HEIGHT;
}

function viewHeight() {
  if (!canvas) return 0;
  return canvas.height / (window.devicePixelRatio || 1) - RULER_HEIGHT;
}

function maxScrollY() {
  return Math.max(0, contentHeight() - viewHeight());
}

function clampScrollY() {
  scrollY = Math.max(0, Math.min(maxScrollY(), scrollY));
}

// Track tops, rebuilt lazily after any change (document, view toggle, live drag, redraw).
let trackLayoutCache = null;
function invalidateLayout() { trackLayoutCache = null; }
function layout() {
  if (!trackLayoutCache) trackLayoutCache = buildTrackLayout(tracks(), getTrackHeight, TRACK_GAP);
  return trackLayoutCache;
}

function trackYOffset(index) {
  return trackTop(layout(), index);
}

/** Snap to the toolbar grid; `bypass` (Alt held during a drag) skips snapping. */
function snap(time, bypass = false) {
  return snapTime(time, { enabled: !bypass, division: snapDivision, bpm: doc.bpm, timeSignature: doc.timeSignature });
}

// ── Getters / Setters ────────────────────────────────────────────────────────
export function getTracks() { return doc.tracks; }
/** The clip single-clip features act on: the last clicked selected clip. */
export function getSelectedClip() {
  if (primaryClipId && selection.has(primaryClipId)) return findClip(primaryClipId);
  const last = [...selection].pop();
  return last ? findClip(last) : null;
}
/** Every selected clip, in track order then by start time. */
export function getSelectedClips() {
  const out = [];
  for (const t of doc.tracks) {
    for (const c of [...t.clips].sort((a, b) => a.startTime - b.startTime)) if (selection.has(c.id)) out.push(c);
  }
  return out;
}
export function getSelectedTrack() { return selectedTrack; }

function selectOnly(clip) {
  selection = new Set(clip ? [clip.id] : []);
  primaryClipId = clip ? clip.id : null;
}

function toggleSelected(clip) {
  if (selection.has(clip.id)) {
    selection.delete(clip.id);
    if (primaryClipId === clip.id) primaryClipId = [...selection].pop() ?? null;
  } else {
    selection.add(clip.id);
    primaryClipId = clip.id;
  }
}

/** Drop ids of clips that no longer exist (after undo, delete, ...). */
function pruneSelection() {
  selection = new Set([...selection].filter(id => findClip(id)));
  if (!selection.has(primaryClipId)) primaryClipId = [...selection].pop() ?? null;
}

export function selectAllClips() {
  selection = new Set(doc.tracks.flatMap(t => t.clips.map(c => c.id)));
  requestDraw();
  return selection.size;
}

export function clearSelection() {
  selectOnly(null);
  requestDraw();
}

/** Delete the selected clips (one undo step). */
export function deleteSelection() {
  const ids = [...selection];
  const n = ids.length ? removeClips(ids) : 0;
  pruneSelection();
  return n;
}

/** Duplicate the selection right after the group; the copies become the selection. */
export function duplicateSelection() {
  const copies = duplicateClips(getSelectedClips().map(c => c.id));
  if (copies.length) {
    selection = new Set(copies.map(c => c.id));
    primaryClipId = copies[copies.length - 1].id;
    requestDraw();
  }
  return copies.length;
}

/** Copy the selection to the clip clipboard. Returns how many clips were copied. */
export function copySelection() {
  const cb = copyClips(doc.tracks, [...selection]);
  if (cb) clipboard = cb;
  return cb ? cb.items.length : 0;
}

/** Copy, then delete the selection (one undo step). */
export function cutSelection() {
  const n = copySelection();
  if (n) {
    removeClips([...selection], n === 1 ? 'Cut clip' : `Cut ${n} clips`);
    pruneSelection();
  }
  return n;
}

export function hasClipboard() { return !!clipboard; }

/**
 * Paste the clipboard at timeline time `time` (snapped), keeping the copied layout:
 * onto the clicked track when a track header was selected last, else onto the tracks
 * the clips came from. Missing tracks are created. One undo step; selects the paste.
 */
export function pasteClipboard(time) {
  if (!clipboard) return 0;
  const list = tracks();
  let base = -1;
  if (headerSelected && selectedTrack) base = list.indexOf(selectedTrack);
  if (base < 0) base = list.findIndex(t => t.id === clipboard.sourceTrackId);
  if (base < 0 && selectedTrack) base = list.indexOf(selectedTrack);
  if (base < 0) base = 0;
  const plan = pastePlan(clipboard, { time: snap(time), baseTrackIndex: base, trackCount: list.length });
  const created = pasteClips(plan);
  if (created.length) {
    selection = new Set(created.map(c => c.id));
    primaryClipId = created[created.length - 1].id;
    requestDraw();
  }
  return created.length;
}

export function setMode(m) { mode = m; selectedAutomationPoint = null; hoveredAutomationPoint = null; requestDraw(); }
export function setSnapDivision(division) { snapDivision = isSnapDivision(division) ? division : DEFAULT_SNAP; }
export function getSnapDivision() { return snapDivision; }
export function getSnap() { return snap; }
export function getIsPlaying() { return player.isPlaying(); }
export function setOnSelect(cb) { onSelectCallback = cb; }
export function setOnChange(cb) { onChangeCallback = cb; }
/** fn(marker) on double-click of a marker flag (rename). */
export function setOnMarkerDblClick(cb) { onMarkerDblClick = cb; }
/** fn(mode) when the ruler corner toggles bars/time. */
export function setOnRulerModeChange(cb) { onRulerModeChange = cb; }
/** fn(track, clientX, clientY) when a track's colour strip is clicked. */
export function setOnTrackColorClick(cb) { onTrackColorClick = cb; }
export function getRulerMode() { return rulerMode; }
export function setRulerMode(m) { rulerMode = isRulerMode(m) ? m : 'bars'; requestDraw(); }

/** Replace the clip selection with `ids` (e.g. Select Section Clips). */
export function selectClips(ids) {
  selection = new Set(ids.filter(id => findClip(id)));
  primaryClipId = [...selection].pop() ?? null;
  requestDraw();
  return selection.size;
}
/** fn(ctx, clip, {x, y, w, h}) draws over a (non-missing) clip after the waveform and label. */
export function setClipDecorator(fn) { clipDecorator = fn; requestDraw(); }

export function play(fromTime) { player.play(fromTime); }
export function stopPlayback() { player.stop(); }
export function seek(time) { player.seek(time); }

export function deleteSelectedAutomationPoint() {
  if (!selectedAutomationPoint) return false;
  const { trackId, pointIndex } = selectedAutomationPoint;
  selectedAutomationPoint = null;
  return deleteAutomationPoint(trackId, pointIndex);
}

export function clearAutomationSelection() {
  selectedAutomationPoint = null;
  hoveredAutomationPoint = null;
  requestDraw();
}

export function zoomIn() {
  pixelsPerSecond = clampZoom(pixelsPerSecond * 1.3);
  requestDraw();
}
export function zoomOut() {
  pixelsPerSecond = clampZoom(pixelsPerSecond / 1.3);
  requestDraw();
}

/** Zoom so the whole arrangement fits the visible width, scrolled to the start. */
export function zoomToFit() {
  const viewW = getCanvasWidth() - TRACK_HEADER_WIDTH - VSCROLL_WIDTH - 16;
  pixelsPerSecond = fitZoom(contentEnd(doc.tracks), Math.max(50, viewW));
  scrollX = 0;
  requestDraw();
}

export function setFollowPlayhead(on) { followPlayhead = !!on; requestOverlay(); }
export function getFollowPlayhead() { return followPlayhead; }

export function getPixelsPerSecond() { return pixelsPerSecond; }
export function setPixelsPerSecond(pps) { pixelsPerSecond = pps; requestDraw(); }
export function getScrollX() { return scrollX; }
export function getScrollY() { return scrollY; }
export function setScrollY(y) { scrollY = y; clampScrollY(); requestDraw(); }
/** Vertical viewport as fractions of the track content: { top, bottom } in 0..1. */
export function getVerticalView() {
  const total = contentHeight();
  const viewH = viewHeight();
  if (!canvas || total <= 0) return { top: 0, bottom: 1 };
  return { top: scrollY / total, bottom: Math.min(1, (scrollY + viewH) / total) };
}
export function setScrollX(x) { scrollX = Math.max(0, x); requestDraw(); }
export function getCanvasWidth() { return canvas ? canvas.clientWidth : 800; }
export function getTrackHeaderWidth() { return TRACK_HEADER_WIDTH; }

export function getTotalDuration() {
  return Math.max(10, contentEnd(doc.tracks)); // minimum 10s
}

/** Reset view state for a new/loaded project. */
export function resetView() {
  selectOnly(null);
  selectedTrack = null;
  headerSelected = false;
  selectedAutomationPoint = null;
  hoveredAutomationPoint = null;
  selectRegion = null;
  dragState = null;
  requestDraw();
}

// Store events: redraw on change; re-resolve selection when the document is replaced.
subscribe('change', () => {
  invalidateLayout();
  requestDraw();
  if (onChangeCallback) onChangeCallback();
});
subscribe('applied', ({ reason }) => {
  invalidateLayout();
  dragState = null;
  selectedAutomationPoint = null;
  hoveredAutomationPoint = null;
  if (reason === 'history') {
    pruneSelection();
    selectedTrack = selectedTrack ? findTrack(selectedTrack.id) : null;
  } else {
    selectOnly(null);
    selectedTrack = null;
    selectRegion = null;
  }
});

// ── Drawing ──────────────────────────────────────────────────────────────────
function viewport() {
  return { pixelsPerSecond, scrollX, headerWidth: TRACK_HEADER_WIDTH };
}

function timeToX(time) {
  return tbTimeToX(time, viewport());
}

function xToTime(x) {
  return tbXToTime(x, viewport());
}

/** Track under screen y (accounts for vertical scroll). */
function trackAtY(y) {
  const list = tracks();
  if (y < RULER_HEIGHT) return { track: null, index: -1, relY: 0, inAutomationLane: false };
  const hit = trackIndexAt(layout(), y - RULER_HEIGHT + scrollY);
  if (hit.index >= list.length) return { track: null, index: list.length, relY: 0, inAutomationLane: false };
  // The gap below a track counts as the next track (as the old linear scan did).
  const index = hit.inTrack ? hit.index : hit.index + 1;
  if (index >= list.length) return { track: null, index: list.length, relY: 0, inAutomationLane: false };
  const relY = hit.inTrack ? hit.relY : 0;
  const t = list[index];
  return { track: t, index, relY, inAutomationLane: relY >= baseHeight(t) && t.automationVisible };
}

/**
 * Edge zone of `clip` at x: 'start' (trim the start) or 'end' (loop-extend / shorten).
 * Zones are RESIZE_HANDLE_WIDTH wide, narrower on short clips so the middle stays grabbable.
 */
function clipEdgeAt(clip, x) {
  const x1 = timeToX(clip.startTime);
  const x2 = timeToX(clipEnd(clip));
  const zone = Math.min(RESIZE_HANDLE_WIDTH, (x2 - x1) / 3);
  if (x >= x2 - zone && x <= x2) return 'end';
  if (x >= x1 && x <= x1 + zone) return 'start';
  return null;
}

const FADE_HANDLE_GRAB = 6;   // px around a fade handle
const FADE_HANDLE_BAND = 12;  // px from the clip top where fade handles are grabbed

/** Screen y of the top of track `index`'s clips. */
function clipTopY(index) {
  return RULER_HEIGHT + trackYOffset(index) + CLIP_PADDING - scrollY;
}

/** Fade handle positions (x) of a clip: at the explicit fade lengths from each end. */
function fadeHandleXs(clip) {
  const { fadeIn, fadeOut } = clipEnvelope(clip, 0);
  return { in: timeToX(clip.startTime + fadeIn), out: timeToX(clipEnd(clip) - fadeOut) };
}

/** Fade handle ('in' | 'out') of the clip under (x, y), or null. Handles sit on the clip's top corners. */
function fadeHandleAt(x, y) {
  const { track, index, inAutomationLane } = trackAtY(y);
  if (!track || inAutomationLane) return null;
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

const CLIP_STATE_KEYS = ['startTime', 'offset', 'duration', 'loopCount', 'phase'];
const clipPlacement = (c) => Object.fromEntries(CLIP_STATE_KEYS.map(k => [k, c[k] || 0]));
const samePlacement = (a, b) => CLIP_STATE_KEYS.every(k => Math.abs((a[k] || 0) - (b[k] || 0)) < 1e-9);

function clipAtPos(x, y) {
  const { track, inAutomationLane } = trackAtY(y);
  if (!track || inAutomationLane) return null;
  const time = xToTime(x);
  for (const clip of track.clips) {
    if (clipContains(clip, time)) return clip;
  }
  return null;
}

/** Schedule one redraw on the next animation frame (coalesces bursts of changes). */
export function requestDraw() {
  invalidateLayout();
  if (drawQueued || !canvas) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    draw();
  });
}

/** Schedule a redraw of the playhead layer only. */
function requestOverlay() {
  if (overlayQueued || !overlay) return;
  overlayQueued = true;
  requestAnimationFrame(() => {
    overlayQueued = false;
    drawOverlay();
  });
}

export function getRenderVersion() { return renderVersion; }
/** fn() runs after every static redraw of the timeline. */
export function addDrawListener(fn) { drawListeners.push(fn); }

const overlayListeners = [];
let trackMeterPainter = null;
const layoutCache = new Map(); // header height -> headerLayout (no allocation per frame)

function layoutFor(h) {
  let L = layoutCache.get(h);
  if (!L) {
    L = headerLayout(h);
    layoutCache.set(h, L);
  }
  return L;
}

/**
 * fn(now) runs at the start of every overlay frame (≈ every animation frame while
 * playing, once on stop/seek). Returning true asks for a meter repaint this frame.
 */
export function addOverlayListener(fn) { overlayListeners.push(fn); }
/** fn(octx, track, x, y, w, h) paints a track's level meter into its header well. */
export function setTrackMeterPainter(fn) { trackMeterPainter = fn; }

/** Header column of the overlay: the level meters, repainted at ≤ 30 fps or when forced. */
function paintMeters(displayH) {
  octx.clearRect(0, RULER_HEIGHT, TRACK_HEADER_WIDTH, displayH - RULER_HEIGHT);
  if (!trackMeterPainter) return;
  octx.save();
  octx.beginPath();
  octx.rect(0, RULER_HEIGHT, TRACK_HEADER_WIDTH, displayH - RULER_HEIGHT);
  octx.clip();
  const list = tracks();
  let top = RULER_HEIGHT - scrollY;
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    const h = baseHeight(t);
    const m = layoutFor(h).meter;
    if (m && top + m.y + m.h > RULER_HEIGHT && top + m.y < displayH) trackMeterPainter(octx, t, m.x, top + m.y, m.w, m.h);
    top += getTrackHeight(t) + TRACK_GAP;
    if (top > displayH) break;
  }
  octx.restore();
}

function drawOverlay(force = false) {
  if (!overlay || !octx) return;
  const dpr = window.devicePixelRatio || 1;
  const displayW = overlay.width / dpr;
  const displayH = overlay.height / dpr;
  const now = performance.now();
  let meters = force;
  for (let i = 0; i < overlayListeners.length; i++) {
    if (overlayListeners[i](now)) meters = true;
  }
  // Listeners throttle themselves (≤ 30 fps), so a request is always honoured.
  if (meters) paintMeters(displayH);
  // Follow playhead: page the view when the playhead leaves it.
  if (followPlayhead && player.isPlaying() && !dragState) {
    const next = followScrollX({
      playhead: player.getPlayhead(), pixelsPerSecond, scrollX,
      viewWidth: displayW - TRACK_HEADER_WIDTH - VSCROLL_WIDTH,
    });
    if (next != null && Math.abs(next - scrollX) > 0.5) {
      scrollX = next;
      draw(); // repaints the overlay too
      return;
    }
  }
  // Playhead layer: everything right of the headers.
  octx.clearRect(TRACK_HEADER_WIDTH, 0, displayW - TRACK_HEADER_WIDTH, displayH);
  octx.clearRect(0, 0, TRACK_HEADER_WIDTH, RULER_HEIGHT);
  const phX = timeToX(player.getPlayhead());
  if (phX < TRACK_HEADER_WIDTH || phX > displayW) return;
  octx.strokeStyle = '#fff';
  octx.lineWidth = 1;
  octx.beginPath();
  octx.moveTo(Math.round(phX) + 0.5, 0);
  octx.lineTo(Math.round(phX) + 0.5, displayH);
  octx.stroke();
  octx.fillStyle = '#fff';
  octx.beginPath();
  octx.moveTo(phX - 5, 0);
  octx.lineTo(phX + 5, 0);
  octx.lineTo(phX, 8);
  octx.fill();
}

function draw() {
  if (!canvas || !ctx) return;
  renderVersion++;
  try {
    drawStatic();
  } finally {
    for (const fn of drawListeners) {
      try { fn(); } catch (e) { console.error('draw listener failed:', e); }
    }
  }
}

function drawStatic() {
  const dpr = window.devicePixelRatio || 1;
  const displayW = canvas.width / dpr;
  const displayH = canvas.height / dpr;
  const list = tracks();

  ctx.clearRect(0, 0, displayW, displayH);
  clampScrollY();

  // Track area: clipped below the ruler, shifted by the vertical scroll.
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, RULER_HEIGHT, displayW, displayH - RULER_HEIGHT);
  ctx.clip();
  ctx.translate(0, -scrollY);

  drawBarLines(displayW);

  for (let i = 0; i < list.length; i++) {
    const top = RULER_HEIGHT + trackYOffset(i);
    if (top - scrollY > displayH || top + getTrackHeight(list[i]) - scrollY < RULER_HEIGHT) continue;
    drawTrack(list[i], i, displayW);
  }

  // "Add Track" drop zone
  const addTrackY = RULER_HEIGHT + trackYOffset(list.length);
  ctx.fillStyle = '#111';
  ctx.globalAlpha = 0.3;
  ctx.fillRect(TRACK_HEADER_WIDTH, addTrackY, displayW - TRACK_HEADER_WIDTH, TRACK_HEIGHT);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#8b91a3';
  ctx.font = '12px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Drop clip here to add new track', displayW / 2 + TRACK_HEADER_WIDTH / 2, addTrackY + TRACK_HEIGHT / 2 + 4);
  ctx.restore();

  drawRuler(displayW);
  drawLoopRegion(displayW, displayH);
  drawMarkers(displayW, displayH);
  drawVScrollbar(displayW, displayH);

  // Rubber band (Move mode on empty timeline)
  if (dragState?.type === 'rubber') {
    const d = dragState;
    const x1 = timeToX(Math.min(d.t0, d.t1));
    const x2 = timeToX(Math.max(d.t0, d.t1));
    const y1 = Math.max(RULER_HEIGHT, Math.min(d.y0, d.y1) - scrollY);
    const y2 = Math.max(RULER_HEIGHT, Math.max(d.y0, d.y1) - scrollY);
    ctx.fillStyle = 'rgba(77, 171, 247, 0.12)';
    ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
    ctx.strokeStyle = '#4dabf7';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(x1 + 0.5, y1 + 0.5, x2 - x1, y2 - y1);
    ctx.setLineDash([]);
  }

  // Select region being dragged (becomes the loop region on release)
  if (selectRegion && selectRegion.end !== selectRegion.start) {
    const a = Math.min(selectRegion.start, selectRegion.end);
    const b = Math.max(selectRegion.start, selectRegion.end);
    const x1 = timeToX(a);
    const x2 = timeToX(b);
    ctx.fillStyle = 'rgba(76, 175, 130, 0.15)';
    ctx.fillRect(x1, RULER_HEIGHT, x2 - x1, displayH - RULER_HEIGHT);
    ctx.strokeStyle = '#4caf82';
    ctx.lineWidth = 1;
    ctx.strokeRect(x1, RULER_HEIGHT, x2 - x1, displayH - RULER_HEIGHT);
  }

  drawOverlay(true); // playhead and meters follow scroll/zoom changes too
}

/** Loop region: band + edge handles on the ruler, tint over the tracks (stronger when looping). */
function drawLoopRegion(displayW, displayH) {
  const r = doc.loopRegion;
  if (!r) return;
  const x1 = Math.max(TRACK_HEADER_WIDTH, timeToX(r.start));
  const x2 = Math.min(displayW, timeToX(r.end));
  if (x2 <= TRACK_HEADER_WIDTH || x1 >= displayW) return;
  const on = player.isLoopEnabled();
  ctx.fillStyle = on ? 'rgba(251, 188, 4, 0.10)' : 'rgba(251, 188, 4, 0.04)';
  ctx.fillRect(x1, RULER_HEIGHT, x2 - x1, displayH - RULER_HEIGHT);
  ctx.fillStyle = on ? 'rgba(251, 188, 4, 0.55)' : 'rgba(251, 188, 4, 0.25)';
  ctx.fillRect(x1, LOOP_BAND_TOP, x2 - x1, LOOP_BAND_HEIGHT);
  ctx.fillStyle = on ? '#fbbc04' : '#8a6d1a';
  for (const x of [timeToX(r.start), timeToX(r.end)]) {
    if (x < TRACK_HEADER_WIDTH || x > displayW) continue;
    ctx.fillRect(x - 1, LOOP_BAND_TOP, 2, RULER_HEIGHT - LOOP_BAND_TOP);
    ctx.globalAlpha = 0.5;
    ctx.fillRect(x - 0.5, RULER_HEIGHT, 1, displayH - RULER_HEIGHT);
    ctx.globalAlpha = 1;
  }
}

/** Which loop-region edge (if any) is within grabbing distance of ruler x. */
function loopEdgeAt(x) {
  const r = doc.loopRegion;
  if (!r) return null;
  if (Math.abs(x - timeToX(r.start)) <= LOOP_EDGE_GRAB) return 'start';
  if (Math.abs(x - timeToX(r.end)) <= LOOP_EDGE_GRAB) return 'end';
  return null;
}

function drawRuler(displayW) {
  ctx.fillStyle = '#0d0d1a';
  ctx.fillRect(0, 0, displayW, RULER_HEIGHT);
  ctx.fillStyle = '#121a2e';
  ctx.fillRect(TRACK_HEADER_WIDTH, 0, displayW - TRACK_HEADER_WIDTH, MARKER_LANE_H);

  // Corner: lane captions and the ruler mode (click toggles bars / time).
  ctx.fillStyle = '#121a30';
  ctx.fillRect(0, 0, TRACK_HEADER_WIDTH, RULER_HEIGHT);
  ctx.fillStyle = '#a3abbd';
  ctx.font = '11px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('Markers', 10, MARKER_LANE_H - 3);
  ctx.fillText(rulerMode === 'bars' ? 'Bars ⇄ Time' : 'Time ⇄ Bars', 10, RULER_HEIGHT - 6);

  ctx.strokeStyle = '#333';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, RULER_HEIGHT - 0.5);
  ctx.lineTo(displayW, RULER_HEIGHT - 0.5);
  ctx.stroke();

  const ticks = rulerTicks({
    mode: rulerMode, bpm: doc.bpm, timeSignature: doc.timeSignature, pixelsPerSecond,
    t0: xToTime(TRACK_HEADER_WIDTH), t1: xToTime(displayW),
  });
  ctx.font = '11px sans-serif';
  ctx.textAlign = 'left';
  for (const tk of ticks) {
    const x = Math.round(timeToX(tk.time)) + 0.5;
    if (x < TRACK_HEADER_WIDTH) continue;
    ctx.strokeStyle = tk.major ? '#8b93a7' : '#4a5068';
    ctx.beginPath();
    ctx.moveTo(x, tk.major ? RULER_HEIGHT - 13 : RULER_HEIGHT - 5);
    ctx.lineTo(x, RULER_HEIGHT);
    ctx.stroke();
    if (tk.label) {
      ctx.fillStyle = tk.major ? '#d0d5e0' : '#959db0';
      ctx.fillText(tk.label, x + 3, RULER_HEIGHT - 4);
    }
  }
}

/**
 * Section markers: a coloured flag with the name in the ruler's top strip and a thin line
 * through the tracks. Flags never run into the next marker. Records hit boxes.
 */
function drawMarkers(displayW, displayH) {
  const list = doc.markers;
  if (!list.length) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(TRACK_HEADER_WIDTH, 0, displayW - TRACK_HEADER_WIDTH, displayH);
  ctx.clip();
  ctx.font = MARKER_FONT;
  ctx.textAlign = 'left';
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    const x = timeToX(m.time);
    if (x > displayW) break;
    const w = markerFlagWidth(i);
    if (x + w < TRACK_HEADER_WIDTH) continue;
    const dragging = dragState?.type === 'marker' && dragState.marker === m;
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = m.color;
    ctx.fillRect(Math.round(x), MARKER_LANE_H, 1, displayH - MARKER_LANE_H);
    ctx.globalAlpha = 1;
    ctx.fillRect(x, 1, w, MARKER_LANE_H - 2);
    if (dragging) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, 1.5, w - 1, MARKER_LANE_H - 3);
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, 0, w - 2, MARKER_LANE_H);
    ctx.clip();
    ctx.fillStyle = '#0d0d1a';
    ctx.fillText(m.name, x + 4, MARKER_LANE_H - 3.5);
    ctx.restore();
  }
  ctx.restore();
}

const MARKER_FONT = 'bold 11px sans-serif';

/** Width of marker i's flag: its name, but never running into the next marker. */
function markerFlagWidth(i) {
  const list = doc.markers;
  const m = list[i];
  const next = list[i + 1];
  const room = next ? (next.time - m.time) * pixelsPerSecond - 2 : Infinity;
  ctx.save();
  ctx.font = MARKER_FONT;
  const text = ctx.measureText(m.name).width;
  ctx.restore();
  return Math.max(10, Math.min(text + 10, room));
}

/** The marker whose flag is at canvas (x, y), or null (computed live, never from a stale frame). */
function markerAt(x, y) {
  if (!ctx || y < 0 || y > MARKER_LANE_H || x < TRACK_HEADER_WIDTH) return null;
  const list = doc.markers;
  for (let i = list.length - 1; i >= 0; i--) {
    const x1 = timeToX(list[i].time);
    if (x >= x1 - 3 && x <= x1 + markerFlagWidth(i)) return list[i];
  }
  return null;
}

/** Bar lines behind the tracks (content coordinates). */
function drawBarLines(displayW) {
  if (!doc.bpm) return;
  const barDur = barDuration(doc.bpm, doc.timeSignature);
  const startBar = Math.floor(xToTime(TRACK_HEADER_WIDTH) / barDur);
  const endBar = Math.ceil(xToTime(displayW) / barDur);
  const bottom = RULER_HEIGHT + trackYOffset(tracks().length);
  const beat = beatDuration(doc.bpm, doc.timeSignature);
  if (beat * pixelsPerSecond >= 14) {
    // Faint beat lines when zoomed in.
    ctx.strokeStyle = '#262b3d';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let b = Math.max(0, startBar); b <= endBar; b++) {
      for (let k = 1; k < doc.timeSignature[0]; k++) {
        const x = Math.round(timeToX(b * barDur + k * beat)) + 0.5;
        if (x < TRACK_HEADER_WIDTH) continue;
        ctx.moveTo(x, RULER_HEIGHT);
        ctx.lineTo(x, bottom);
      }
    }
    ctx.stroke();
  }
  ctx.strokeStyle = '#444';
  ctx.lineWidth = 1;
  for (let b = Math.max(0, startBar); b <= endBar; b++) {
    const x = timeToX(b * barDur);
    if (x < TRACK_HEADER_WIDTH) continue;
    ctx.beginPath();
    ctx.moveTo(x, RULER_HEIGHT);
    ctx.lineTo(x, RULER_HEIGHT + trackYOffset(tracks().length));
    ctx.stroke();
  }
}

/** Thin vertical scrollbar on the right when tracks overflow. */
function vScrollThumb(displayH) {
  const viewH = displayH - RULER_HEIGHT;
  const total = contentHeight();
  if (total <= viewH) return null;
  const h = Math.max(24, (viewH / total) * viewH);
  const y = RULER_HEIGHT + (scrollY / (total - viewH)) * (viewH - h);
  return { y, h };
}

function drawVScrollbar(displayW, displayH) {
  const thumb = vScrollThumb(displayH);
  if (!thumb) return;
  ctx.fillStyle = 'rgba(255,255,255,0.05)';
  ctx.fillRect(displayW - VSCROLL_WIDTH, RULER_HEIGHT, VSCROLL_WIDTH, displayH - RULER_HEIGHT);
  ctx.fillStyle = dragState?.type === 'vscroll' ? 'rgba(77,171,247,0.8)' : 'rgba(255,255,255,0.25)';
  ctx.fillRect(displayW - VSCROLL_WIDTH + 1, thumb.y, VSCROLL_WIDTH - 2, thumb.h);
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** A header toggle button: label centred, filled with `on` colour when active. */
function drawToggle(r, y, label, active, onFill, onText = '#111') {
  roundRect(r.x + 0.5, y + r.y + 0.5, r.w - 1, r.h - 1, 3);
  ctx.fillStyle = active ? onFill : '#1d2540';
  ctx.fill();
  ctx.strokeStyle = active ? onFill : '#3d4870';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = active ? onText : '#c9cfdc';
  ctx.font = 'bold 11px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(label, r.x + r.w / 2, y + r.y + r.h / 2 + 4);
}

/**
 * Track header: colour strip + swatch (palette), name, delete, M / S / Auto toggles,
 * pan knob with L/C/R readout, volume bar with dB readout, meter well (levels are drawn
 * on the overlay), and a grip on the bottom edge for resizing.
 */
function drawHeader(track, y) {
  const h = baseHeight(track);
  const L = headerLayout(h);
  ctx.fillStyle = track === selectedTrack ? '#1e2a4a' : '#111828';
  ctx.fillRect(0, y, TRACK_HEADER_WIDTH, h);
  ctx.fillStyle = track.color;
  ctx.fillRect(0, y, L.strip.w - 1, h);
  roundRect(L.swatch.x + 3, y + L.swatch.y + 3, L.swatch.w - 6, L.swatch.h - 6, 3);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Name (truncated to fit)
  ctx.fillStyle = track.mute ? '#8b91a3' : '#e0e0e0';
  ctx.font = 'bold 12px sans-serif';
  ctx.textAlign = 'left';
  let name = track.name;
  if (ctx.measureText(name).width > L.name.w) {
    while (name.length > 1 && ctx.measureText(`${name}…`).width > L.name.w) name = name.slice(0, -1);
    name = `${name}…`;
  }
  ctx.fillText(name, L.name.x, y + L.name.y + 14);

  // Delete
  ctx.fillStyle = '#a3a8b8';
  ctx.font = '15px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('×', L.del.x + L.del.w / 2, y + L.del.y + 15);

  drawToggle(L.mute, y, 'M', track.mute, '#f59f00');
  drawToggle(L.solo, y, 'S', track.solo, '#40c057');
  drawToggle(L.auto, y, 'Auto', track.automationVisible, '#339af0');
  if (track.automation.length > 0) {
    ctx.fillStyle = track.automationVisible ? '#fff' : '#5fd39a';
    ctx.beginPath();
    ctx.arc(L.auto.x + L.auto.w - 5, y + L.auto.y + 5, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Pan knob: arc from the top to the pan position (±135°).
  const pan = track.pan || 0;
  const cx = L.pan.x + L.pan.w / 2;
  const cy = y + L.pan.y + L.pan.h / 2;
  const top = -Math.PI / 2;
  const ang = top + pan * (Math.PI * 0.75);
  ctx.beginPath();
  ctx.arc(cx, cy, 9, 0, Math.PI * 2);
  ctx.fillStyle = '#1d2540';
  ctx.fill();
  ctx.strokeStyle = '#3d4870';
  ctx.lineWidth = 1;
  ctx.stroke();
  if (pan !== 0) {
    ctx.beginPath();
    ctx.arc(cx, cy, 9, Math.min(top, ang), Math.max(top, ang));
    ctx.strokeStyle = track.color;
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(ang) * 8, cy + Math.sin(ang) * 8);
  ctx.strokeStyle = '#e0e0e0';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#c9cfdc';
  ctx.font = '11px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(panLabel(pan), L.panLabel.x + 1, y + L.panLabel.y + 14);

  // Volume bar + dB readout
  const v = L.volume;
  const barY = y + v.y + v.h / 2 - 3;
  roundRect(v.x, barY, v.w, 6, 3);
  ctx.fillStyle = '#2a3150';
  ctx.fill();
  const fillW = v.w * Math.max(0, Math.min(1, track.volume));
  if (fillW > 0) {
    roundRect(v.x, barY, fillW, 6, 3);
    ctx.fillStyle = track.color;
    ctx.fill();
  }
  ctx.fillStyle = '#e0e0e0';
  ctx.fillRect(v.x + fillW - 1, barY - 4, 2, 14);
  ctx.fillStyle = '#c9cfdc';
  ctx.font = '11px sans-serif';
  ctx.fillText(formatDb(track.volume), L.dbLabel.x, y + L.dbLabel.y + 14);

  // Meter well (overlay draws the level)
  if (L.meter) {
    ctx.fillStyle = '#0a0e1a';
    ctx.fillRect(L.meter.x, y + L.meter.y, L.meter.w, L.meter.h);
  }

  // Resize grip on the bottom edge
  ctx.fillStyle = dragState?.type === 'height' && dragState.track === track ? '#4dabf7' : '#2c3557';
  ctx.fillRect(TRACK_HEADER_WIDTH / 2 - 12, y + h - 3, 24, 2);
}

/** Header control under canvas x and track-relative y. */
function headerControlAt(track, x, relY) {
  return headerHitTest(headerLayout(baseHeight(track)), x, relY);
}

function headerVolumeAt(track, x) {
  const r = headerLayout(baseHeight(track)).volume;
  return Math.max(0, Math.min(1, (x - r.x) / r.w));
}

const HEADER_TITLES = {
  color: 'Track colour', delete: 'Delete track', mute: 'Mute', solo: 'Solo', auto: 'Show / hide the volume automation lane',
  pan: 'Pan: drag up/down, double-click to centre', volume: 'Volume: click or drag, double-click for 0 dB',
  resize: 'Drag to resize the track, double-click to reset', name: 'Double-click to rename, right-click for track actions',
};

function drawTrack(track, index, displayW) {
  const y = RULER_HEIGHT + trackYOffset(index);

  drawHeader(track, y);

  // Track body background
  ctx.fillStyle = '#0d0d1a';
  ctx.fillRect(TRACK_HEADER_WIDTH, y, displayW - TRACK_HEADER_WIDTH, baseHeight(track));

  for (const clip of track.clips) {
    drawClip(clip, track, y);
  }

  if (track.automationVisible) {
    const autoY = y + baseHeight(track);
    ctx.strokeStyle = '#333';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, autoY);
    ctx.lineTo(displayW, autoY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, autoY, TRACK_HEADER_WIDTH, AUTOMATION_LANE_HEIGHT);
    ctx.fillStyle = '#74c0fc';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('Volume', 10, autoY + 15);
    ctx.fillStyle = '#a3a8b8';
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('100%', TRACK_HEADER_WIDTH - 8, autoY + 13);
    ctx.fillText('0%', TRACK_HEADER_WIDTH - 8, autoY + AUTOMATION_LANE_HEIGHT - 4);
    ctx.textAlign = 'left';

    ctx.fillStyle = '#0a0f1a';
    ctx.fillRect(TRACK_HEADER_WIDTH, autoY, displayW - TRACK_HEADER_WIDTH, AUTOMATION_LANE_HEIGHT);

    drawAutomationEnvelope(track, autoY, displayW);
  }

  ctx.strokeStyle = '#222';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, y + getTrackHeight(track));
  ctx.lineTo(displayW, y + getTrackHeight(track));
  ctx.stroke();
}

function drawClip(clip, track, trackY) {
  const x1 = timeToX(clip.startTime);
  const x2 = timeToX(clipEnd(clip));
  const clipW = x2 - x1;
  if (clipW < 1) return;
  // Off screen horizontally: skip all of it (fills, waveform, fade curve, label, badges).
  if (x2 < TRACK_HEADER_WIDTH || x1 > canvas.width / (window.devicePixelRatio || 1)) return;

  const isSelected = selection.has(clip.id);
  const clipY = trackY + CLIP_PADDING;
  const clipH = baseHeight(track) - CLIP_PADDING * 2;

  if (clip.missing) {
    drawMissingClip(clip, x1, clipY, clipW, clipH, isSelected);
    return;
  }

  ctx.save();
  if (clip.mute) ctx.globalAlpha = 0.35; // muted clip: dimmed, labelled below
  ctx.fillStyle = isSelected ? '#1e3a5f' : '#141e30';
  ctx.fillRect(x1, clipY, clipW, clipH);

  ctx.strokeStyle = isSelected ? '#4dabf7' : track.color;
  ctx.lineWidth = isSelected ? 2 : 1;
  ctx.strokeRect(x1, clipY, clipW, clipH);
  if (isSelected) {
    // Selected: bright top bar on top of the blue outline (reads at any zoom, with many clips).
    ctx.fillStyle = 'rgba(77, 171, 247, 0.85)';
    ctx.fillRect(x1, clipY, clipW, 3);
  }

  // Waveform (cached bitmap per pass and zoom) + loop pass dividers
  const dpr = window.devicePixelRatio || 1;
  const viewRight = canvas.width / dpr;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x1, clipY, clipW, clipH);
  ctx.clip();
  drawClipWaveform(ctx, clip, {
    x: x1, y: clipY, h: clipH, pps: pixelsPerSecond, color: track.color,
    viewLeft: TRACK_HEADER_WIDTH, viewRight, dpr,
  });
  const passW = clip.duration * pixelsPerSecond;
  if (passW >= 4) {
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    const originX = x1 - (clip.phase || 0) * pixelsPerSecond; // pass boundaries, phase-shifted
    for (let i = 1; originX + i * passW < x2 - 0.5; i++) {
      const lx = originX + i * passW;
      if (lx <= x1 + 0.5 || lx < TRACK_HEADER_WIDTH || lx > viewRight) continue;
      ctx.moveTo(lx, clipY);
      ctx.lineTo(lx, clipY + clipH);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();

  drawEdgeHandles(clip, x1, x2, clipY, clipH, isSelected);
  drawFades(clip, x1, x2, clipY, clipH, isSelected); // fade handles sit on top of the edge zones

  if (clipW > 40) {
    ctx.fillStyle = '#e0e0e0';
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'left';
    const name = (clip.mute ? '[muted] ' : '') + displayName(clip.filename, clip.meta);
    const maxChars = Math.floor((clipW - 10) / 6);
    const shown = name.length > maxChars ? name.slice(0, maxChars - 2) + '..' : name;
    ctx.fillText(shown, x1 + 4, clipY + 12);
  }

  ctx.restore();

  if (clipDecorator) {
    ctx.save();
    try { clipDecorator(ctx, clip, { x: x1, y: clipY, w: clipW, h: clipH }); } finally { ctx.restore(); }
  }
}

/**
 * Fade curves (equal-power, model/fades.js) shaded over the waveform, plus the corner
 * handles in Move mode for the hovered or selected clip.
 */
function drawFades(clip, x1, x2, y, h, isSelected) {
  const len = clipEnd(clip) - clip.startTime;
  // Explicit fades only (no de-click), including partial fades left by a split.
  const env = clipEnvelope(clip, 0);
  const drawCurve = (fromT, toT) => {
    const xa = timeToX(clip.startTime + fromT);
    const xb = timeToX(clip.startTime + toT);
    const steps = Math.max(2, Math.min(64, Math.ceil(xb - xa)));
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const tau = fromT + ((toT - fromT) * i) / steps;
      pts.push([timeToX(clip.startTime + tau), y + h * (1 - fadeGainAt(tau, env))]);
    }
    ctx.beginPath();
    ctx.moveTo(pts[0][0], y);
    for (const [px, py] of pts) ctx.lineTo(px, py);
    ctx.lineTo(pts[pts.length - 1][0], y);
    ctx.closePath();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.fill();
    ctx.beginPath();
    pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
    ctx.strokeStyle = 'rgba(255, 210, 127, 0.9)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  };
  ctx.save();
  ctx.beginPath();
  ctx.rect(x1, y, x2 - x1, h);
  ctx.clip();
  if (env.fadeIn > 0) drawCurve(0, env.inEnd);
  if (env.fadeOut > 0) drawCurve(env.outStart, len);
  ctx.restore();

  const dragging = dragState?.type === 'fade' && dragState.clip === clip;
  if (mode !== 'move' || !(isSelected || hoveredClipId === clip.id || dragging)) return;
  const hx = fadeHandleXs(clip);
  for (const which of ['in', 'out']) {
    const lit = (hoveredFade?.clipId === clip.id && hoveredFade.which === which) || (dragging && dragState.which === which);
    const cx = Math.max(x1 + 3, Math.min(x2 - 3, hx[which]));
    ctx.fillStyle = lit ? '#ffd27f' : 'rgba(255, 210, 127, 0.7)';
    ctx.strokeStyle = '#0d1b2a';
    ctx.lineWidth = 1;
    ctx.fillRect(cx - 3.5, y, 7, 7);
    ctx.strokeRect(cx - 3.5, y, 7, 7);
  }
  if (dragging) {
    const v = dragState.which === 'in' ? (clip.fadeIn || 0) : (clip.fadeOut || 0);
    ctx.fillStyle = '#ffd27f';
    ctx.font = '11px sans-serif';
    ctx.textAlign = dragState.which === 'in' ? 'left' : 'right';
    const label = v >= 1 ? `${v.toFixed(2)} s` : `${Math.round(v * 1000)} ms`;
    ctx.fillText(label, dragState.which === 'in' ? hx.in + 6 : hx.out - 6, y + 20);
  }
}

/**
 * Edge affordances: the right edge is the loop/resize handle (always shown), the left
 * edge a trim bracket that appears on hover in Move mode. The hovered zone lights up.
 */
function drawEdgeHandles(clip, x1, x2, y, h, isSelected) {
  const zone = Math.min(RESIZE_HANDLE_WIDTH, (x2 - x1) / 3);
  const hover = hoveredEdge?.clipId === clip.id ? hoveredEdge.edge : null;
  const active = dragState && dragState.clip === clip
    ? (dragState.type === 'trimStart' ? 'start' : dragState.type === 'loop' ? 'end' : null) : null;
  const lit = active || hover;

  ctx.fillStyle = lit === 'end' ? '#9fd4ff' : isSelected ? '#4dabf7' : 'rgba(255,255,255,0.3)';
  ctx.fillRect(x2 - zone, y, zone, h);
  if (lit === 'end' && zone >= 6) {
    // Loop arrow: the right edge repeats the audio.
    ctx.fillStyle = '#0d1b2a';
    ctx.font = 'bold 9px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('↻', x2 - zone / 2, y + h / 2 + 3);
  }
  if (lit === 'start' || (mode === 'move' && isSelected)) {
    // Trim bracket: the left edge cuts the start.
    ctx.fillStyle = lit === 'start' ? '#ffd27f' : 'rgba(255, 210, 127, 0.45)';
    ctx.fillRect(x1, y, Math.max(2, zone / 3), h);
    ctx.fillRect(x1, y, zone, 2);
    ctx.fillRect(x1, y + h - 2, zone, 2);
  }
}

/** Placeholder for a clip whose audio file could not be loaded: red hatching + filename. */
function drawMissingClip(clip, x1, y, w, h, isSelected) {
  ctx.save();
  ctx.fillStyle = '#2a0d14';
  ctx.fillRect(x1, y, w, h);
  ctx.beginPath();
  ctx.rect(x1, y, w, h);
  ctx.clip();
  ctx.strokeStyle = 'rgba(233, 69, 96, 0.45)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let hx = x1 - h; hx < x1 + w; hx += 10) {
    ctx.moveTo(hx, y + h);
    ctx.lineTo(hx + h, y);
  }
  ctx.stroke();
  ctx.fillStyle = '#ffb3c0';
  ctx.font = 'bold 11px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('MISSING', x1 + 4, y + 12);
  ctx.font = '11px sans-serif';
  ctx.fillText(clip.filename, x1 + 4, y + 26);
  ctx.restore();
  ctx.strokeStyle = isSelected ? '#4dabf7' : '#e94560';
  ctx.lineWidth = isSelected ? 2 : 1;
  ctx.strokeRect(x1, y, w, h);
}

function automationLaneBounds(trackIndex) {
  const autoY = RULER_HEIGHT + trackYOffset(trackIndex) + baseHeight(tracks()[trackIndex]);
  return { autoY, laneTop: autoY + 2, laneBottom: autoY + AUTOMATION_LANE_HEIGHT - 2 };
}

function drawAutomationEnvelope(track, autoY, displayW) {
  const points = track.automation;
  const laneTop = autoY + 2;
  const laneBottom = autoY + AUTOMATION_LANE_HEIGHT - 2;
  const laneH = laneBottom - laneTop;
  const valueToY = (val) => laneBottom - val * laneH;

  if (points.length === 0) {
    ctx.fillStyle = '#8b91a3';
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Click to add points (Move mode)', (TRACK_HEADER_WIDTH + displayW) / 2, autoY + AUTOMATION_LANE_HEIGHT / 2 + 3);
    ctx.textAlign = 'left';
    return;
  }

  ctx.beginPath();
  const startX = Math.max(TRACK_HEADER_WIDTH, timeToX(0));
  ctx.moveTo(startX, laneBottom);
  if (points[0].time > 0) ctx.lineTo(startX, valueToY(points[0].value));
  for (const p of points) ctx.lineTo(timeToX(p.time), valueToY(p.value));
  ctx.lineTo(displayW, valueToY(points[points.length - 1].value));
  ctx.lineTo(displayW, laneBottom);
  ctx.closePath();
  ctx.fillStyle = 'rgba(76, 175, 130, 0.1)';
  ctx.fill();

  ctx.beginPath();
  if (points[0].time > 0) ctx.moveTo(startX, valueToY(points[0].value));
  else ctx.moveTo(timeToX(points[0].time), valueToY(points[0].value));
  for (const p of points) ctx.lineTo(timeToX(p.time), valueToY(p.value));
  ctx.lineTo(displayW, valueToY(points[points.length - 1].value));
  ctx.strokeStyle = '#4caf82';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const px = timeToX(p.time);
    const py = valueToY(p.value);
    const isSelected = selectedAutomationPoint?.trackId === track.id && selectedAutomationPoint?.pointIndex === i;
    const isHovered = hoveredAutomationPoint?.trackId === track.id && hoveredAutomationPoint?.pointIndex === i;
    const radius = (isHovered || isSelected) ? 6 : 4;

    ctx.beginPath();
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    ctx.fillStyle = isHovered ? '#5fc98e' : '#4caf82';
    ctx.fill();

    if (isSelected) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    if (isHovered || (dragState?.type === 'automation' && dragState.trackId === track.id && dragState.pointIndex === i)) {
      ctx.fillStyle = '#e0e0e0';
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.round(p.value * 100)}%`, px, py - 10);
      ctx.textAlign = 'left';
    }
  }
}

function automationPointAtPos(x, y) {
  const list = tracks();
  for (let i = 0; i < list.length; i++) {
    const track = list[i];
    if (!track.automationVisible || track.automation.length === 0) continue;
    const { laneTop, laneBottom } = automationLaneBounds(i);
    const laneH = laneBottom - laneTop;
    for (let j = 0; j < track.automation.length; j++) {
      const p = track.automation[j];
      const px = timeToX(p.time);
      const py = laneBottom - p.value * laneH - scrollY;
      if (Math.hypot(x - px, y - py) <= 8) {
        return { track, trackIndex: i, pointIndex: j, point: p };
      }
    }
  }
  return null;
}

/** Automation value (0..1) for screen y inside a track's lane. */
function automationValueAtY(trackIndex, y) {
  const { laneTop, laneBottom } = automationLaneBounds(trackIndex);
  const cy = y + scrollY;
  return Math.max(0, Math.min(1, (laneBottom - cy) / (laneBottom - laneTop)));
}

// ── Pointer interaction ──────────────────────────────────────────────────────
function setupInteraction() {
  canvas.addEventListener('mousedown', onMouseDown);
  canvas.addEventListener('mousemove', onHover);
  canvas.addEventListener('mouseleave', () => {
    if ((hoveredEdge || hoveredClipId || hoveredFade) && !dragState) {
      hoveredEdge = null;
      hoveredClipId = null;
      hoveredFade = null;
      requestDraw();
    }
  });
  window.addEventListener('mousemove', onDragMove);
  window.addEventListener('mouseup', onMouseUp);
  // A drag whose mouseup never arrives (alt-tab, a system dialog) ends instead of
  // following the pointer with no button held.
  window.addEventListener('blur', () => { if (dragState) onMouseUp({}); });
  // Commits, undo and redo from elsewhere end the drag first (see store setGestureFinisher).
  setGestureFinisher(() => { if (dragState) onMouseUp({}); });
  canvas.addEventListener('dblclick', onDblClick);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('wheel', onWheel, { passive: false });

  canvas.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  canvas.addEventListener('drop', onDrop);
}

function getCanvasPos(e) {
  const rect = canvas.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/** Ask, then delete a track (undoable). */
export function confirmDeleteTrack(track) {
  const n = track.clips.length;
  showDialog('Delete track', `Delete <b>${escapeHtml(track.name)}</b>${n ? ` and its ${n} clip(s)` : ''}? You can undo this with Ctrl+Z.`, [
    { label: 'Cancel', action: () => {} },
    {
      label: 'Delete', primary: true, action: () => {
        if (selectedTrack?.id === track.id) selectedTrack = null;
        removeTrack(track.id);
        pruneSelection();
      },
    },
  ]);
}

/**
 * What is under a client (page) position? For context menus.
 * @returns {{area: 'header'|'clip'|'track'|'ruler'|'empty'|null, track?: object, clip?: object, time?: number}}
 */
export function hitTest(clientX, clientY) {
  if (!canvas) return { area: null };
  const r = canvas.getBoundingClientRect();
  const x = clientX - r.left;
  const y = clientY - r.top;
  if (x < 0 || y < 0 || x > r.width || y > r.height) return { area: null };
  if (y < RULER_HEIGHT) {
    if (x < TRACK_HEADER_WIDTH) return { area: null };
    return { area: 'ruler', time: Math.max(0, xToTime(x)), marker: markerAt(x, y) };
  }
  const { track } = trackAtY(y);
  if (x < TRACK_HEADER_WIDTH) return track ? { area: 'header', track } : { area: 'empty' };
  const time = Math.max(0, xToTime(x));
  const clip = clipAtPos(x, y);
  if (clip) return { area: 'clip', track, clip, time };
  return track ? { area: 'track', track, time } : { area: 'empty', time };
}

function onMouseDown(e) {
  const pos = getCanvasPos(e);
  // Only the left button seeks, drags or draws. A right-click still selects the clip
  // under it (the context menu acts on the selection); middle/back/forward do nothing.
  const left = e.button === 0;
  if (!left && e.button !== 2) return;

  // Vertical scrollbar
  const displayH = canvas.height / (window.devicePixelRatio || 1);
  const thumb = vScrollThumb(displayH);
  if (left && thumb && pos.y >= RULER_HEIGHT && pos.x >= canvas.width / (window.devicePixelRatio || 1) - VSCROLL_WIDTH - 2) {
    if (pos.y < thumb.y || pos.y > thumb.y + thumb.h) {
      // Page jump towards the click
      scrollY += (pos.y < thumb.y ? -1 : 1) * viewHeight() * 0.9;
      clampScrollY();
    }
    dragState = { type: 'vscroll', startY: pos.y, startScroll: scrollY, thumbH: vScrollThumb(displayH).h };
    requestDraw();
    return;
  }

  // Ruler corner: toggle bars / time.
  if (pos.x < TRACK_HEADER_WIDTH && pos.y < RULER_HEIGHT) {
    if (left) {
      setRulerMode(rulerMode === 'bars' ? 'time' : 'bars');
      if (onRulerModeChange) onRulerModeChange(rulerMode);
    }
    return;
  }

  // Track header clicks (mute/solo/volume/automation lane)
  if (pos.x < TRACK_HEADER_WIDTH) {
    const { track, relY } = trackAtY(pos.y);
    headerSelected = !!track;
    if (track && e.button === 0) {
      selectedTrack = track;
      const control = headerControlAt(track, pos.x, relY);
      if (control === 'resize') {
        dragState = { type: 'height', track, startY: pos.y, startH: baseHeight(track), before: track.height };
      } else if (control === 'color') {
        if (onTrackColorClick) onTrackColorClick(track, e.clientX, e.clientY);
      } else if (control === 'delete') {
        confirmDeleteTrack(track);
      } else if (control === 'mute') {
        setTrackMute(track.id, !track.mute);
      } else if (control === 'solo') {
        setTrackSolo(track.id, !track.solo);
      } else if (control === 'volume') {
        track.volume = headerVolumeAt(track, pos.x);
        dragState = { type: 'volume', track };
        touch();
      } else if (control === 'pan') {
        // Knob: drag up turns right, down turns left (no jump on click).
        dragState = { type: 'pan', track, startY: pos.y, startPan: track.pan || 0, moved: false };
      } else if (control === 'auto') {
        toggleAutomationLane(track.id);
      }
      requestDraw();
    } else if (track) {
      selectedTrack = track;
      requestDraw();
    }
    return;
  }

  headerSelected = false;

  // Ruler: drag a loop edge, otherwise seek (and start a region in Select mode)
  if (pos.y < RULER_HEIGHT) {
    if (!left) return;
    const marker = markerAt(pos.x, pos.y);
    if (marker) {
      // Drag a marker (snapped, Alt: free); a click without moving seeks to it.
      dragState = { type: 'marker', marker, before: marker.time, grabDX: pos.x - timeToX(marker.time), startX: pos.x, moved: false };
      requestDraw();
      return;
    }
    const edge = pos.y >= MARKER_LANE_H ? loopEdgeAt(pos.x) : null;
    if (edge) {
      dragState = { type: 'loopEdge', edge, before: { ...doc.loopRegion } };
      return;
    }
    const time = xToTime(pos.x);
    seek(time);
    if (mode === 'select') {
      selectRegion = { start: time, end: time };
    }
    return;
  }

  // Automation point interaction (Move mode)
  if (mode === 'move') {
    const autoHit = automationPointAtPos(pos.x, pos.y);
    if (autoHit) {
      if (e.button === 2) {
        const sel = selectedAutomationPoint;
        if (sel?.trackId === autoHit.track.id) {
          // Deleting a point shifts the later ones down: keep the selection on the same point.
          if (sel.pointIndex === autoHit.pointIndex) selectedAutomationPoint = null;
          else if (sel.pointIndex > autoHit.pointIndex) sel.pointIndex -= 1;
        }
        deleteAutomationPoint(autoHit.track.id, autoHit.pointIndex);
        return;
      }
      selectedAutomationPoint = { trackId: autoHit.track.id, pointIndex: autoHit.pointIndex };
      selectOnly(null);
      dragState = { type: 'automation', trackId: autoHit.track.id, pointIndex: autoHit.pointIndex, moved: false };
      requestDraw();
      return;
    }

    const { track: clickTrack, index: clickIndex, inAutomationLane } = trackAtY(pos.y);
    if (left && clickTrack && inAutomationLane) {
      const time = snap(xToTime(pos.x), e.altKey);
      const newIdx = addAutomationPoint(clickTrack.id, time, automationValueAtY(clickIndex, pos.y));
      selectedAutomationPoint = { trackId: clickTrack.id, pointIndex: newIdx };
      selectOnly(null);
      requestDraw();
      return;
    }
  }

  // Clear automation selection when clicking elsewhere
  if (selectedAutomationPoint) {
    const { inAutomationLane } = trackAtY(pos.y);
    if (!inAutomationLane) selectedAutomationPoint = null;
  }

  const clip = clipAtPos(pos.x, pos.y);
  const { track } = trackAtY(pos.y);

  if (!left) {
    // Right-click: the menu acts on the whole selection if the clip is part of it.
    if (clip && selection.has(clip.id)) primaryClipId = clip.id;
    else selectOnly(clip);
    selectedTrack = track;
    requestDraw();
    return;
  }

  // Shift/Ctrl-click toggles a clip in the selection (any mode), nothing else.
  if (clip && (e.shiftKey || e.ctrlKey || e.metaKey)) {
    toggleSelected(clip);
    selectedTrack = track;
    requestDraw();
    return;
  }

  if (mode === 'cursor') {
    seek(xToTime(pos.x));
    selectOnly(clip);
    selectedTrack = track;
  } else if (mode === 'move') {
    selectedTrack = track;
    const fade = fadeHandleAt(pos.x, pos.y);
    if (fade) {
      if (!selection.has(fade.clip.id)) selectOnly(fade.clip);
      dragState = {
        type: 'fade', clip: fade.clip, which: fade.which, before: { in: fade.clip.fadeIn || 0, out: fade.clip.fadeOut || 0 },
        progress: { fadeInFrom: fade.clip.fadeInFrom, fadeInTo: fade.clip.fadeInTo, fadeOutFrom: fade.clip.fadeOutFrom, fadeOutTo: fade.clip.fadeOutTo },
      };
    } else if (clip) {
      const wasSelected = selection.has(clip.id);
      if (wasSelected) primaryClipId = clip.id;
      else selectOnly(clip);
      const edge = clipEdgeAt(clip, pos.x);
      if (edge === 'end') {
        dragState = { type: 'loop', clip, originalLoopCount: clip.loopCount, startX: pos.x };
      } else if (edge === 'start') {
        dragState = {
          type: 'trimStart', clip, orig: clipPlacement(clip), grabDX: pos.x - timeToX(clip.startTime), startX: pos.x,
        };
      } else {
        // Drag the whole selection; a click without moving selects just this clip.
        const list = tracks();
        const items = getSelectedClips().map(c => ({
          clip: c, startTime: c.startTime, trackIndex: list.indexOf(trackOfClip(c.id)),
        }));
        dragState = {
          type: 'move', clip, items, offsetX: pos.x - timeToX(clip.startTime), anchorStart: clip.startTime,
          anchorTrack: list.indexOf(track), trackDelta: 0, startX: pos.x, startY: pos.y, moved: false,
          collapseOnClick: wasSelected && selection.size > 1,
        };
      }
    } else {
      // Empty timeline in Move mode: rubber-band selection (Shift/Ctrl adds to it).
      const additive = e.shiftKey || e.ctrlKey || e.metaKey;
      if (!additive) selectOnly(null);
      const t = Math.max(0, xToTime(pos.x));
      dragState = {
        type: 'rubber', base: new Set(selection), t0: t, t1: t, y0: pos.y + scrollY, y1: pos.y + scrollY,
      };
    }
  } else if (mode === 'select') {
    selectRegion = { start: xToTime(pos.x), end: xToTime(pos.x) };
    selectOnly(clip);
    selectedTrack = track;
  }
  requestDraw();
}

function onDragMove(e) {
  if (!canvas) return;
  const pos = getCanvasPos(e);

  // Every drag starts with the left button: if it is no longer held, the mouseup was lost.
  if (dragState && !(e.buttons & 1)) {
    onMouseUp(e);
    return;
  }
  if (dragState) {
    if (dragState.type === 'move') {
      const d = dragState;
      if (!d.moved && Math.abs(pos.x - d.startX) < 3 && Math.abs(pos.y - d.startY) < 3) return;
      d.moved = true;
      // The group's leftmost clip snaps (Alt: free); tracks change only if all targets exist.
      const { track: hoverTrack, index: hoverIndex } = trackAtY(pos.y);
      const list = tracks();
      const plan = planGroupMove(d.items, {
        rawTimeDelta: xToTime(pos.x - d.offsetX) - d.anchorStart,
        rawTrackDelta: hoverTrack ? hoverIndex - d.anchorTrack : d.trackDelta,
        trackCount: list.length,
        snap: (t) => snap(t, e.altKey),
        lastTrackDelta: d.trackDelta,
      });
      d.trackDelta = plan.trackDelta;
      for (const it of d.items) {
        it.clip.startTime = it.startTime + plan.timeDelta;
        const target = list[it.trackIndex + plan.trackDelta];
        if (target && target.id !== it.clip.trackId) moveClipToTrack(it.clip.id, target.id);
      }
      selectedTrack = list[d.anchorTrack + plan.trackDelta] || selectedTrack;
      touch();
    } else if (dragState.type === 'rubber') {
      const d = dragState;
      d.t1 = Math.max(0, xToTime(pos.x));
      d.y1 = pos.y + scrollY;
      const rowAt = (contentY) => {
        const { index } = trackAtY(Math.max(RULER_HEIGHT, contentY - scrollY));
        return Math.max(0, Math.min(tracks().length - 1, index));
      };
      selection = new Set([...d.base, ...clipsInRect(tracks(), { t0: d.t0, t1: d.t1, trackFrom: rowAt(d.y0), trackTo: rowAt(d.y1) })]);
      primaryClipId = [...selection].pop() ?? null;
      requestDraw();
    } else if (dragState.type === 'loop') {
      // The end snaps to the grid (Alt: free). Minimum 0.5 s, no maximum: audio loops to fill.
      const c = dragState.clip;
      c.loopCount = loopCountAfterDrag(c, dragState.originalLoopCount, (pos.x - dragState.startX) / pixelsPerSecond,
        Math.abs(pos.x - dragState.startX) >= 3, (t) => snap(t, e.altKey));
      touch();
    } else if (dragState.type === 'fade') {
      // Fade length follows the pointer (not snapped); fades never overlap.
      const c = dragState.clip;
      const len = fadeLengthAt(c, clipEnd(c), dragState.which, xToTime(pos.x));
      if (dragState.which === 'in') c.fadeIn = len;
      else c.fadeOut = len;
      // A dragged fade becomes a plain fade (a partial fade from a split loses its progress).
      const changed = dragState.which === 'in' ? c.fadeIn !== dragState.before.in : c.fadeOut !== dragState.before.out;
      Object.assign(c, dragState.progress, changed ? plainFadeProgress(dragState.which) : {});
      touch();
    } else if (dragState.type === 'trimStart') {
      // The start follows the pointer (snapped, Alt: free); the end and the audio stay put.
      const c = dragState.clip;
      if (Math.abs(pos.x - dragState.startX) < 3) {
        Object.assign(c, dragState.orig);
      } else {
        const newStart = snap(xToTime(pos.x - dragState.grabDX), e.altKey);
        Object.assign(c, trimStartFields({ ...c, ...dragState.orig }, newStart));
      }
      touch();
    } else if (dragState.type === 'automation') {
      const track = findTrack(dragState.trackId);
      const pt = track?.automation[dragState.pointIndex];
      if (pt) {
        pt.time = Math.max(0, snap(xToTime(pos.x), e.altKey));
        pt.value = automationValueAtY(tracks().indexOf(track), pos.y);
        dragState.moved = true;
        touch();
      }
    } else if (dragState.type === 'volume') {
      dragState.track.volume = headerVolumeAt(dragState.track, pos.x);
      touch();
    } else if (dragState.type === 'pan') {
      const d = dragState;
      if (!d.moved && Math.abs(pos.y - d.startY) < 2) return;
      d.moved = true;
      d.track.pan = panAfterDrag(d.startPan, pos.y - d.startY);
      touch();
    } else if (dragState.type === 'height') {
      const d = dragState;
      d.track.height = clampTrackHeight(d.startH + (pos.y - d.startY));
      touch();
    } else if (dragState.type === 'vscroll') {
      const track = viewHeight() - dragState.thumbH;
      if (track > 0) {
        scrollY = dragState.startScroll + ((pos.y - dragState.startY) / track) * maxScrollY();
        clampScrollY();
      }
      requestDraw();
    } else if (dragState.type === 'marker') {
      const d = dragState;
      if (!d.moved && Math.abs(pos.x - d.startX) < 3) return;
      d.moved = true;
      d.marker.time = snap(Math.max(0, xToTime(pos.x - d.grabDX)), e.altKey);
      touch();
    } else if (dragState.type === 'loopEdge') {
      const t = snap(Math.max(0, xToTime(pos.x)), e.altKey);
      doc.loopRegion = loopRegionAfterEdgeDrag(dragState.before, dragState.edge, t, doc.loopRegion);
      touch();
    }
  } else if (selectRegion && mode === 'select' && e.buttons & 1) {
    selectRegion.end = xToTime(pos.x);
    requestDraw();
  }
}

/** Hover tooltip: the full file name of the clip under the pointer (labels are shortened). */
function updateClipTooltip(pos) {
  const clip = pos.x >= TRACK_HEADER_WIDTH && pos.y >= RULER_HEIGHT ? clipAtPos(pos.x, pos.y) : null;
  const title = clip ? clip.filename : '';
  if (canvas.title !== title) canvas.title = title;
}

function onHover(e) {
  if (dragState) return;
  const pos = getCanvasPos(e);
  updateClipTooltip(pos);
  if (pos.y < RULER_HEIGHT && pos.x >= TRACK_HEADER_WIDTH) {
    const marker = markerAt(pos.x, pos.y);
    if (marker) canvas.title = `${marker.name}: drag to move, double-click to rename, right-click for section actions`;
    canvas.style.cursor = marker ? 'grab' : (pos.y >= MARKER_LANE_H && loopEdgeAt(pos.x)) ? 'ew-resize' : 'pointer';
    return;
  }
  if (pos.y < RULER_HEIGHT) {
    canvas.style.cursor = 'pointer';
    return;
  }
  if (pos.x < TRACK_HEADER_WIDTH) {
    const { track, relY } = trackAtY(pos.y);
    const control = track ? headerControlAt(track, pos.x, relY) : null;
    canvas.style.cursor = control === 'resize' || control === 'pan' ? 'ns-resize' : control && control !== 'name' ? 'pointer' : 'default';
    const title = control ? HEADER_TITLES[control] : '';
    if (canvas.title !== title) canvas.title = title;
    return;
  }
  const autoHit = (mode === 'move') ? automationPointAtPos(pos.x, pos.y) : null;
  const prevHover = hoveredAutomationPoint;
  if (autoHit) {
    hoveredAutomationPoint = { trackId: autoHit.track.id, pointIndex: autoHit.pointIndex };
    canvas.style.cursor = 'pointer';
  } else {
    hoveredAutomationPoint = null;
    if (mode === 'move') {
      const fade = fadeHandleAt(pos.x, pos.y);
      const clip = fade ? fade.clip : clipAtPos(pos.x, pos.y);
      const edge = clip && !fade ? clipEdgeAt(clip, pos.x) : null;
      const hoverKey = () => `${hoveredEdge?.clipId}:${hoveredEdge?.edge}:${hoveredClipId}:${hoveredFade?.clipId}:${hoveredFade?.which}`;
      const prev = hoverKey();
      hoveredEdge = edge ? { clipId: clip.id, edge } : null;
      hoveredClipId = clip ? clip.id : null;
      hoveredFade = fade ? { clipId: fade.clip.id, which: fade.which } : null;
      if (prev !== hoverKey()) requestDraw();
      if (fade) {
        // Fade handles: diagonal cursors following the fade's slope.
        canvas.style.cursor = fade.which === 'in' ? 'nwse-resize' : 'nesw-resize';
      } else if (clip) {
        // Left edge: trim (column cursor); right edge: loop-extend / shorten (arrows).
        canvas.style.cursor = edge === 'start' ? 'col-resize' : edge === 'end' ? 'ew-resize' : 'grab';
      } else {
        const { inAutomationLane } = trackAtY(pos.y);
        canvas.style.cursor = inAutomationLane ? 'crosshair' : 'default';
      }
    } else {
      if (hoveredEdge || hoveredClipId || hoveredFade) {
        hoveredEdge = null;
        hoveredClipId = null;
        hoveredFade = null;
        requestDraw();
      }
      canvas.style.cursor = mode === 'cursor' ? 'default' : 'crosshair';
    }
  }
  if (prevHover?.trackId !== hoveredAutomationPoint?.trackId || prevHover?.pointIndex !== hoveredAutomationPoint?.pointIndex) {
    requestDraw();
  }
}

function onMouseUp(e) {
  if (dragState) {
    const d = dragState;
    dragState = null;
    if (d.type === 'automation') {
      const track = findTrack(d.trackId);
      if (track) {
        const point = track.automation[d.pointIndex];
        track.automation.sort((a, b) => a.time - b.time);
        if (selectedAutomationPoint?.trackId === track.id) {
          selectedAutomationPoint.pointIndex = track.automation.indexOf(point);
        }
      }
      if (d.moved) commit('Move automation point');
    } else if (d.type === 'move') {
      if (d.moved) commit(d.items.length === 1 ? 'Move clip' : `Move ${d.items.length} clips`);
      else if (d.collapseOnClick) selectOnly(d.clip);
    } else if (d.type === 'loop') {
      commit('Resize clip');
    } else if (d.type === 'trimStart') {
      if (!samePlacement(d.clip, d.orig)) commit('Trim clip start');
    } else if (d.type === 'fade') {
      if ((d.clip.fadeIn || 0) !== d.before.in || (d.clip.fadeOut || 0) !== d.before.out) {
        commit(d.which === 'in' ? 'Fade in' : 'Fade out');
      }
    } else if (d.type === 'volume') {
      commit('Track volume'); // one gesture = one undo step (never merged with the next)
    } else if (d.type === 'pan') {
      if (d.moved) commit('Track pan');
    } else if (d.type === 'height') {
      if (d.track.height === TRACK_HEIGHT && d.before === undefined) delete d.track.height;
      if (d.track.height !== d.before) commit('Track height');
    } else if (d.type === 'loopEdge') {
      commit('Adjust loop region');
    } else if (d.type === 'marker') {
      if (d.moved && Math.abs(d.marker.time - d.before) > 1e-9) {
        sortMarkersInPlace();
        commit('Move marker');
      } else {
        d.marker.time = d.before;
        if (!d.moved) seek(d.marker.time);
      }
    }
    requestDraw();
  }
  if (selectRegion && mode === 'select') {
    const a = Math.min(selectRegion.start, selectRegion.end);
    const b = Math.max(selectRegion.start, selectRegion.end);
    selectRegion = null;
    // A drag (not a click) sets the loop region, snapped to bars when snap is on.
    if ((b - a) * pixelsPerSecond >= 4) {
      let start = snap(a, e.altKey);
      let end = snap(b, e.altKey);
      if (end - start < 0.05) { start = Math.max(0, a); end = b; }
      setLoopRegion({ start, end });
      if (onSelectCallback) onSelectCallback(start, end);
    }
    requestDraw();
  }
}

function onDblClick(e) {
  const pos = getCanvasPos(e);
  // Double-click a fade handle (Move mode): remove that fade.
  if (mode === 'move' && pos.x >= TRACK_HEADER_WIDTH && pos.y >= RULER_HEIGHT) {
    const fade = fadeHandleAt(pos.x, pos.y);
    if (fade) {
      if (fade.which === 'in' && fade.clip.fadeIn > 0) setClipFades(fade.clip.id, { fadeIn: 0 }, 'Remove fade in');
      if (fade.which === 'out' && fade.clip.fadeOut > 0) setClipFades(fade.clip.id, { fadeOut: 0 }, 'Remove fade out');
      return;
    }
  }
  // Double-click a marker flag: rename it.
  if (pos.y < MARKER_LANE_H && pos.x >= TRACK_HEADER_WIDTH) {
    const marker = markerAt(pos.x, pos.y);
    if (marker && onMarkerDblClick) onMarkerDblClick(marker);
    return;
  }
  // Double-click inside the loop band on the ruler clears the loop region.
  if (pos.y < RULER_HEIGHT && pos.x >= TRACK_HEADER_WIDTH && doc.loopRegion) {
    const t = xToTime(pos.x);
    if (t >= doc.loopRegion.start && t <= doc.loopRegion.end) setLoopRegion(null);
    return;
  }
  if (pos.x < TRACK_HEADER_WIDTH) {
    const { track, relY } = trackAtY(pos.y);
    if (!track) return;
    const control = headerControlAt(track, pos.x, relY);
    if (control === 'resize') {
      setTrackHeight(track.id, null);
    } else if (control === 'pan') {
      setTrackPan(track.id, 0, { label: 'Reset track pan' });
    } else if (control === 'volume') {
      setTrackVolume(track.id, 1, { label: 'Reset track volume' });
    } else if (control === 'name') {
      promptRenameTrack(track);
    }
  }
}

export function promptRenameTrack(track) {
  dialogPrompt('Track name:', track.name).then(name => {
    if (name && name.trim()) renameTrack(track.id, name.trim());
  });
}

/**
 * Wheel: Ctrl = zoom; Shift = horizontal; plain = vertical when the tracks overflow,
 * otherwise horizontal. Horizontal trackpad deltas always scroll horizontally.
 */
function onWheel(e) {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    if (e.deltaY < 0) zoomIn();
    else zoomOut();
    return;
  }
  let dx = e.deltaX;
  let dy = e.deltaY;
  if (e.shiftKey && dx === 0) { dx = dy; dy = 0; }
  if (dy !== 0 && maxScrollY() === 0) { dx += dy; dy = 0; }
  scrollX = Math.max(0, scrollX + dx);
  scrollY += dy;
  clampScrollY();
  requestDraw();
}

let fileDropHandler = null;
/** fn(files, {track, startTime}) handles audio files dropped from the operating system. */
export function setFileDropHandler(fn) { fileDropHandler = fn; }

async function onDrop(e) {
  e.preventDefault();
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length && !e.dataTransfer.types.includes('application/json')) {
    if (!fileDropHandler) return;
    const pos = getCanvasPos(e);
    const { track } = trackAtY(pos.y);
    await fileDropHandler(files, { track, startTime: snap(Math.max(0, xToTime(pos.x)), e.altKey) });
    return;
  }
  let clipData;
  try {
    clipData = JSON.parse(e.dataTransfer.getData('application/json'));
  } catch { return; }
  if (!clipData?.filename) return;

  const pos = getCanvasPos(e);
  const startTime = snap(Math.max(0, xToTime(pos.x)), e.altKey);
  const { track, index } = trackAtY(pos.y);
  if (track || index >= tracks().length) await placeLibraryClip(clipData, track, startTime);
}

/**
 * Put a sidebar clip (drag payload) on `track` at `startTime`, or on a new track when
 * `track` is null. One undo step; reports the result in a toast.
 */
async function placeLibraryClip(clipData, track, startTime) {
  const meta = {};
  if (clipData.meta && typeof clipData.meta === 'object') Object.assign(meta, clipData.meta); // e.g. midi, prompt, seed
  if (clipData.bpm != null) meta.bpm = clipData.bpm;
  if (clipData.key) meta.key = clipData.key;
  try {
    if (track) {
      const placed = await addClipFromLibrary({ trackId: track.id, filename: clipData.filename, startTime, meta });
      toast(`Added to ${track.name}`, 'success', 2000);
      return placed;
    }
    const name = displayName(clipData.filename, clipData.meta || {}).slice(0, 20);
    const placed = await addClipFromLibrary({ newTrackName: name, filename: clipData.filename, startTime, meta });
    toast(`New track: ${placed.track.name}`, 'success', 2000);
    return placed;
  } catch (err) {
    if (err.stale) toast(`Not added: ${err.message}`, 'warning', 4000);
    else toast(`Failed to load ${clipData.filename}: ${err.message}`, 'error');
    return null;
  }
}

/**
 * Insert a sidebar clip without dragging (double-click, Shift+Enter): at the snapped
 * playhead, on the track selected last (its header or one of its clips), else on a new track.
 * The new clip becomes the selection.
 */
/** Place an imported or library clip on `track` (null: a new track) at `startTime`. */
export function placeClipAt(clipData, track, startTime) {
  return placeLibraryClip(clipData, track && doc.tracks.includes(track) ? track : null, Math.max(0, startTime));
}

export async function insertClipAtPlayhead(clipData) {
  if (!clipData?.filename) return null;
  const track = selectedTrack && doc.tracks.includes(selectedTrack) ? selectedTrack : null;
  const placed = await placeLibraryClip(clipData, track, snap(Math.max(0, player.getPlayhead())));
  if (placed) {
    selectOnly(placed.clip);
    selectedTrack = placed.track;
    requestDraw();
  }
  return placed;
}

// ── Init ─────────────────────────────────────────────────────────────────────
export function initEngine(containerEl) {
  container = containerEl;

  canvas = document.createElement('canvas');
  canvas.id = 'timeline-canvas';
  overlay = document.createElement('canvas');
  overlay.id = 'timeline-overlay';
  container.innerHTML = '';
  container.appendChild(canvas);
  container.appendChild(overlay);
  ctx = canvas.getContext('2d');
  octx = overlay.getContext('2d');

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const rect = container.getBoundingClientRect();
    const h = Math.max(120, rect.height);
    for (const [c, c2d] of [[canvas, ctx], [overlay, octx]]) {
      c.width = rect.width * dpr;
      c.height = h * dpr;
      c.style.width = rect.width + 'px';
      c.style.height = h + 'px';
      c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    draw();
  }

  new ResizeObserver(resize).observe(container);
  resize();

  // During playback only the playhead layer repaints.
  player.setOnTick(requestOverlay);
  setOnPeaksReady(requestDraw);
  setupInteraction();
}
