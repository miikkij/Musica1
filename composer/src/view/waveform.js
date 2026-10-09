/**
 * Waveform drawing with a bitmap cache.
 *
 * One loop pass of a clip is rendered once per zoom level into an offscreen bitmap
 * (from multi-resolution peaks, see audio/peaks-source.js) and then blitted for each
 * visible pass. Very wide passes (deep zoom on long clips) skip the cache and draw only
 * the visible columns.
 */
import { pickLevel, columnPeak } from '../model/peaks.js';
import { ByteLRU } from '../model/lru.js';
import { peaksForClip } from '../audio/peaks-source.js';

const MAX_BITMAP_PX = 8192;                 // device pixels
const BITMAP_CACHE_BYTES = 192 * 1024 ** 2; // RGBA bytes

const bitmaps = new ByteLRU(BITMAP_CACHE_BYTES, (c) => c.width * c.height * 4);

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Fill waveform columns [px0, px1) of one pass into ctx (CSS px), x relative to the pass start. */
function fillColumns(ctx, levels, clip, pps, px0, px1, originX, y, h) {
  const level = pickLevel(levels, pps);
  const sr = levels.sampleRate;
  const mid = y + h / 2;
  const halfH = h / 2 - 4;
  const offset = clip.offset || 0;
  const passW = clip.duration * pps;
  ctx.beginPath();
  for (let px = Math.max(0, Math.floor(px0)); px < Math.min(px1, passW); px++) {
    const t0 = offset + px / pps;
    const [min, max] = columnPeak(level, sr, t0, t0 + 1 / pps);
    ctx.rect(originX + px, mid + min * halfH, 1, Math.max(1, (max - min) * halfH));
  }
  ctx.fill();
}

function passBitmap(levels, clip, pps, h, color, dpr) {
  const key = `${clip.filename}|${clip.offset || 0}|${clip.duration}|${pps.toFixed(4)}|${h}|${color}|${dpr}`;
  let bmp = bitmaps.get(key);
  if (!bmp) {
    const w = Math.max(1, Math.ceil(clip.duration * pps));
    bmp = makeCanvas(Math.ceil(w * dpr), Math.ceil(h * dpr));
    const bctx = bmp.getContext('2d');
    bctx.scale(dpr, dpr);
    bctx.fillStyle = color;
    fillColumns(bctx, levels, clip, pps, 0, w, 0, 0, h);
    bitmaps.set(key, bmp);
  }
  return bmp;
}

/**
 * Draw a clip's waveform for all its loop passes, limited to [viewLeft, viewRight].
 * `x` is the clip's start; with a `phase` the first pass is drawn from mid-segment.
 * @returns {boolean} false when peaks aren't available yet
 */
export function drawClipWaveform(ctx, clip, { x, y, h, pps, color, viewLeft, viewRight, dpr = 1 }) {
  const levels = peaksForClip(clip);
  if (!levels || !(clip.duration > 0)) return false;
  const passW = clip.duration * pps;
  const totalW = passW * clip.loopCount;
  const left = Math.max(x, viewLeft);
  const right = Math.min(x + totalW, viewRight);
  if (right <= left) return true;

  const phase = clip.phase || 0;
  const originX = x - phase * pps; // where pass 0 would start
  const passCount = Math.ceil((phase + clip.duration * clip.loopCount) / clip.duration - 1e-9);
  const useBitmap = passW * dpr <= MAX_BITMAP_PX;
  const bmp = useBitmap ? passBitmap(levels, clip, pps, h, color, dpr) : null;
  const first = Math.max(0, Math.floor((left - originX) / passW));
  const last = Math.min(passCount - 1, Math.floor((right - originX) / passW));

  ctx.save();
  ctx.fillStyle = color;
  for (let i = first; i <= last; i++) {
    const passX = originX + i * passW;
    const s = Math.max(left, passX);
    const e = Math.min(right, passX + passW);
    if (e <= s) continue;
    ctx.globalAlpha = i === 0 ? 0.8 : 0.5;
    if (bmp) {
      const sx = (s - passX) * dpr;
      const sw = Math.min(bmp.width - sx, (e - s) * dpr);
      if (sw > 0) ctx.drawImage(bmp, sx, 0, sw, bmp.height, s, y, sw / dpr, h);
    } else {
      fillColumns(ctx, levels, clip, pps, s - passX, e - passX, passX, y, h);
    }
  }
  ctx.restore();
  return true;
}

export function clearWaveformCache() {
  bitmaps.clear();
}
