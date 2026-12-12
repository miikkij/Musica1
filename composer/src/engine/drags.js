/**
 * Timeline drags, one handler per drag type. onMouseDown (input.js) starts a drag by setting
 * S.dragState = { type, ...what the drag needs }; while the button is held input.js calls
 * DRAGS[type].move(d, pos, e) and on release DRAGS[type].end(d, e).
 *
 * move mutates the document live and calls touch() (or only redraws for view drags);
 * end commits once (one undo step per gesture) or restores what a click shouldn't change.
 */
import { clampTrackHeight, panAfterDrag } from '../model/trackheader.js';
import { trimStartFields } from '../model/clipedit.js';
import { plainFadeProgress } from '../model/fades.js';
import { clipEnd } from '../model/loop.js';
import { planGroupMove, clipsInRect } from '../model/selection.js';
import { loopRegionAfterEdgeDrag, fadeLengthAt, loopCountAfterDrag } from '../model/dragmath.js';
import { doc, commit, touch, findTrack, moveClipToTrack, sortMarkersInPlace } from '../store.js';
import * as player from '../audio/player.js';
import { RULER_HEIGHT, TRACK_HEIGHT } from './constants.js';
import {
  tracks, trackAtY, xToTime, snap, samePlacement, automationValueAtY, headerVolumeAt, viewHeight, maxScrollY,
  clampScrollY,
} from './geometry.js';
import { requestDraw } from './render.js';
import { selectOnly } from './selection.js';
import { S } from './state.js';

/** Pointer moves under this many px count as a click, not a drag. */
const CLICK_SLOP = 3;

