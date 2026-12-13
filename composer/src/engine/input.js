/**
 * Pointer interaction on the timeline canvas: press (hit tests decide what starts), hover
 * cursors and tooltips, release, double-click and wheel. Drag handlers are in drags.js,
 * drops in placement.js.
 */
import {
  addAutomationPoint, deleteAutomationPoint, doc, removeTrack, renameTrack, setClipFades,
  setGestureFinisher, setLoopRegion, setTrackHeight, setTrackMute, setTrackPan, setTrackSolo,
  setTrackVolume, toggleAutomationLane, touch, trackOfClip, compTake,
} from '../store.js';
import { dialogPrompt, showDialog } from '../toast.js';
import { HEADER_TITLES, MARKER_LANE_H, RULER_HEIGHT, TRACK_HEADER_WIDTH, VSCROLL_WIDTH } from './constants.js';
import { DRAGS } from './drags.js';
import {
  automationPointAtPos, automationValueAtY, baseHeight, clampScrollY, clipAtPos, clipEdgeAt,
  clipPlacement, fadeHandleAt, getCanvasPos, headerControlAt, headerVolumeAt, loopEdgeAt, markerAt,
  maxScrollY, snap, takeAtPos, timeToX, trackAtY, tracks, vScrollThumb, viewHeight, xToTime,
} from './geometry.js';
import { onDrop } from './placement.js';
import { requestDraw } from './render.js';
import { getSelectedClips, pruneSelection, selectOnly, toggleSelected } from './selection.js';
import { S } from './state.js';
import { seek, setRulerMode, zoomIn, zoomOut } from './view.js';

export function setupInteraction() {
  S.canvas.addEventListener('mousedown', onMouseDown);
  S.canvas.addEventListener('mousemove', onHover);
  S.canvas.addEventListener('mouseleave', () => {
    if ((S.hoveredEdge || S.hoveredClipId || S.hoveredFade) && !S.dragState) {
      S.hoveredEdge = null;
      S.hoveredClipId = null;
      S.hoveredFade = null;
      requestDraw();
    }
  });
  window.addEventListener('mousemove', onDragMove);
  window.addEventListener('mouseup', onMouseUp);
  // A drag whose mouseup never arrives (alt-tab, a system dialog) ends instead of
  // following the pointer with no button held.
  window.addEventListener('blur', () => { if (S.dragState) onMouseUp({}); });
  // Commits, undo and redo from elsewhere end the drag first (see store setGestureFinisher).
  setGestureFinisher(() => { if (S.dragState) onMouseUp({}); });
  S.canvas.addEventListener('dblclick', onDblClick);
  S.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  S.canvas.addEventListener('wheel', onWheel, { passive: false });

  S.canvas.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  S.canvas.addEventListener('drop', onDrop);
}

export function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/** Ask, then delete a track (undoable). */
export function confirmDeleteTrack(track) {
  const n = track.clips.length;
  showDialog('Delete track', `Delete <b>${escapeHtml(track.name)}</b>${n ? ` and its ${n} clip(s)` : ''}? You can undo this with Ctrl+Z.`, [
    { label: 'Cancel', action: () => {} },
    {
      label: 'Delete', primary: true, action: () => {
        if (S.selectedTrack?.id === track.id) S.selectedTrack = null;
        removeTrack(track.id);
        pruneSelection();
      },
    },
  ]);
}

