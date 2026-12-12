/** Ruler drawing: bar/beat or time ticks, the loop band, section markers, and the bar lines across the tracks. */
import * as player from '../audio/player.js';
import { rulerTicks } from '../model/ruler.js';
import { barDuration, beatDuration } from '../model/timebase.js';
import { doc } from '../store.js';
import {
  LOOP_BAND_HEIGHT, LOOP_BAND_TOP, MARKER_FONT, MARKER_LANE_H, RULER_HEIGHT, TRACK_HEADER_WIDTH,
} from './constants.js';
import { markerFlagWidth, timeToX, trackYOffset, tracks, xToTime } from './geometry.js';
import { S } from './state.js';

/** Loop region: band + edge handles on the ruler, tint over the tracks (stronger when looping). */
export function drawLoopRegion(displayW, displayH) {
  const { ctx } = S;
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

export function drawRuler(displayW) {
  const { ctx } = S;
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
  ctx.fillText(S.rulerMode === 'bars' ? 'Bars ⇄ Time' : 'Time ⇄ Bars', 10, RULER_HEIGHT - 6);

  ctx.strokeStyle = '#333';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, RULER_HEIGHT - 0.5);
  ctx.lineTo(displayW, RULER_HEIGHT - 0.5);
  ctx.stroke();

  const ticks = rulerTicks({
    mode: S.rulerMode, bpm: doc.bpm, timeSignature: doc.timeSignature, pixelsPerSecond: S.pixelsPerSecond,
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
export function drawMarkers(displayW, displayH) {
  const { ctx } = S;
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
    const dragging = S.dragState?.type === 'marker' && S.dragState.marker === m;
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

/** Bar lines behind the tracks (content coordinates). */
export function drawBarLines(displayW) {
  const { ctx } = S;
  if (!doc.bpm) return;
  const barDur = barDuration(doc.bpm, doc.timeSignature);
  const startBar = Math.floor(xToTime(TRACK_HEADER_WIDTH) / barDur);
  const endBar = Math.ceil(xToTime(displayW) / barDur);
  const bottom = RULER_HEIGHT + trackYOffset(tracks().length);
  const beat = beatDuration(doc.bpm, doc.timeSignature);
  if (beat * S.pixelsPerSecond >= 14) {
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
