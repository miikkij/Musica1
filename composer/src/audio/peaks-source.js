/**
 * Where waveform peaks come from. The default computes multi-resolution min/max peaks
 * from the decoded buffer once per buffer. A server-side source (e.g. a future
 * GET /api/clips/{path}/peaks) can be plugged in with setPeaksProvider; it may return
 * levels synchronously, a Promise of levels, or null to fall back to the local computation.
 *
 * Levels shape: { sampleRate, levels: [{ samplesPerPeak, data: Float32Array(min,max pairs) }] }
 */
import { buildPeakLevels } from '../model/peaks.js';

const local = new WeakMap();    // AudioBuffer -> levels
const remote = new Map();       // filename -> levels | Promise | null
let provider = null;
let onReady = null;

/** fn(filename) -> levels | Promise<levels|null> | null */
export function setPeaksProvider(fn) {
  provider = fn;
  remote.clear();
}

/** Called when asynchronously provided peaks arrive (to trigger a redraw). */
export function setOnPeaksReady(fn) {
  onReady = fn;
}

/** Min/max across channels for one channel-sized pass, then mipmapped. */
function computeLocal(buffer) {
  let channel = buffer.getChannelData(0);
  if (buffer.numberOfChannels > 1) {
    // Fold channels by largest magnitude so stereo content isn't hidden.
    const n = buffer.length;
    const folded = new Float32Array(n);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      for (let i = 0; i < n; i++) if (Math.abs(d[i]) > Math.abs(folded[i])) folded[i] = d[i];
    }
    channel = folded;
  }
  return buildPeakLevels(channel, buffer.sampleRate);
}

/** Peak levels for a clip, or null while unavailable. */
export function peaksForClip(clip) {
  if (provider) {
    const r = remote.get(clip.filename);
    if (r && !(r instanceof Promise)) return r;
    if (r === undefined) {
      const out = provider(clip.filename);
      if (out instanceof Promise) {
        remote.set(clip.filename, out);
        out.then(
          (levels) => { remote.set(clip.filename, levels || null); if (levels && onReady) onReady(); },
          () => remote.set(clip.filename, null),
        );
      } else {
        remote.set(clip.filename, out || null);
        if (out) return out;
      }
    }
  }
  if (!clip.buffer) return null;
  let levels = local.get(clip.buffer);
  if (!levels) {
    levels = computeLocal(clip.buffer);
    local.set(clip.buffer, levels);
  }
  return levels;
}
