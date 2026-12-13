/**
 * Mix rules (contract 2): effective gain = master × trackVolume × automation(t),
 * with mute/solo applied; pan is equal-power like Web Audio's StereoPannerNode.
 * Pure functions, shared by live playback and tests.
 */
import { valueAt } from './automation.js';

/** Clip gain limits in dB (contract 2: `clip.gain`, 0 = unity, omitted when 0). */
export const CLIP_GAIN_MIN = -48;
export const CLIP_GAIN_MAX = 24;

/** A clip gain from untrusted input: a finite number of dB in range, else 0. */
export function sanitizeClipGain(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return Math.round(Math.max(CLIP_GAIN_MIN, Math.min(CLIP_GAIN_MAX, v)) * 100) / 100;
}

/** Linear factor of a clip's gain (10^(dB/20)); 1 without one. */
export function clipGainLinear(clip) {
  const db = sanitizeClipGain(clip?.gain);
  return db === 0 ? 1 : 10 ** (db / 20);
}

/** Parse "-3", "+4.5 dB", "3db", "-1,5" -> dB, or null. */
export function parseGainInput(text) {
  const m = String(text ?? '').trim().replace(',', '.').match(/^([+-]?\d+(?:\.\d+)?)\s*(?:db)?$/i);
  return m ? Number(m[1]) : null;
}

/** "+3.0 dB" / "-6.5 dB" / "" for unity. */
export function clipGainLabel(db) {
  const v = sanitizeClipGain(db);
  if (v === 0) return '';
  return `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
}

/**
 * Match Loudness: the clip gains (dB) that bring each clip's measured loudness to the
 * reference clip's heard loudness (its LUFS + its own gain). Clips without a measurement
 * are left out. Results are clamped to the gain range.
 * @param {{id:string, lufs:number|null, gain?:number}[]} clips
 * @returns {Map<string, number>} clip id -> new gain in dB
 */
export function matchLoudnessGains(clips, referenceId) {
  const out = new Map();
  const ref = clips.find((c) => c.id === referenceId);
  if (!ref || !Number.isFinite(ref.lufs)) return out;
  const target = ref.lufs + sanitizeClipGain(ref.gain);
  for (const c of clips) {
    if (!Number.isFinite(c.lufs)) continue;
    out.set(c.id, sanitizeClipGain(target - c.lufs));
  }
  return out;
}

/**
 * A track is heard unless muted, or unless another track is soloed and this one isn't.
 * Reference tracks (`track.reference`, for A/B) are never part of the mix: with
 * `{reference: true}` (A/B on the reference) only they are heard, else they are silent.
 */
export function isAudible(track, tracks, { reference = false } = {}) {
  if (reference) return !!track.reference && !track.mute;
  if (track.reference || track.mute) return false;
  const anySolo = tracks.some(t => t.solo && !t.reference);
  return !anySolo || !!track.solo;
}

/**
 * Static part of a track's gain (no automation, no master). On the reference side of A/B a
 * reference track plays at `referenceGain` (the level match), not at its fader.
 */
export function trackGain(track, tracks, ab = {}) {
  if (!isAudible(track, tracks, ab)) return 0;
  return ab.reference ? (ab.referenceGain ?? 1) : track.volume;
}

/** A/B level match: the linear gain that brings the reference to the mix's loudness (±24 dB). */
export function referenceMatchGain(mixLufs, refLufs) {
  if (!Number.isFinite(mixLufs) || !Number.isFinite(refLufs)) return 1;
  return 10 ** (Math.max(-24, Math.min(24, mixLufs - refLufs)) / 20);
}

/** Full gain of a track at timeline time t. */
export function effectiveGain(masterVolume, track, tracks, t) {
  return masterVolume * trackGain(track, tracks) * valueAt(track.automation, t);
}

/**
 * Equal-power pan gains for a mono source, as StereoPannerNode computes them:
 * x = (pan + 1) / 2, L = cos(x·π/2), R = sin(x·π/2).
 * @returns {[number, number]} [left, right]
 */
export function equalPowerPan(pan) {
  const p = Math.max(-1, Math.min(1, pan || 0));
  const x = (p + 1) / 2;
  return [Math.cos((x * Math.PI) / 2), Math.sin((x * Math.PI) / 2)];
}

/** Short label for a pan value: C, L25, R100. */
export function panLabel(pan) {
  const v = Math.round((pan || 0) * 100);
  if (v === 0) return 'C';
  return v < 0 ? `L${-v}` : `R${v}`;
}
