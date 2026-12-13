/** Track header drawing (name, M/S/Auto buttons, pan knob, volume bar, colour strip, resize edge). */
import { panLabel } from '../model/mix.js';
import { formatDb, headerLayout } from '../model/trackheader.js';
import { TRACK_HEADER_WIDTH } from './constants.js';
import { baseHeight } from './geometry.js';
import { S } from './state.js';

export function roundRect(x, y, w, h, r) {
  const { ctx } = S;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** A header toggle button: label centred, filled with `on` colour when active. */
export function drawToggle(r, y, label, active, onFill, onText = '#111') {
  const { ctx } = S;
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
export function drawHeader(track, y) {
  const { ctx } = S;
  const h = baseHeight(track);
  const L = headerLayout(h);
  ctx.fillStyle = track === S.selectedTrack ? '#1e2a4a' : '#111828';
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
  let name = track.reference ? `REF · ${track.name}` : track.name; // A/B reference: never in the mix
  if (track.eq || track.reverb) name = `${name} · FX`; // track effects (model/effects.js)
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
  ctx.fillStyle = S.dragState?.type === 'height' && S.dragState.track === track ? '#4dabf7' : '#2c3557';
  ctx.fillRect(TRACK_HEADER_WIDTH / 2 - 12, y + h - 3, 24, 2);
}
