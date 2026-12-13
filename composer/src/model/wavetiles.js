/**
 * Waveform tiles: fixed-width strips of a file's waveform at one zoom, keyed by file time
 * (not by a clip's offset or length), so trimming, splitting and copies of the same file
 * share them. Pure geometry, no DOM (view/waveform.js draws).
 */

/** Tile width in CSS px. */
export const TILE_PX = 512;

/**
 * The tile pieces that cover screen x [s, e) of one loop pass.
 * The pass starts at screen x `passX` and plays the file from `offset` (seconds) at `pps`
 * px per second. Tile k holds file time [k·TILE_PX/pps, (k+1)·TILE_PX/pps).
 * @returns {{k:number, sx:number, x:number, w:number}[]} tile index, x inside the tile,
 *   screen x and width (CSS px)
 */
export function tileSpans(passX, offset, pps, s, e, tilePx = TILE_PX) {
  const out = [];
  if (!(pps > 0) || !(e > s)) return out;
  const fileX0 = passX - offset * pps; // where file time 0 would be on screen
  const kFirst = Math.max(0, Math.floor((s - fileX0) / tilePx));
  const kLast = Math.floor((e - fileX0 - 1e-6) / tilePx);
  for (let k = kFirst; k <= kLast; k++) {
    const tileX = fileX0 + k * tilePx;
    const a = Math.max(s, tileX);
    const b = Math.min(e, tileX + tilePx);
    if (b > a) out.push({ k, sx: a - tileX, x: a, w: b - a });
  }
  return out;
}

/** Cache key of one tile. `pps` is rounded so float noise doesn't make new tiles. */
export function tileKey(filename, pps, k, h, color, dpr) {
  return `${filename}|${pps.toFixed(4)}|${k}|${h}|${color}|${dpr}`;
}
