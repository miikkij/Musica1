/** Volume automation lane drawing. */
import { AUTOMATION_LANE_HEIGHT, TRACK_HEADER_WIDTH } from './constants.js';
import { timeToX } from './geometry.js';
import { S } from './state.js';

export function drawAutomationEnvelope(track, autoY, displayW) {
  const { ctx } = S;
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
    const isSelected = S.selectedAutomationPoint?.trackId === track.id && S.selectedAutomationPoint?.pointIndex === i;
    const isHovered = S.hoveredAutomationPoint?.trackId === track.id && S.hoveredAutomationPoint?.pointIndex === i;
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

    if (isHovered || (S.dragState?.type === 'automation' && S.dragState.trackId === track.id && S.dragState.pointIndex === i)) {
      ctx.fillStyle = '#e0e0e0';
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.round(p.value * 100)}%`, px, py - 10);
      ctx.textAlign = 'left';
    }
  }
}
