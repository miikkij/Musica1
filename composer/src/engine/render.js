/** Render loop: the static canvas (redrawn on change) and the overlay (playhead, meters; repainted while playing). */
import * as player from '../audio/player.js';
import { followScrollX } from '../model/view.js';
import {
  AUTOMATION_LANE_HEIGHT, RULER_HEIGHT, TRACK_GAP, TRACK_HEADER_WIDTH, TRACK_HEIGHT, VSCROLL_WIDTH,
} from './constants.js';
import { drawAutomationEnvelope } from './draw-automation.js';
import { drawClip, drawTakeLanes } from './draw-clip.js';
import { drawHeader } from './draw-header.js';
import { drawBarLines, drawLoopRegion, drawMarkers, drawRuler } from './draw-ruler.js';
import {
  baseHeight, clampScrollY, getTrackHeight, invalidateLayout, layoutFor, takesHeight, takesTop, timeToX,
  trackYOffset, tracks, vScrollThumb,
} from './geometry.js';
import { makeEdgeMemo } from '../model/fades.js';
import { S } from './state.js';

export const drawListeners = []; // run after every static redraw (the minimap follows it)

/** Schedule one redraw on the next animation frame (coalesces bursts of changes). */
export function requestDraw() {
  invalidateLayout();
  if (S.drawQueued || !S.canvas) return;
  S.drawQueued = true;
  requestAnimationFrame(() => {
    S.drawQueued = false;
    draw();
  });
}

/** Schedule a redraw of the playhead layer only. */
export function requestOverlay() {
  if (S.overlayQueued || !S.overlay) return;
  S.overlayQueued = true;
  requestAnimationFrame(() => {
    S.overlayQueued = false;
    drawOverlay();
  });
}

export function getRenderVersion() { return S.renderVersion; }

/** fn() runs after every static redraw of the timeline. */
export function addDrawListener(fn) { drawListeners.push(fn); }

export const overlayListeners = [];

/**
 * fn(now) runs at the start of every overlay frame (≈ every animation frame while
 * playing, once on stop/seek). Returning true asks for a meter repaint this frame.
 */
export function addOverlayListener(fn) { overlayListeners.push(fn); }

/** fn(octx, track, x, y, w, h) paints a track's level meter into its header well. */
export function setTrackMeterPainter(fn) { S.trackMeterPainter = fn; }

/** Header column of the overlay: the level meters, repainted at ≤ 30 fps or when forced. */
export function paintMeters(displayH) {
  const { octx } = S;
  octx.clearRect(0, RULER_HEIGHT, TRACK_HEADER_WIDTH, displayH - RULER_HEIGHT);
  if (!S.trackMeterPainter) return;
  octx.save();
  octx.beginPath();
  octx.rect(0, RULER_HEIGHT, TRACK_HEADER_WIDTH, displayH - RULER_HEIGHT);
  octx.clip();
  const list = tracks();
  let top = RULER_HEIGHT - S.scrollY;
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    const h = baseHeight(t);
    const m = layoutFor(h).meter;
    if (m && top + m.y + m.h > RULER_HEIGHT && top + m.y < displayH) S.trackMeterPainter(octx, t, m.x, top + m.y, m.w, m.h);
    top += getTrackHeight(t) + TRACK_GAP;
    if (top > displayH) break;
  }
  octx.restore();
}