export function onMouseDown(e) {
  const pos = getCanvasPos(e);
  // Only the left button seeks, drags or draws. A right-click still selects the clip
  // under it (the context menu acts on the selection); middle/back/forward do nothing.
  const left = e.button === 0;
  if (!left && e.button !== 2) return;

  // Vertical scrollbar
  const displayH = S.canvas.height / (window.devicePixelRatio || 1);
  const thumb = vScrollThumb(displayH);
  if (left && thumb && pos.y >= RULER_HEIGHT && pos.x >= S.canvas.width / (window.devicePixelRatio || 1) - VSCROLL_WIDTH - 2) {
    if (pos.y < thumb.y || pos.y > thumb.y + thumb.h) {
      // Page jump towards the click
      S.scrollY += (pos.y < thumb.y ? -1 : 1) * viewHeight() * 0.9;
      clampScrollY();
    }
    S.dragState = { type: 'vscroll', startY: pos.y, startScroll: S.scrollY, thumbH: vScrollThumb(displayH).h };
    requestDraw();
    return;
  }

  // Ruler corner: toggle bars / time.
  if (pos.x < TRACK_HEADER_WIDTH && pos.y < RULER_HEIGHT) {
    if (left) {
      setRulerMode(S.rulerMode === 'bars' ? 'time' : 'bars');
      if (S.onRulerModeChange) S.onRulerModeChange(S.rulerMode);
    }
    return;
  }

  // Track header clicks (mute/solo/volume/automation lane)
  if (pos.x < TRACK_HEADER_WIDTH) {
    const { track, relY } = trackAtY(pos.y);
    S.headerSelected = !!track;
    if (track && e.button === 0) {
      S.selectedTrack = track;
      const control = headerControlAt(track, pos.x, relY);
      if (control === 'resize') {
        S.dragState = { type: 'height', track, startY: pos.y, startH: baseHeight(track), before: track.height };
      } else if (control === 'color') {
        if (S.onTrackColorClick) S.onTrackColorClick(track, e.clientX, e.clientY);
      } else if (control === 'delete') {
        confirmDeleteTrack(track);
      } else if (control === 'mute') {
        setTrackMute(track.id, !track.mute);
      } else if (control === 'solo') {
        setTrackSolo(track.id, !track.solo);
      } else if (control === 'volume') {
        track.volume = headerVolumeAt(track, pos.x);
        S.dragState = { type: 'volume', track };
        touch();
      } else if (control === 'pan') {
        // Knob: drag up turns right, down turns left (no jump on click).
        S.dragState = { type: 'pan', track, startY: pos.y, startPan: track.pan || 0, moved: false };
      } else if (control === 'auto') {
        toggleAutomationLane(track.id);
      }
      requestDraw();
    } else if (track) {
      S.selectedTrack = track;
      requestDraw();
    }
    return;
  }

  S.headerSelected = false;

  // Ruler: drag a loop edge, otherwise seek (and start a region in Select mode)
  if (pos.y < RULER_HEIGHT) {
    if (!left) return;
    const marker = markerAt(pos.x, pos.y);
    if (marker) {
      // Drag a marker (snapped, Alt: free); a click without moving seeks to it.
      S.dragState = { type: 'marker', marker, before: marker.time, grabDX: pos.x - timeToX(marker.time), startX: pos.x, moved: false };
      requestDraw();
      return;
    }
    const edge = pos.y >= MARKER_LANE_H ? loopEdgeAt(pos.x) : null;
    if (edge) {
      S.dragState = { type: 'loopEdge', edge, before: { ...doc.loopRegion } };
      return;
    }
    const time = xToTime(pos.x);
    seek(time);
    if (S.mode === 'select') {
      S.selectRegion = { start: time, end: time };
    }
    return;
  }

  // Automation point interaction (Move mode)
  if (S.mode === 'move') {
    const autoHit = automationPointAtPos(pos.x, pos.y);
    if (autoHit) {
      if (e.button === 2) {
        const sel = S.selectedAutomationPoint;
        if (sel?.trackId === autoHit.track.id) {
          // Deleting a point shifts the later ones down: keep the selection on the same point.
          if (sel.pointIndex === autoHit.pointIndex) S.selectedAutomationPoint = null;
          else if (sel.pointIndex > autoHit.pointIndex) sel.pointIndex -= 1;
        }
        deleteAutomationPoint(autoHit.track.id, autoHit.pointIndex);
        return;
      }
      S.selectedAutomationPoint = { trackId: autoHit.track.id, pointIndex: autoHit.pointIndex };
      selectOnly(null);
      S.dragState = { type: 'automation', trackId: autoHit.track.id, pointIndex: autoHit.pointIndex, moved: false };
      requestDraw();
      return;
    }

    const { track: clickTrack, index: clickIndex, inAutomationLane } = trackAtY(pos.y);
    if (left && clickTrack && inAutomationLane) {
      const time = snap(xToTime(pos.x), e.altKey);
      const newIdx = addAutomationPoint(clickTrack.id, time, automationValueAtY(clickIndex, pos.y));
      S.selectedAutomationPoint = { trackId: clickTrack.id, pointIndex: newIdx };
      selectOnly(null);
      requestDraw();
      return;
    }
  }

  // Clear automation selection when clicking elsewhere
  if (S.selectedAutomationPoint) {
    const { inAutomationLane } = trackAtY(pos.y);
    if (!inAutomationLane) S.selectedAutomationPoint = null;
  }

  // Take lanes: a click picks the take clip (for the take menu / comping); Cursor mode also seeks.
  const takeHit = takeAtPos(pos.x, pos.y);
  if (takeHit) {
    S.takeSelection = takeHit.clip ? { trackId: takeHit.track.id, takeId: takeHit.take.id, clipId: takeHit.clip.id } : null;
    S.selectedTrack = takeHit.track;
    if (left && S.mode === 'cursor') seek(xToTime(pos.x));
    requestDraw();
    return;
  }
  if (S.takeSelection) S.takeSelection = null;

  const clip = clipAtPos(pos.x, pos.y);
  const { track } = trackAtY(pos.y);

  if (!left) {
    // Right-click: the menu acts on the whole selection if the clip is part of it.
    if (clip && S.selection.has(clip.id)) S.primaryClipId = clip.id;
    else selectOnly(clip);
    S.selectedTrack = track;
    requestDraw();
    return;
  }

  // Shift/Ctrl-click toggles a clip in the selection (any mode), nothing else.
  if (clip && (e.shiftKey || e.ctrlKey || e.metaKey)) {
    toggleSelected(clip);
    S.selectedTrack = track;
    requestDraw();
    return;
  }

  if (S.mode === 'cursor') {
    seek(xToTime(pos.x));
    selectOnly(clip);
    S.selectedTrack = track;
  } else if (S.mode === 'move') {
    S.selectedTrack = track;
    const fade = fadeHandleAt(pos.x, pos.y);
    if (fade) {
      if (!S.selection.has(fade.clip.id)) selectOnly(fade.clip);
      S.dragState = {
        type: 'fade', clip: fade.clip, which: fade.which, before: { in: fade.clip.fadeIn || 0, out: fade.clip.fadeOut || 0 },
        progress: { fadeInFrom: fade.clip.fadeInFrom, fadeInTo: fade.clip.fadeInTo, fadeOutFrom: fade.clip.fadeOutFrom, fadeOutTo: fade.clip.fadeOutTo },
      };
    } else if (clip) {
      const wasSelected = S.selection.has(clip.id);
      if (wasSelected) S.primaryClipId = clip.id;
      else selectOnly(clip);
      const edge = clipEdgeAt(clip, pos.x);
      if (edge === 'end') {
        S.dragState = { type: 'loop', clip, originalLoopCount: clip.loopCount, startX: pos.x };
      } else if (edge === 'start') {
        S.dragState = {
          type: 'trimStart', clip, orig: clipPlacement(clip), grabDX: pos.x - timeToX(clip.startTime), startX: pos.x,
        };
      } else {
        // Drag the whole selection; a click without moving selects just this clip.
        const list = tracks();
        const items = getSelectedClips().map(c => ({
          clip: c, startTime: c.startTime, trackIndex: list.indexOf(trackOfClip(c.id)),
        }));
        S.dragState = {
          type: 'move', clip, items, offsetX: pos.x - timeToX(clip.startTime), anchorStart: clip.startTime,
          anchorTrack: list.indexOf(track), trackDelta: 0, startX: pos.x, startY: pos.y, moved: false,
          collapseOnClick: wasSelected && S.selection.size > 1,
        };
      }
    } else {
      // Empty timeline in Move mode: rubber-band selection (Shift/Ctrl adds to it).
      const additive = e.shiftKey || e.ctrlKey || e.metaKey;
      if (!additive) selectOnly(null);
      const t = Math.max(0, xToTime(pos.x));
      S.dragState = {
        type: 'rubber', base: new Set(S.selection), t0: t, t1: t, y0: pos.y + S.scrollY, y1: pos.y + S.scrollY,
      };
    }
  } else if (S.mode === 'select') {
    S.selectRegion = { start: xToTime(pos.x), end: xToTime(pos.x) };
    selectOnly(clip);
    S.selectedTrack = track;
  }
  requestDraw();
}

