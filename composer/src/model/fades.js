/**
 * Clip fades: an equal-power gain envelope over a clip's whole span (across loop passes).
 *
 *   gain(τ) = sin(π/2 · τ/fadeIn) · sin(π/2 · (length − τ)/fadeOut)   (each factor 1 outside its fade)
 *
 * τ is seconds since the clip start, `length` the clip's timeline length. Every clip edge
 * also gets an automatic de-click ramp (DECLICK, 5 ms) unless its explicit fade is longer,
 * and fades that would overlap are scaled down to meet. services/audio.py renders the
 * identical curve on export (contract 2); test/fixtures/fade-curve.json pins the values
 * for both test suites. Pure module: no DOM, no audio.
 */
import { clipLength } from './loop.js';

/** Automatic fade at every clip start and end (seconds). */
export const DECLICK = 0.005;
/** Fades given to clips placed by timeline AI actions, so regenerated seams are soft. */
export const AI_SEAM_FADE = 0.01;

/** Equal-power fade-in shape for progress x in 0..1 (the fade-out is its mirror). */
export function equalPower(x) {
  return Math.sin(Math.max(0, Math.min(1, x)) * Math.PI / 2);
}

/**
 * Fade lengths actually applied to a clip `length` seconds long: at least `declick`,
 * scaled down proportionally when fade-in + fade-out would exceed the clip.
 */
export function effectiveFades(fadeIn, fadeOut, length, declick = DECLICK) {
  let fi = Math.max(fadeIn > 0 ? fadeIn : 0, declick);
  let fo = Math.max(fadeOut > 0 ? fadeOut : 0, declick);
  if (!(length > 0)) return { fadeIn: 0, fadeOut: 0 };
  if (fi + fo > length) {
    const k = length / (fi + fo);
    fi *= k;
    fo *= k;
  }
  return { fadeIn: fi, fadeOut: fo };
}

/** Envelope value at clip time τ for effective fades (see effectiveFades). */
export function fadeGainAt(tau, { fadeIn, fadeOut, length }) {
  let g = 1;
  if (fadeIn > 0 && tau < fadeIn) g *= equalPower(tau / fadeIn);
  if (fadeOut > 0 && tau > length - fadeOut) g *= equalPower((length - tau) / fadeOut);
  return g;
}

/** The effective envelope of a clip: {fadeIn, fadeOut, length} for fadeGainAt. */
export function clipEnvelope(clip, declick = DECLICK) {
  const length = clipLength(clip);
  return { ...effectiveFades(clip.fadeIn, clip.fadeOut, length, declick), length };
}

/** Points per scheduled curve: linear interpolation between them stays within ~2e-5 of the sine. */
function curvePoints(duration) {
  return Math.max(128, Math.min(4096, Math.ceil(duration * 2000)));
}

/**
 * Gain automation for the part [a, b) of a clip that one playback pass covers, in timeline
 * seconds: [{type:'set', time, value}] and [{type:'curve', time, duration, values}] for
 * AudioParam.setValueAtTime / setValueCurveAtTime. Curves never overlap; between them the
 * gain holds (1 in the middle of the clip).
 */
export function envelopeEvents(clip, a, b, { declick = DECLICK } = {}) {
  const env = clipEnvelope(clip, declick);
  const S = clip.startTime;
  const E = S + env.length;
  const at = (t) => fadeGainAt(t - S, env);
  const events = [];
  const curve = (s, e) => {
    const n = curvePoints(e - s);
    const values = new Float32Array(n);
    for (let i = 0; i < n; i++) values[i] = at(s + ((e - s) * i) / (n - 1));
    return { type: 'curve', time: s, duration: e - s, values };
  };
  const minSpan = 1e-6;
  let cursor = a;
  const inStart = Math.max(a, S);
  const inEnd = Math.min(b, S + env.fadeIn);
  if (inEnd - inStart > minSpan) {
    if (inStart > a) events.push({ type: 'set', time: a, value: at(a) });
    events.push(curve(inStart, inEnd));
    cursor = inEnd;
  } else {
    events.push({ type: 'set', time: a, value: at(a) });
  }
  const outStart = Math.max(a, E - env.fadeOut, cursor);
  const outEnd = Math.min(b, E);
  if (outEnd - outStart > minSpan) {
    if (outStart > cursor + minSpan) events.push({ type: 'set', time: outStart, value: at(outStart) });
    events.push(curve(outStart, outEnd));
  }
  return events;
}

/**
 * Gain the scheduled events produce at timeline time t (linear interpolation inside curves,
 * hold elsewhere), the way an AudioParam evaluates them. For tests and diagnostics.
 */
export function evaluateEvents(events, t) {
  let value = 1;
  for (const ev of events) {
    if (ev.time > t) break;
    if (ev.type === 'set') {
      value = ev.value;
    } else {
      const n = ev.values.length;
      const pos = Math.min(1, (t - ev.time) / ev.duration) * (n - 1);
      const i = Math.min(n - 2, Math.floor(pos));
      value = ev.values[i] + (ev.values[i + 1] - ev.values[i]) * (pos - i);
    }
  }
  return value;
}
