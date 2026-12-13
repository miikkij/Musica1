/**
 * The shared reverb's impulse response: the same file export convolves with
 * (GET /api/effects/reverb-ir), decoded once (resampled to the AudioContext's rate).
 */
import { audioCtx } from './context.js';

let pending = null;
let ir = null;

/** The decoded impulse response, or null until it arrived. Starts loading on first call. */
export function reverbIR() {
  if (!ir && !pending) {
    pending = fetch('/api/effects/reverb-ir', { signal: AbortSignal.timeout(30_000) })
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((data) => audioCtx.decodeAudioData(data))
      .then((buf) => { ir = buf; return buf; })
      .catch((err) => { console.warn('reverb impulse response unavailable:', err); pending = null; return null; });
  }
  return ir;
}

/** Resolves when the impulse response is there (or null when it can't be loaded). */
export function reverbReady() {
  reverbIR();
  return ir ? Promise.resolve(ir) : pending;
}