export const DRAGS = {
  /** The selection (or one clip) moved in time and between tracks. */
  move: {
    move(d, pos, e) {
      if (!d.moved && Math.abs(pos.x - d.startX) < CLICK_SLOP && Math.abs(pos.y - d.startY) < CLICK_SLOP) return;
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
      S.selectedTrack = list[d.anchorTrack + plan.trackDelta] || S.selectedTrack;
      touch();
    },
    end(d) {
      if (d.moved) commit(d.items.length === 1 ? 'Move clip' : `Move ${d.items.length} clips`);
      else if (d.collapseOnClick) selectOnly(d.clip);
    },
  },

  /** Rubber-band selection on empty timeline (Move mode). */
  rubber: {
    move(d, pos) {
      d.t1 = Math.max(0, xToTime(pos.x));
      d.y1 = pos.y + S.scrollY;
      const rowAt = (contentY) => {
        const { index } = trackAtY(Math.max(RULER_HEIGHT, contentY - S.scrollY));
        return Math.max(0, Math.min(tracks().length - 1, index));
      };
      S.selection = new Set([...d.base, ...clipsInRect(tracks(), { t0: d.t0, t1: d.t1, trackFrom: rowAt(d.y0), trackTo: rowAt(d.y1) })]);
      S.primaryClipId = [...S.selection].pop() ?? null;
      requestDraw();
    },
    end() {},
  },

  /** Right edge: loop-extend or shorten. The end snaps (Alt: free); audio loops to fill. */
  loop: {
    move(d, pos, e) {
      const c = d.clip;
      c.loopCount = loopCountAfterDrag(c, d.originalLoopCount, (pos.x - d.startX) / S.pixelsPerSecond,
        Math.abs(pos.x - d.startX) >= CLICK_SLOP, (t) => snap(t, e.altKey));
      touch();
    },
    end() { commit('Resize clip'); },
  },

  /** Fade handle: the length follows the pointer (never snapped); fades never overlap. */
  fade: {
    move(d, pos) {
      const c = d.clip;
      const len = fadeLengthAt(c, clipEnd(c), d.which, xToTime(pos.x));
      if (d.which === 'in') c.fadeIn = len;
      else c.fadeOut = len;
      // A dragged fade becomes a plain fade (a partial fade from a split loses its progress).
      const changed = d.which === 'in' ? c.fadeIn !== d.before.in : c.fadeOut !== d.before.out;
      Object.assign(c, d.progress, changed ? plainFadeProgress(d.which) : {});
      touch();
    },
    end(d) {
      if ((d.clip.fadeIn || 0) !== d.before.in || (d.clip.fadeOut || 0) !== d.before.out) {
        commit(d.which === 'in' ? 'Fade in' : 'Fade out');
      }
    },
  },

  /** Left edge: trim the start (snapped, Alt: free); the end and the audio stay put. */
  trimStart: {
    move(d, pos, e) {
      const c = d.clip;
      if (Math.abs(pos.x - d.startX) < CLICK_SLOP) {
        Object.assign(c, d.orig);
      } else {
        const newStart = snap(xToTime(pos.x - d.grabDX), e.altKey);
        Object.assign(c, trimStartFields({ ...c, ...d.orig }, newStart));
      }
      touch();
    },
    end(d) {
      if (!samePlacement(d.clip, d.orig)) commit('Trim clip start');
    },
  },

  /** A volume automation point (time snapped, value from the lane height). */
  automation: {
    move(d, pos, e) {
      const track = findTrack(d.trackId);
      const pt = track?.automation[d.pointIndex];
      if (!pt) return;
      pt.time = Math.max(0, snap(xToTime(pos.x), e.altKey));
      pt.value = automationValueAtY(tracks().indexOf(track), pos.y);
      d.moved = true;
      touch();
    },
    end(d) {
      const track = findTrack(d.trackId);
      if (track) {
        // Keep the points sorted; the selection follows the dragged point.
        const point = track.automation[d.pointIndex];
        track.automation.sort((a, b) => a.time - b.time);
        if (S.selectedAutomationPoint?.trackId === track.id) {
          S.selectedAutomationPoint.pointIndex = track.automation.indexOf(point);
        }
      }
      if (d.moved) commit('Move automation point');
    },
  },

  /** Header volume bar. */
  volume: {
    move(d, pos) {
      d.track.volume = headerVolumeAt(d.track, pos.x);
      touch();
    },
    end() { commit('Track volume'); }, // one gesture = one undo step (never merged with the next)
  },

  /** Header pan knob: drag up turns right, down turns left. */
  pan: {
    move(d, pos) {
      if (!d.moved && Math.abs(pos.y - d.startY) < 2) return;
      d.moved = true;
      d.track.pan = panAfterDrag(d.startPan, pos.y - d.startY);
      touch();
    },
    end(d) { if (d.moved) commit('Track pan'); },
  },

  /** Header bottom edge: track height. */
  height: {
    move(d, pos) {
      d.track.height = clampTrackHeight(d.startH + (pos.y - d.startY));
      touch();
    },
    end(d) {
      if (d.track.height === TRACK_HEIGHT && d.before === undefined) delete d.track.height;
      if (d.track.height !== d.before) commit('Track height');
    },
  },

  /** Vertical scrollbar thumb (view only). */
  vscroll: {
    move(d, pos) {
      const room = viewHeight() - d.thumbH;
      if (room > 0) {
        S.scrollY = d.startScroll + ((pos.y - d.startY) / room) * maxScrollY();
        clampScrollY();
      }
      requestDraw();
    },
    end() {},
  },

  /** A section marker (snapped, Alt: free); a click without moving seeks to it. */
  marker: {
    move(d, pos, e) {
      if (!d.moved && Math.abs(pos.x - d.startX) < CLICK_SLOP) return;
      d.moved = true;
      d.marker.time = snap(Math.max(0, xToTime(pos.x - d.grabDX)), e.altKey);
      touch();
    },
    end(d) {
      if (d.moved && Math.abs(d.marker.time - d.before) > 1e-9) {
        sortMarkersInPlace();
        commit('Move marker');
      } else {
        d.marker.time = d.before;
        if (!d.moved) player.seek(d.marker.time);
      }
    },
  },

  /** A loop region edge on the ruler; crossing the other edge swaps them. */
  loopEdge: {
    move(d, pos, e) {
      const t = snap(Math.max(0, xToTime(pos.x)), e.altKey);
      doc.loopRegion = loopRegionAfterEdgeDrag(d.before, d.edge, t, doc.loopRegion);
      touch();
    },
    end() { commit('Adjust loop region'); },
  },
};