export function onDragMove(e) {
  if (!S.canvas) return;
  const pos = getCanvasPos(e);

  // Every drag starts with the left button: if it is no longer held, the mouseup was lost.
  if (S.dragState && !(e.buttons & 1)) {
    onMouseUp(e);
    return;
  }
  if (S.dragState) {
    DRAGS[S.dragState.type]?.move(S.dragState, pos, e);
  } else if (S.selectRegion && S.mode === 'select' && e.buttons & 1) {
    S.selectRegion.end = xToTime(pos.x);
    requestDraw();
  }
}

/** Hover tooltip: the full file name of the clip under the pointer (labels are shortened). */
export function updateClipTooltip(pos) {
  const clip = pos.x >= TRACK_HEADER_WIDTH && pos.y >= RULER_HEIGHT ? clipAtPos(pos.x, pos.y) : null;
  const title = clip ? clip.filename : '';
  if (S.canvas.title !== title) S.canvas.title = title;
}

export function onHover(e) {
  if (S.dragState) return;
  const pos = getCanvasPos(e);
  updateClipTooltip(pos);
  if (pos.y < RULER_HEIGHT && pos.x >= TRACK_HEADER_WIDTH) {
    const marker = markerAt(pos.x, pos.y);
    if (marker) S.canvas.title = `${marker.name}: drag to move, double-click to rename, right-click for section actions`;
    S.canvas.style.cursor = marker ? 'grab' : (pos.y >= MARKER_LANE_H && loopEdgeAt(pos.x)) ? 'ew-resize' : 'pointer';
    return;
  }
  if (pos.y < RULER_HEIGHT) {
    S.canvas.style.cursor = 'pointer';
    return;
  }
  if (pos.x < TRACK_HEADER_WIDTH) {
    const { track, relY } = trackAtY(pos.y);
    const control = track ? headerControlAt(track, pos.x, relY) : null;
    S.canvas.style.cursor = control === 'resize' || control === 'pan' ? 'ns-resize' : control && control !== 'name' ? 'pointer' : 'default';
    const title = control ? HEADER_TITLES[control] : '';
    if (S.canvas.title !== title) S.canvas.title = title;
    return;
  }
  const autoHit = (S.mode === 'move') ? automationPointAtPos(pos.x, pos.y) : null;
  const prevHover = S.hoveredAutomationPoint;
  if (autoHit) {
    S.hoveredAutomationPoint = { trackId: autoHit.track.id, pointIndex: autoHit.pointIndex };
    S.canvas.style.cursor = 'pointer';
  } else {
    S.hoveredAutomationPoint = null;
    if (S.mode === 'move') {
      const fade = fadeHandleAt(pos.x, pos.y);
      const clip = fade ? fade.clip : clipAtPos(pos.x, pos.y);
      const edge = clip && !fade ? clipEdgeAt(clip, pos.x) : null;
      const hoverKey = () => `${S.hoveredEdge?.clipId}:${S.hoveredEdge?.edge}:${S.hoveredClipId}:${S.hoveredFade?.clipId}:${S.hoveredFade?.which}`;
      const prev = hoverKey();
      S.hoveredEdge = edge ? { clipId: clip.id, edge } : null;
      S.hoveredClipId = clip ? clip.id : null;
      S.hoveredFade = fade ? { clipId: fade.clip.id, which: fade.which } : null;
      if (prev !== hoverKey()) requestDraw();
      if (fade) {
        // Fade handles: diagonal cursors following the fade's slope.
        S.canvas.style.cursor = fade.which === 'in' ? 'nwse-resize' : 'nesw-resize';
      } else if (clip) {
        // Left edge: trim (column cursor); right edge: loop-extend / shorten (arrows).
        S.canvas.style.cursor = edge === 'start' ? 'col-resize' : edge === 'end' ? 'ew-resize' : 'grab';
      } else {
        const { inAutomationLane } = trackAtY(pos.y);
        S.canvas.style.cursor = inAutomationLane ? 'crosshair' : 'default';
      }
    } else {
      if (S.hoveredEdge || S.hoveredClipId || S.hoveredFade) {
        S.hoveredEdge = null;
        S.hoveredClipId = null;
        S.hoveredFade = null;
        requestDraw();
      }
      S.canvas.style.cursor = S.mode === 'cursor' ? 'default' : 'crosshair';
    }
  }
  if (prevHover?.trackId !== S.hoveredAutomationPoint?.trackId || prevHover?.pointIndex !== S.hoveredAutomationPoint?.pointIndex) {
    requestDraw();
  }
}

