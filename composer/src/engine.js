/**
 * Canvas-based DAW timeline: drawing and pointer interaction (the public API; the parts live
 * in engine/*.js). The document lives in store.js (every edit commits there); playback in
 * audio/player.js. View state is shared through engine/state.js (S).
 */
import { initTimelineKeyboard } from './engine/keyboard.js';
import { setOnPeaksReady } from './audio/peaks-source.js';
import * as player from './audio/player.js';
import { invalidateLayout } from './engine/geometry.js';
import { setupInteraction } from './engine/input.js';
import { draw, requestDraw, requestOverlay } from './engine/render.js';
import { pruneSelection, selectOnly } from './engine/selection.js';
import { S } from './engine/state.js';
import { findTrack, subscribe } from './store.js';

export {
  getCanvasWidth, getFollowPlayhead, getIsPlaying, getPixelsPerSecond, getRulerMode, getScrollX,
  getScrollY, getSnap, getSnapDivision, getTotalDuration, getTrackHeaderWidth, getTracks,
  getVerticalView, play, resetView, seek, setClipDecorator, setFollowPlayhead, setMode, setOnChange,
  setOnMarkerDblClick, setOnRulerModeChange, setOnSelect, setOnTrackColorClick, setPixelsPerSecond,
  setRulerMode, setScrollX, setScrollY, setSnapDivision, stopPlayback, zoomIn, zoomOut, zoomToFit,
} from './engine/view.js';
export {
  clearAutomationSelection, clearSelection, copySelection, cutSelection, deleteSelectedAutomationPoint,
  deleteSelection, duplicateSelection, getSelectedClip, getSelectedClips, getSelectedTrack, getTakeSelection,
  hasClipboard, pasteClipboard, selectAllClips, selectClips,
} from './engine/selection.js';
export {
  addDrawListener, addOverlayListener, getRenderVersion, requestDraw, setTrackMeterPainter,
} from './engine/render.js';
export {
  confirmDeleteTrack, promptRenameTrack,
} from './engine/input.js';
export {
  hitTest,
} from './engine/geometry.js';
export {
  insertClipAtPlayhead, placeClipAt, setFileDropHandler,
} from './engine/placement.js';
export {
  announce, fade, moveTrack, nudge, seekToClip, timelineFocused, trim, walk,
} from './engine/keyboard.js';

// Store events: redraw on change; re-resolve selection when the document is replaced.
subscribe('change', () => {
  invalidateLayout();
  requestDraw();
  if (S.onChangeCallback) S.onChangeCallback();
});

subscribe('applied', ({ reason }) => {
  invalidateLayout();
  S.dragState = null;
  S.selectedAutomationPoint = null;
  S.hoveredAutomationPoint = null;
  S.takeSelection = null;
  if (reason === 'history') {
    pruneSelection();
    S.selectedTrack = S.selectedTrack ? findTrack(S.selectedTrack.id) : null;
  } else {
    selectOnly(null);
    S.selectedTrack = null;
    S.selectRegion = null;
  }
});

// ── Init ─────────────────────────────────────────────────────────────────────
export function initEngine(containerEl) {
  S.container = containerEl;

  S.canvas = document.createElement('canvas');
  S.canvas.id = 'timeline-canvas';
  S.overlay = document.createElement('canvas');
  S.overlay.id = 'timeline-overlay';
  S.container.innerHTML = '';
  S.container.appendChild(S.canvas);
  S.container.appendChild(S.overlay);
  S.ctx = S.canvas.getContext('2d');
  S.octx = S.overlay.getContext('2d');

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const rect = S.container.getBoundingClientRect();
    const h = Math.max(120, rect.height);
    for (const [c, c2d] of [[S.canvas, S.ctx], [S.overlay, S.octx]]) {
      c.width = rect.width * dpr;
      c.height = h * dpr;
      c.style.width = rect.width + 'px';
      c.style.height = h + 'px';
      c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    draw();
  }

  new ResizeObserver(resize).observe(S.container);
  resize();
  initTimelineKeyboard();

  // During playback only the playhead layer repaints.
  player.setOnTick(requestOverlay);
  setOnPeaksReady(requestDraw);
  setupInteraction();
}
