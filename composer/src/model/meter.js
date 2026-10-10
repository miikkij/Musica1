/**
 * Level-meter math: peak/RMS of analyser buffers, peak-meter ballistics (instant attack,
 * dB/s decay, peak hold, clip latch) and an approximate short-term loudness (LUFS over a
 * sliding 3 s window of K-weighted mean squares, BS.1770 style without gating).
 * Everything works on preallocated buffers: nothing here allocates per update.
 * Pure module: no DOM, no audio.
 */

export const METER_FLOOR_DB = -60;
/** A sample at or above this amplitude counts as clipping. */
export const CLIP_AMP = 0.999;

export function ampToDb(a) {
  return a > 0 ? 20 * Math.log10(a) : -Infinity;
}

/** dB -> 0..1 for drawing (linear in dB from METER_FLOOR_DB to 0 dB). */
export function dbToFraction(db) {
  if (!(db > METER_FLOOR_DB)) return 0;
  return Math.min(1, (db - METER_FLOOR_DB) / -METER_FLOOR_DB);
}

/** Largest |sample| among the last `n` samples of `buf` (all by default). */
export function peakOf(buf, n = buf.length) {
  let p = 0;
  for (let i = Math.max(0, buf.length - n); i < buf.length; i++) {
    const v = buf[i] < 0 ? -buf[i] : buf[i];
    if (v > p) p = v;
  }
  return p;
}

/** Mean of the squares of the last `n` samples of `buf`. */
export function meanSquare(buf, n = buf.length) {
  const count = Math.min(n, buf.length);
  if (count <= 0) return 0;
  let sum = 0;
  for (let i = buf.length - count; i < buf.length; i++) sum += buf[i] * buf[i];
  return sum / count;
}

export class PeakMeter {
  constructor({ holdMs = 1500, decayDbPerSec = 24 } = {}) {
    this.holdMs = holdMs;
    this.decay = decayDbPerSec;
    this.reset();
  }

  reset() {
    this.levelDb = -Infinity;
    this.holdDb = -Infinity;
    this.holdUntil = 0;
    this.lastMs = null;
    this.clipped = false;
  }

  /** Feed the peak amplitude seen since the last update, at time `nowMs`. */
  update(peakAmp, nowMs) {
    const db = ampToDb(peakAmp);
    const dt = this.lastMs == null ? 0 : Math.max(0, nowMs - this.lastMs) / 1000;
    this.lastMs = nowMs;
    const fallen = this.levelDb - this.decay * dt;
    this.levelDb = db >= fallen ? db : fallen;
    if (this.levelDb < METER_FLOOR_DB - 20) this.levelDb = -Infinity;
    if (db >= this.holdDb || nowMs >= this.holdUntil) {
      if (db >= this.holdDb) {
        this.holdDb = db;
        this.holdUntil = nowMs + this.holdMs;
      } else {
        this.holdDb = this.levelDb;
      }
    }
    if (peakAmp >= CLIP_AMP) this.clipped = true;
  }
}

/** LUFS of a K-weighted mean square summed over channels (BS.1770: -0.691 + 10·log10). */
export function lufsFromMeanSquare(ms) {
  return ms > 0 ? -0.691 + 10 * Math.log10(ms) : -Infinity;
}

/** Sliding-window average of K-weighted mean squares; preallocated ring buffer. */
export class ShortTermLoudness {
  constructor(windowSec = 3, capacity = 512) {
    this.windowSec = windowSec;
    this.ms = new Float64Array(capacity);
    this.dur = new Float64Array(capacity);
    this.reset();
  }

  reset() {
    this.head = 0;
    this.count = 0;
  }

  /** Add one block: summed channel mean square `ms` over `durationSec` seconds. */
  push(ms, durationSec) {
    if (!(durationSec > 0)) return;
    const cap = this.ms.length;
    this.ms[this.head] = ms;
    this.dur[this.head] = durationSec;
    this.head = (this.head + 1) % cap;
    if (this.count < cap) this.count++;
  }

  /** Duration-weighted mean over the newest blocks covering windowSec. */
  lufs() {
    const cap = this.ms.length;
    let total = 0;
    let weighted = 0;
    for (let k = 1; k <= this.count && total < this.windowSec - 1e-9; k++) {
      const i = (this.head - k + cap) % cap;
      const d = Math.min(this.dur[i], this.windowSec - total);
      total += d;
      weighted += this.ms[i] * d;
    }
    return total > 0 ? lufsFromMeanSquare(weighted / total) : -Infinity;
  }
}

/** Drop per-track meters whose track no longer exists. Returns how many were removed. */
export function pruneTrackMeters(meters, liveIds) {
  const keep = new Set(liveIds);
  let removed = 0;
  for (const id of [...meters.keys()]) {
    if (!keep.has(id)) {
      meters.delete(id);
      removed++;
    }
  }
  return removed;
}

/** "≈ −14 LUFS", or "— LUFS" for silence. */
export function formatLufs(lufs) {
  if (!(lufs > -70)) return '— LUFS';
  const r = Math.round(lufs);
  return `≈ ${r < 0 ? '−' : ''}${Math.abs(r)} LUFS`;
}
