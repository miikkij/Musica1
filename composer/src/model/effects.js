/**
 * Track effects (contract 2): a 3-band EQ and a send to the shared reverb. Pure, no DOM.
 *
 * - `track.eq = {low, mid, midFreq, high}`: gains in dB (−18..+18) for a low shelf at
 *   200 Hz, a peaking band at `midFreq` (200..8000 Hz, Q 0.9) and a high shelf at 6 kHz,
 *   with the Web Audio BiquadFilterNode formulas (`biquadCoefficients`; export runs the same
 *   coefficients, services/effects.py, pinned by test/fixtures/eq-coefficients.json).
 *   Omitted when all three gains are 0. In the signal path the EQ comes first (before the
 *   track's automation, volume and pan).
 * - `track.reverb`: send level 0..1 of the track's post-pan signal into the shared reverb
 *   (one impulse response for browser and export: GET /api/effects/reverb-ir). Omitted at 0.
 */

export const EQ_LIMIT_DB = 18;
export const EQ_BANDS = {
  low: { type: 'lowshelf', freq: 200 },
  mid: { type: 'peaking', q: 0.9 },
  high: { type: 'highshelf', freq: 6000 },
};
export const MID_FREQ_DEFAULT = 1000;
export const MID_FREQ_MIN = 200;
export const MID_FREQ_MAX = 8000;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round = (v, step) => Math.round(v / step) * step;

/** EQ from untrusted input: {low, mid, midFreq, high}, or null when it does nothing. */
export function sanitizeEq(eq) {
  if (!eq || typeof eq !== 'object') return null;
  const g = (v) => round(clamp(num(v) ?? 0, -EQ_LIMIT_DB, EQ_LIMIT_DB), 0.1) || 0;
  const out = {
    low: g(eq.low),
    mid: g(eq.mid),
    midFreq: Math.round(clamp(num(eq.midFreq) ?? MID_FREQ_DEFAULT, MID_FREQ_MIN, MID_FREQ_MAX)),
    high: g(eq.high),
  };
  return out.low || out.mid || out.high ? out : null;
}

/** A send level from untrusted input: 0..1 (two decimals), 0 when invalid. */
export function sanitizeSend(v) {
  const n = num(v);
  return n === null ? 0 : round(clamp(n, 0, 1), 0.01) || 0;
}

/** The three filters of an EQ: [{type, freq, gainDb, q}] (gain 0 bands included). */
export function eqFilters(eq) {
  const e = sanitizeEq(eq) || { low: 0, mid: 0, midFreq: MID_FREQ_DEFAULT, high: 0 };
  return [
    { type: 'lowshelf', freq: EQ_BANDS.low.freq, gainDb: e.low, q: 1 },
    { type: 'peaking', freq: e.midFreq, gainDb: e.mid, q: EQ_BANDS.mid.q },
    { type: 'highshelf', freq: EQ_BANDS.high.freq, gainDb: e.high, q: 1 },
  ];
}

/**
 * Normalised biquad coefficients [b0, b1, b2, a1, a2] (a0 = 1) of a Web Audio
 * BiquadFilterNode: lowshelf / highshelf (shelf slope S = 1) and peaking (Q linear).
 */
export function biquadCoefficients(type, freq, gainDb, q, sampleRate) {
  const A = 10 ** (gainDb / 40);
  const w0 = (2 * Math.PI * Math.min(freq, sampleRate / 2)) / sampleRate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  let b0; let b1; let b2; let a0; let a1; let a2;
  if (type === 'peaking') {
    const alpha = sin / (2 * q);
    b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A;
    a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A;
  } else {
    const alpha = (sin / 2) * Math.sqrt(2); // S = 1
    const k = 2 * Math.sqrt(A) * alpha;
    if (type === 'lowshelf') {
      b0 = A * ((A + 1) - (A - 1) * cos + k); b1 = 2 * A * ((A - 1) - (A + 1) * cos); b2 = A * ((A + 1) - (A - 1) * cos - k);
      a0 = (A + 1) + (A - 1) * cos + k; a1 = -2 * ((A - 1) + (A + 1) * cos); a2 = (A + 1) + (A - 1) * cos - k;
    } else { // highshelf
      b0 = A * ((A + 1) + (A - 1) * cos + k); b1 = -2 * A * ((A - 1) + (A + 1) * cos); b2 = A * ((A + 1) + (A - 1) * cos - k);
      a0 = (A + 1) - (A - 1) * cos + k; a1 = 2 * ((A - 1) - (A + 1) * cos); a2 = (A + 1) - (A - 1) * cos - k;
    }
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}

/** "EQ +3/−2/+1 · Rev 30%" for a track, or '' without effects. */
export function effectsSummary(track) {
  const eq = sanitizeEq(track?.eq);
  const send = sanitizeSend(track?.reverb);
  const f = (v) => `${v > 0 ? '+' : ''}${v}`;
  const parts = [];
  if (eq) parts.push(`EQ ${f(eq.low)}/${f(eq.mid)}/${f(eq.high)}`);
  if (send) parts.push(`Rev ${Math.round(send * 100)}%`);
  return parts.join(' · ');
}
