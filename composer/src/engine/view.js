/** Public view API: mode, snap, zoom, scroll, ruler mode, follow, callbacks and transport shortcuts. */
import * as player from '../audio/player.js';
import { contentEnd } from '../model/loop.js';
import { isRulerMode } from '../model/ruler.js';
import { DEFAULT_SNAP, isSnapDivision } from '../model/timebase.js';
import { clampZoom, fitZoom } from '../model/view.js';
import { doc } from '../store.js';
import { TRACK_HEADER_WIDTH, VSCROLL_WIDTH } from './constants.js';
import { clampScrollY, contentHeight, snap, viewHeight } from './geometry.js';
import { requestDraw, requestOverlay } from './render.js';
import { selectOnly } from './selection.js';
import { S } from './state.js';

export function getTracks() { return doc.tracks; }

export function setMode(m) { S.mode = m; S.selectedAutomationPoint = null; S.hoveredAutomationPoint = null; requestDraw(); }

export function setSnapDivision(division) { S.snapDivision = isSnapDivision(division) ? division : DEFAULT_SNAP; }

export function getSnapDivision() { return S.snapDivision; }

export function getSnap() { return snap; }

export function getIsPlaying() { return player.isPlaying(); }

export function setOnSelect(cb) { S.onSelectCallback = cb; }

export function setOnChange(cb) { S.onChangeCallback = cb; }

/** fn(marker) on double-click of a marker flag (rename). */
export function setOnMarkerDblClick(cb) { S.onMarkerDblClick = cb; }

/** fn(mode) when the ruler corner toggles bars/time. */
export function setOnRulerModeChange(cb) { S.onRulerModeChange = cb; }

/** fn(track, clientX, clientY) when a track's colour strip is clicked. */
export function setOnTrackColorClick(cb) { S.onTrackColorClick = cb; }

export function getRulerMode() { return S.rulerMode; }

export function setRulerMode(m) { S.rulerMode = isRulerMode(m) ? m : 'bars'; requestDraw(); }

/** fn(ctx, clip, {x, y, w, h}) draws over a (non-missing) clip after the waveform and label. */
export function setClipDecorator(fn) { S.clipDecorator = fn; requestDraw(); }

export function play(fromTime) { player.play(fromTime); }

export function stopPlayback() { player.stop(); }

export function seek(time) { player.seek(time); }

export function zoomIn() {
  S.pixelsPerSecond = clampZoom(S.pixelsPerSecond * 1.3);
  requestDraw();
}

export function zoomOut() {
  S.pixelsPerSecond = clampZoom(S.pixelsPerSecond / 1.3);
  requestDraw();
}

/** Zoom so the whole arrangement fits the visible width, scrolled to the start. */
export function zoomToFit() {
  const viewW = getCanvasWidth() - TRACK_HEADER_WIDTH - VSCROLL_WIDTH - 16;
  S.pixelsPerSecond = fitZoom(contentEnd(doc.tracks), Math.max(50, viewW));
  S.scrollX = 0;
  requestDraw();
}

export function setFollowPlayhead(on) { S.followPlayhead = !!on; requestOverlay(); }

export function getFollowPlayhead() { return S.followPlayhead; }

export function getPixelsPerSecond() { return S.pixelsPerSecond; }

export function setPixelsPerSecond(pps) { S.pixelsPerSecond = pps; requestDraw(); }

export function getScrollX() { return S.scrollX; }

export function getScrollY() { return S.scrollY; }

export function setScrollY(y) { S.scrollY = y; clampScrollY(); requestDraw(); }

/** Vertical viewport as fractions of the track content: { top, bottom } in 0..1. */
export function getVerticalView() {
  const total = contentHeight();
  const viewH = viewHeight();
  if (!S.canvas || total <= 0) return { top: 0, bottom: 1 };
  return { top: S.scrollY / total, bottom: Math.min(1, (S.scrollY + viewH) / total) };
}

export function setScrollX(x) { S.scrollX = Math.max(0, x); requestDraw(); }

export function getCanvasWidth() { return S.canvas ? S.canvas.clientWidth : 800; }

export function getTrackHeaderWidth() { return TRACK_HEADER_WIDTH; }

export function getTotalDuration() {
  return Math.max(10, contentEnd(doc.tracks)); // minimum 10s
}

/** Reset view state for a new/loaded project. */
export function resetView() {
  selectOnly(null);
  S.selectedTrack = null;
  S.headerSelected = false;
  S.selectedAutomationPoint = null;
  S.hoveredAutomationPoint = null;
  S.selectRegion = null;
  S.dragState = null;
  requestDraw();
}
