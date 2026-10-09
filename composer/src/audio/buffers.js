/**
 * Decoded AudioBuffer cache keyed by clip filename (relative path).
 * Concurrent requests for the same file share one fetch/decode.
 */
import { audioCtx } from './context.js';

const cache = new Map();    // filename -> AudioBuffer
const pending = new Map();  // filename -> Promise<AudioBuffer>

/** Contract 1: clip paths may contain folders; encode each segment, keep the slashes. */
export function clipPathUrl(filename) {
  return '/api/clips/' + filename.split('/').map(encodeURIComponent).join('/');
}

export function getCachedBuffer(filename) {
  return cache.get(filename) || null;
}

export function loadAudioBuffer(filename) {
  const hit = cache.get(filename);
  if (hit) return Promise.resolve(hit);
  if (pending.has(filename)) return pending.get(filename);

  const p = (async () => {
    const res = await fetch(clipPathUrl(filename));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const arrayBuffer = await res.arrayBuffer();
    const buffer = await audioCtx.decodeAudioData(arrayBuffer);
    cache.set(filename, buffer);
    return buffer;
  })().finally(() => pending.delete(filename));

  pending.set(filename, p);
  return p;
}

export function clearBufferCache() {
  cache.clear();
  pending.clear();
}
