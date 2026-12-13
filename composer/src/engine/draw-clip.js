/** Clip drawing: body, waveform, label, fades and their handles, edge handles, missing-audio placeholder. */
import { displayName } from '../model/clipname.js';
import { clipGainLabel, clipGainLinear } from '../model/mix.js';
import { clipEnvelope, fadeGainAt } from '../model/fades.js';
import { clipEnd } from '../model/loop.js';
import { drawClipWaveform } from '../view/waveform.js';
import { CLIP_PADDING, RESIZE_HANDLE_WIDTH, TAKE_LANE_HEIGHT, TRACK_HEADER_WIDTH } from './constants.js';
import { baseHeight, fadeHandleXs, timeToX } from './geometry.js';
import { S } from './state.js';

export function drawClip(clip, track, trackY, xfades = null) {
  const { ctx } = S;
  const x1 = timeToX(clip.startTime);
  const x2 = timeToX(clipEnd(clip));
  const clipW = x2 - x1;
  if (clipW < 1) return;
  // Off screen horizontally: skip all of it (fills, waveform, fade curve, label, badges).
  if (x2 < TRACK_HEADER_WIDTH || x1 > S.canvas.width / (window.devicePixelRatio || 1)) return;

  const isSelected = S.selection.has(clip.id);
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
  const viewRight = S.canvas.width / dpr;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x1, clipY, clipW, clipH);
  ctx.clip();
  drawClipWaveform(ctx, clip, {
    x: x1, y: clipY, h: clipH, pps: S.pixelsPerSecond, color: track.color, gain: clipGainLinear(clip),
    viewLeft: TRACK_HEADER_WIDTH, viewRight, dpr,
  });
  const passW = clip.duration * S.pixelsPerSecond;
  if (passW >= 4) {
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    const originX = x1 - (clip.phase || 0) * S.pixelsPerSecond; // pass boundaries, phase-shifted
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
  drawFades(clip, x1, x2, clipY, clipH, isSelected, xfades?.get(clip.id)); // fade handles sit on top of the edge zones

  if (clipW > 40) {
    ctx.fillStyle = '#e0e0e0';
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'left';
    const gain = clipGainLabel(clip.gain);
    const name = (clip.mute ? '[muted] ' : '') + displayName(clip.filename, clip.meta) + (gain ? ` (${gain})` : '');
    const maxChars = Math.floor((clipW - 10) / 6);
    const shown = name.length > maxChars ? name.slice(0, maxChars - 2) + '..' : name;
    ctx.fillText(shown, x1 + 4, clipY + 12);
  }

  ctx.restore();

  if (S.clipDecorator) {
    ctx.save();
    try { S.clipDecorator(ctx, clip, { x: x1, y: clipY, w: clipW, h: clipH }); } finally { ctx.restore(); }
  }
}

/**
 * Fade curves (equal-power, model/fades.js) shaded over the waveform, plus the corner
 * handles in Move mode for the hovered or selected clip.
 */