export function onMouseUp(e) {
  if (S.dragState) {
    const d = S.dragState;
    S.dragState = null;
    DRAGS[d.type]?.end(d, e);
    requestDraw();
  }
  if (S.selectRegion && S.mode === 'select') {
    const a = Math.min(S.selectRegion.start, S.selectRegion.end);
    const b = Math.max(S.selectRegion.start, S.selectRegion.end);
    S.selectRegion = null;
    // A drag (not a click) sets the loop region, snapped to bars when snap is on.
    if ((b - a) * S.pixelsPerSecond >= 4) {
      let start = snap(a, e.altKey);
      let end = snap(b, e.altKey);
      if (end - start < 0.05) { start = Math.max(0, a); end = b; }
      setLoopRegion({ start, end });
      if (S.onSelectCallback) S.onSelectCallback(start, end);
    }
    requestDraw();
  }
}

export function onDblClick(e) {
  const pos = getCanvasPos(e);
  // Double-click a take clip: comp it in (over the loop region where they overlap, else all of it).
  if (pos.x >= TRACK_HEADER_WIDTH && pos.y >= RULER_HEIGHT) {
    const hit = takeAtPos(pos.x, pos.y);
    if (hit?.clip) {
      const r = doc.loopRegion;
      const over = r && r.end > hit.clip.startTime && r.start < hit.clip.startTime + hit.clip.duration * hit.clip.loopCount;
      compTake(hit.track.id, hit.take.id, hit.clip.id, over ? r.start : null, over ? r.end : null);
      return;
    }
  }
  // Double-click a fade handle (Move mode): remove that fade.
  if (S.mode === 'move' && pos.x >= TRACK_HEADER_WIDTH && pos.y >= RULER_HEIGHT) {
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
    if (marker && S.onMarkerDblClick) S.onMarkerDblClick(marker);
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
export function onWheel(e) {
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
  S.scrollX = Math.max(0, S.scrollX + dx);
  S.scrollY += dy;
  clampScrollY();
  requestDraw();
}
