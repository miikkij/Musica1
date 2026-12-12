/**
 * Decoded AudioBuffer cache keyed by clip filename (relative path, contract 1).
 *
 * Bounded by estimated decoded bytes (LRU). Clips on the timeline hold a reference to
 * their buffer, so evicting an entry only frees audio nothing uses any more.
 * Concurrent requests for the same file share one fetch/decode.
 */
import { audioCtx } from './context.js';
import { ByteLRU, audioBufferBytes } from '../model/lru.js';

export const BUFFER_CACHE_BYTES = 1.5 * 1024 ** 3;
/** A clip fetch that takes longer than this fails (and the clip becomes a placeholder). */
export const FETCH_TIMEOUT_MS = 60_000;

const cache = new ByteLRU(BUFFER_CACHE_BYTES, audioBufferBytes);
const pending = new Map();  // filename -> Promise<AudioBuffer>
let generation = 0;         // bumps on clear, so in-flight decodes don't refill a cleared cache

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

  const gen = generation;
  const p = (async () => {
    // A hung backend must not keep a project load (and its paused autosave) waiting forever.
    const res = await fetch(clipPathUrl(filename), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const arrayBuffer = await res.arrayBuffer();
    const buffer = await audioCtx.decodeAudioData(arrayBuffer);
    if (gen === generation) cache.set(filename, buffer);
    return buffer;
  })().finally(() => {
    if (pending.get(filename) === p) pending.delete(filename);
  });

  pending.set(filename, p);
  return p;
}

export function clearBufferCache() {
  generation++;
  cache.clear();
  pending.clear();
}

export function bufferCacheStats() {
  return { entries: cache.size, bytes: cache.bytes, maxBytes: BUFFER_CACHE_BYTES };
}