export function drawOverlay(force = false) {
  const { octx } = S;
  if (!S.overlay || !octx) return;
  const dpr = window.devicePixelRatio || 1;
  const displayW = S.overlay.width / dpr;
  const displayH = S.overlay.height / dpr;
  const now = performance.now();
  let meters = force;
  for (let i = 0; i < overlayListeners.length; i++) {
    if (overlayListeners[i](now)) meters = true;
  }
  // Listeners throttle themselves (≤ 30 fps), so a request is always honoured.
  if (meters) paintMeters(displayH);
  // Follow playhead: page the view when the playhead leaves it.
  if (S.followPlayhead && player.isPlaying() && !S.dragState) {
    const next = followScrollX({
      playhead: player.getPlayhead(), pixelsPerSecond: S.pixelsPerSecond, scrollX: S.scrollX,
      viewWidth: displayW - TRACK_HEADER_WIDTH - VSCROLL_WIDTH,
    });
    if (next != null && Math.abs(next - S.scrollX) > 0.5) {
      S.scrollX = next;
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

export function draw() {
  const { ctx } = S;
  if (!S.canvas || !ctx) return;
  S.renderVersion++;
  try {
    drawStatic();
  } finally {
    for (const fn of drawListeners) {
      try { fn(); } catch (e) { console.error('draw listener failed:', e); }
    }
  }
}

export function drawStatic() {
  const { ctx } = S;
  const dpr = window.devicePixelRatio || 1;
  const displayW = S.canvas.width / dpr;
  const displayH = S.canvas.height / dpr;
  const list = tracks();

  ctx.clearRect(0, 0, displayW, displayH);
  clampScrollY();

  // Track area: clipped below the ruler, shifted by the vertical scroll.
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, RULER_HEIGHT, displayW, displayH - RULER_HEIGHT);
  ctx.clip();
  ctx.translate(0, -S.scrollY);

  drawBarLines(displayW);

  for (let i = 0; i < list.length; i++) {
    const top = RULER_HEIGHT + trackYOffset(i);
    if (top - S.scrollY > displayH || top + getTrackHeight(list[i]) - S.scrollY < RULER_HEIGHT) continue;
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
  if (S.dragState?.type === 'rubber') {
    const d = S.dragState;
    const x1 = timeToX(Math.min(d.t0, d.t1));
    const x2 = timeToX(Math.max(d.t0, d.t1));
    const y1 = Math.max(RULER_HEIGHT, Math.min(d.y0, d.y1) - S.scrollY);
    const y2 = Math.max(RULER_HEIGHT, Math.max(d.y0, d.y1) - S.scrollY);
    ctx.fillStyle = 'rgba(77, 171, 247, 0.12)';
    ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
    ctx.strokeStyle = '#4dabf7';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(x1 + 0.5, y1 + 0.5, x2 - x1, y2 - y1);
    ctx.setLineDash([]);
  }

  // Select region being dragged (becomes the loop region on release)
  if (S.selectRegion && S.selectRegion.end !== S.selectRegion.start) {
    const a = Math.min(S.selectRegion.start, S.selectRegion.end);
    const b = Math.max(S.selectRegion.start, S.selectRegion.end);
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

export function drawVScrollbar(displayW, displayH) {
  const { ctx } = S;
  const thumb = vScrollThumb(displayH);
  if (!thumb) return;
  ctx.fillStyle = 'rgba(255,255,255,0.05)';
  ctx.fillRect(displayW - VSCROLL_WIDTH, RULER_HEIGHT, VSCROLL_WIDTH, displayH - RULER_HEIGHT);
  ctx.fillStyle = S.dragState?.type === 'vscroll' ? 'rgba(77,171,247,0.8)' : 'rgba(255,255,255,0.25)';
  ctx.fillRect(displayW - VSCROLL_WIDTH + 1, thumb.y, VSCROLL_WIDTH - 2, thumb.h);
}

const trackEdges = makeEdgeMemo();

export function drawTrack(track, index, displayW) {
  const { ctx } = S;
  const y = RULER_HEIGHT + trackYOffset(index);

  drawHeader(track, y);

  // Track body background
  ctx.fillStyle = '#0d0d1a';
  ctx.fillRect(TRACK_HEADER_WIDTH, y, displayW - TRACK_HEADER_WIDTH, baseHeight(track));

  const { xfades } = trackEdges(track); // overlaps are drawn as the crossfade they play
  for (const clip of track.clips) {
    drawClip(clip, track, y, xfades);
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

  if (takesHeight(track) > 0) drawTakeLanes(track, y + takesTop(track), displayW);

  ctx.strokeStyle = '#222';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, y + getTrackHeight(track));
  ctx.lineTo(displayW, y + getTrackHeight(track));
  ctx.stroke();
}