export function drawFades(clip, x1, x2, y, h, isSelected, xfade = null) {
  const { ctx } = S;
  const len = clipEnd(clip) - clip.startTime;
  // Explicit fades (no de-click), partial fades left by a split, and crossfades with
  // overlapping clips (drawn in blue where the crossfade is longer than the clip's own fade).
  const env = clipEnvelope(clip, 0, xfade ? {
    xfadeIn: xfade.in, xfadeOut: xfade.out,
    xfadeInFrom: xfade.inFrom, xfadeInTo: xfade.inTo, xfadeOutFrom: xfade.outFrom, xfadeOutTo: xfade.outTo,
  } : {});
  const xIn = (xfade?.in || 0) > (clip.fadeIn || 0);
  const xOut = (xfade?.out || 0) > (clip.fadeOut || 0);
  const drawCurve = (fromT, toT, crossfade) => {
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
    ctx.strokeStyle = crossfade ? 'rgba(116, 192, 252, 0.95)' : 'rgba(255, 210, 127, 0.9)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  };
  ctx.save();
  ctx.beginPath();
  ctx.rect(x1, y, x2 - x1, h);
  ctx.clip();
  if (env.fadeIn > 0) drawCurve(0, env.inEnd, xIn);
  if (env.fadeOut > 0) drawCurve(env.outStart, len, xOut);
  ctx.restore();

  const dragging = S.dragState?.type === 'fade' && S.dragState.clip === clip;
  if (S.mode !== 'move' || !(isSelected || S.hoveredClipId === clip.id || dragging)) return;
  const hx = fadeHandleXs(clip);
  for (const which of ['in', 'out']) {
    const lit = (S.hoveredFade?.clipId === clip.id && S.hoveredFade.which === which) || (dragging && S.dragState.which === which);
    const cx = Math.max(x1 + 3, Math.min(x2 - 3, hx[which]));
    ctx.fillStyle = lit ? '#ffd27f' : 'rgba(255, 210, 127, 0.7)';
    ctx.strokeStyle = '#0d1b2a';
    ctx.lineWidth = 1;
    ctx.fillRect(cx - 3.5, y, 7, 7);
    ctx.strokeRect(cx - 3.5, y, 7, 7);
  }
  if (dragging) {
    const v = S.dragState.which === 'in' ? (clip.fadeIn || 0) : (clip.fadeOut || 0);
    ctx.fillStyle = '#ffd27f';
    ctx.font = '11px sans-serif';
    ctx.textAlign = S.dragState.which === 'in' ? 'left' : 'right';
    const label = v >= 1 ? `${v.toFixed(2)} s` : `${Math.round(v * 1000)} ms`;
    ctx.fillText(label, S.dragState.which === 'in' ? hx.in + 6 : hx.out - 6, y + 20);
  }
}

/**
 * Edge affordances: the right edge is the loop/resize handle (always shown), the left
 * edge a trim bracket that appears on hover in Move mode. The hovered zone lights up.
 */
export function drawEdgeHandles(clip, x1, x2, y, h, isSelected) {
  const { ctx } = S;
  const zone = Math.min(RESIZE_HANDLE_WIDTH, (x2 - x1) / 3);
  const hover = S.hoveredEdge?.clipId === clip.id ? S.hoveredEdge.edge : null;
  const active = S.dragState && S.dragState.clip === clip
    ? (S.dragState.type === 'trimStart' ? 'start' : S.dragState.type === 'loop' ? 'end' : null) : null;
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
  if (lit === 'start' || (S.mode === 'move' && isSelected)) {
    // Trim bracket: the left edge cuts the start.
    ctx.fillStyle = lit === 'start' ? '#ffd27f' : 'rgba(255, 210, 127, 0.45)';
    ctx.fillRect(x1, y, Math.max(2, zone / 3), h);
    ctx.fillRect(x1, y, zone, 2);
    ctx.fillRect(x1, y + h - 2, zone, 2);
  }
}

/** Placeholder for a clip whose audio file could not be loaded: red hatching + filename. */
export function drawMissingClip(clip, x1, y, w, h, isSelected) {
  const { ctx } = S;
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

/**
 * A track's take lanes (model/comp.js), below its clip row and automation lane: one row
 * per take with its clips drawn dimmer than the main lane (takes are never played). The
 * take clip last clicked (S.takeSelection) is outlined.
 */
export function drawTakeLanes(track, top, displayW) {
  const { ctx } = S;
  const dpr = window.devicePixelRatio || 1;
  const viewRight = S.canvas.width / dpr;
  track.takes.forEach((take, i) => {
    const y = top + i * TAKE_LANE_HEIGHT;
    ctx.fillStyle = '#0b0b16';
    ctx.fillRect(0, y, displayW, TAKE_LANE_HEIGHT);
    ctx.strokeStyle = '#262640';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(displayW, y + 0.5);
    ctx.stroke();
    // Header part: the take's name.
    ctx.fillStyle = '#8b91a3';
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`↳ ${take.name}`, 14, y + TAKE_LANE_HEIGHT / 2 + 4);
    for (const clip of take.clips) {
      const x1 = Math.max(TRACK_HEADER_WIDTH, timeToX(clip.startTime));
      const xs = timeToX(clip.startTime);
      const x2 = timeToX(clipEnd(clip));
      if (x2 < TRACK_HEADER_WIDTH || xs > viewRight || x2 - xs < 1) continue;
      const cy = y + 3;
      const ch = TAKE_LANE_HEIGHT - 6;
      const selected = S.takeSelection?.clipId === clip.id;
      ctx.save();
      ctx.globalAlpha = clip.missing ? 0.4 : 0.75;
      ctx.fillStyle = selected ? '#1e3a5f' : '#121a2b';
      ctx.fillRect(x1, cy, x2 - x1, ch);
      ctx.beginPath();
      ctx.rect(x1, cy, x2 - x1, ch);
      ctx.clip();
      if (!clip.missing) {
        drawClipWaveform(ctx, clip, {
          x: xs, y: cy, h: ch, pps: S.pixelsPerSecond, color: track.color, gain: clipGainLinear(clip),
          viewLeft: TRACK_HEADER_WIDTH, viewRight, dpr,
        });
      }
      ctx.restore();
      ctx.strokeStyle = selected ? '#4dabf7' : track.color;
      ctx.lineWidth = selected ? 2 : 1;
      ctx.strokeRect(x1, cy, x2 - x1, ch);
      if (x2 - x1 > 50) {
        ctx.fillStyle = '#c8ccd8';
        ctx.font = '10px sans-serif';
        const label = clip.missing ? `MISSING ${clip.filename}` : displayName(clip.filename, clip.meta);
        ctx.fillText(label.length > 40 ? `${label.slice(0, 39)}…` : label, x1 + 4, cy + 11);
      }
    }
  });
}
