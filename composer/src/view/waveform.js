/**
 * Waveform drawing with a bitmap cache.
 *
 * A file's waveform is rendered per zoom level in fixed-width tiles of file time
 * (model/wavetiles.js, from multi-resolution peaks, see audio/peaks-source.js) and the
 * tiles a clip's visible passes need are blitted. Tiles don't depend on a clip's offset or
 * length, so trimming draws nothing new, split halves and copies share them, and a zoom
 * step renders only the visible tiles.
 */
import { pickLevel, columnPeak } from '../model/peaks.js';
import { ByteLRU } from '../model/lru.js';
import { TILE_PX, tileSpans, tileKey } from '../model/wavetiles.js';
import { peaksForClip } from '../audio/peaks-source.js';

const BITMAP_CACHE_BYTES = 192 * 1024 ** 2; // RGBA bytes

const bitmaps = new ByteLRU(BITMAP_CACHE_BYTES, (c) => c.width * c.height * 4);

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Tile k of a file's waveform at `pps`: file time [k·TILE_PX/pps, (k+1)·TILE_PX/pps). */
function tileBitmap(levels, filename, pps, k, h, color, dpr) {
  const key = tileKey(filename, pps, k, h, color, dpr);
  let bmp = bitmaps.get(key);
  if (bmp) return bmp;
  bmp = makeCanvas(Math.ceil(TILE_PX * dpr), Math.ceil(h * dpr));
  const ctx = bmp.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.fillStyle = color;
  const level = pickLevel(levels, pps);
  const sr = levels.sampleRate;
  const fileEnd = (level.data.length / 2) * level.samplesPerPeak / sr;
  const t0 = (k * TILE_PX) / pps;
  const mid = h / 2;
  const halfH = h / 2 - 4;
  ctx.beginPath();
  for (let px = 0; px < TILE_PX; px++) {
    const t = t0 + px / pps;
    if (t >= fileEnd) break;
    const [min, max] = columnPeak(level, sr, t, t + 1 / pps);
    ctx.rect(px, mid + min * halfH, 1, Math.max(1, (max - min) * halfH));
  }
  ctx.fill();
  bitmaps.set(key, bmp);
  return bmp;
}

/**
 * Draw a clip's waveform for all its loop passes, limited to [viewLeft, viewRight].
 * `x` is the clip's start; with a `phase` the first pass is drawn from mid-segment.
 * The first pass is brighter than the repeats; both multiply the caller's alpha (a muted
 * clip stays dimmed).
 * @returns {boolean} false when peaks aren't available yet
 */
export function drawClipWaveform(ctx, clip, { x, y, h, pps, color, viewLeft, viewRight, dpr = 1, gain = 1 }) {
  const levels = peaksForClip(clip);
  if (!levels || !(clip.duration > 0) || !(pps > 0)) return false;
  const passW = clip.duration * pps;
  const totalW = passW * clip.loopCount;
  const left = Math.max(x, viewLeft);
  const right = Math.min(x + totalW, viewRight);
  if (right <= left) return true;

  const phase = clip.phase || 0;
  const offset = clip.offset || 0;
  const originX = x - phase * pps; // where pass 0 would start
  const passCount = Math.ceil((phase + clip.duration * clip.loopCount) / clip.duration - 1e-9);
  const first = Math.max(0, Math.floor((left - originX) / passW));
  const last = Math.min(passCount - 1, Math.floor((right - originX) / passW));

  ctx.save();
  const baseAlpha = ctx.globalAlpha;
  for (let i = first; i <= last; i++) {
    const passX = originX + i * passW;
    const s = Math.max(left, passX);
    const e = Math.min(right, passX + passW);
    if (e <= s) continue;
    ctx.globalAlpha = baseAlpha * (i === 0 ? 0.8 : 0.5);
    // File time 0 snapped to a device pixel, so tile edges meet without a seam.
    const fileX0 = Math.round((passX - offset * pps) * dpr) / dpr;
    // Clip gain scales the drawn height around the centre (the clip's clip-rect cuts overs).
    const gh = h * Math.min(4, Math.max(0.05, gain));
    const gy = y + (h - gh) / 2;
    for (const t of tileSpans(fileX0, 0, pps, s, e)) {
      const bmp = tileBitmap(levels, clip.filename, pps, t.k, h, color, dpr);
      ctx.drawImage(bmp, t.sx * dpr, 0, t.w * dpr, bmp.height, t.x, gy, t.w, gh);
    }
  }
  ctx.restore();
  return true;
}

export function clearWaveformCache() {
  bitmaps.clear();
}
