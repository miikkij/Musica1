/**
 * Clip preview for the library and the Generate panel's results: one clip at a time,
 * played through the shared AudioContext on its own GainNode straight to the output
 * (the timeline's mixer graph only exists while the transport plays).
 *
 * Starting another preview, starting an Audition, dragging a clip or pressing timeline
 * Play stops the current preview. A "loop" toggle (persisted) makes previews repeat.
 */
import { audioCtx } from '../../audio/context.js';
import { loadAudioBuffer } from '../../audio/buffers.js';
import * as player from '../../audio/player.js';
import { toast } from '../../toast.js';
import { claimPlayback, releasePlayback } from './exclusive.js';

const LOOP_KEY = 'composer_preview_loop';
export const PREVIEW_LEVEL = 0.8; // a little under unity: clips are mastered near 0 dBFS

let loop = false;
try { loop = localStorage.getItem(LOOP_KEY) === '1'; } catch { /* storage blocked */ }

/** {filename, loading, source, gain, startedAt, duration} while previewing, else null. */
let current = null;
let token = 0;
let rafId = 0;
const stateListeners = new Set();
const progressListeners = new Set();

function emitState() {
  const file = current?.filename ?? null;
  for (const fn of stateListeners) {
    try { fn(file); } catch (err) { console.error('preview listener failed', err); }
  }
}

/** fn(filename|null) whenever the previewed clip changes (or the loop toggle). Returns an unsubscribe. */
export function onPreviewChange(fn) {
  stateListeners.add(fn);
  return () => stateListeners.delete(fn);
}

/** fn(filename, fraction 0..1) on every animation frame while a clip plays. */
export function onPreviewProgress(fn) {
  progressListeners.add(fn);
  return () => progressListeners.delete(fn);
}

export function previewFile() { return current?.filename ?? null; }
export function isPreviewing(filename) { return !!current && (filename == null || current.filename === filename); }
export function getPreviewLoop() { return loop; }

export function setPreviewLoop(on) {
  loop = !!on;
  try { localStorage.setItem(LOOP_KEY, loop ? '1' : '0'); } catch { /* storage blocked */ }
  if (current?.source) current.source.loop = loop;
  emitState();
}

/** Playback position as a fraction of the clip (wraps while looping). */
export function previewProgress() {
  if (!current?.source || !(current.duration > 0)) return 0;
  const t = audioCtx.currentTime - current.startedAt;
  return loop ? (t % current.duration) / current.duration : Math.min(1, t / current.duration);
}

function tick() {
  rafId = 0;
  if (!current) return;
  // Pressing timeline Play (button or Space) ends the preview. A preview started while the
  // timeline already plays (auditioning over the mix) keeps going until Play is pressed again.
  const playing = player.isPlaying();
  if (playing && !current.timelinePlaying) {
    stopPreview();
    return;
  }
  current.timelinePlaying = playing;
  if (current.source) {
    const p = previewProgress();
    for (const fn of progressListeners) {
      try { fn(current.filename, p); } catch (err) { console.error('preview progress listener failed', err); }
    }
  }
  rafId = requestAnimationFrame(tick);
}

export function stopPreview() {
  if (!current) return;
  const c = current;
  current = null;
  token++;
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
  if (c.source) {
    c.source.onended = null;
    try { c.source.stop(); } catch { /* already stopped */ }
  }
  try { c.gain?.disconnect(); } catch { /* already disconnected */ }
  releasePlayback(stopPreview);
  emitState();
}

/**
 * Preview `filename` (a contract-1 path). `label` names the clip in the error toast.
 * Resolves once playback started (or failed).
 */
export async function startPreview(filename, { label } = {}) {
  stopPreview();
  claimPlayback(stopPreview);
  const my = ++token;
  current = { filename, loading: true, source: null, gain: null, startedAt: 0, duration: 0, timelinePlaying: player.isPlaying() };
  emitState();
  rafId = requestAnimationFrame(tick);

  let buffer;
  try {
    buffer = await loadAudioBuffer(filename);
    if (my === token && audioCtx.state === 'suspended') await audioCtx.resume();
  } catch (err) {
    if (my !== token) return;
    stopPreview();
    const why = /HTTP 404/.test(err?.message || '') ? 'the file is missing' : (err?.message || 'unknown error');
    toast(`Can't preview "${label || filename}": ${why}`, 'error');
    return;
  }
  if (my !== token) return; // stopped or replaced while loading

  const gain = audioCtx.createGain();
  gain.gain.value = PREVIEW_LEVEL;
  gain.connect(audioCtx.destination);
  const source = audioCtx.createBufferSource();
  source.buffer = buffer;
  source.loop = loop;
  source.connect(gain);
  source.onended = () => { if (current?.source === source) stopPreview(); };
  Object.assign(current, { loading: false, source, gain, startedAt: audioCtx.currentTime, duration: buffer.duration });
  source.start();
  emitState();
}

/** Stop if `filename` is previewing, else start it. */
export function togglePreview(filename, opts) {
  if (isPreviewing(filename)) stopPreview();
  else startPreview(filename, opts);
}
