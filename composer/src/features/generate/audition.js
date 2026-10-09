/**
 * Audition: preview library clips outside the timeline (variation takes in sequence).
 * Plays straight to the speakers through the shared AudioContext, independent of
 * the transport. Starting a new audition stops the previous one, and any clip preview
 * (features/library/preview.js): one sidebar preview at a time.
 */
import { audioCtx } from '../../audio/context.js';
import { loadAudioBuffer } from '../../audio/buffers.js';
import { nextTake } from '../../model/genhistory.js';
import { claimPlayback, releasePlayback } from '../library/exclusive.js';

const GAP_SECONDS = 0.35;

let session = null; // {files, current, source, gain, onChange, stopped, timer}

function notify() {
  session?.onChange?.(session.stopped ? null : session.current);
}

export function stopAudition() {
  if (!session) return;
  const s = session;
  s.stopped = true;
  clearTimeout(s.timer);
  try { s.source?.stop(); } catch { /* already stopped */ }
  s.gain?.disconnect();
  releasePlayback(stopAudition);
  notify();
  session = null;
}

export function isAuditioning(files) {
  return !!session && !session.stopped && (!files || session.files === files || session.key === files.join('|'));
}

async function playNext(s) {
  const i = nextTake(s.files, s.current);
  if (s.stopped || i === -1) {
    if (session === s) stopAudition();
    return;
  }
  s.current = s.files[i];
  notify();
  let buffer;
  try {
    buffer = await loadAudioBuffer(s.current);
  } catch {
    if (!s.stopped) playNext(s); // skip a missing take
    return;
  }
  if (s.stopped) return;
  if (audioCtx.state === 'suspended') await audioCtx.resume();
  const source = audioCtx.createBufferSource();
  source.buffer = buffer;
  source.connect(s.gain);
  source.onended = () => {
    if (s.source !== source || s.stopped) return;
    s.timer = setTimeout(() => playNext(s), GAP_SECONDS * 1000);
  };
  s.source = source;
  source.start();
}

/**
 * Play `files` one after another. `onChange(filename|null)` reports the take now
 * playing, and null when the audition ends or is stopped.
 */
export function audition(files, { onChange } = {}) {
  stopAudition();
  claimPlayback(stopAudition);
  const gain = audioCtx.createGain();
  gain.gain.value = 0.8;
  gain.connect(audioCtx.destination);
  session = { files, key: files.join('|'), current: null, source: null, gain, onChange, stopped: false, timer: null };
  playNext(session);
}

/** Toggle: stop if these files are auditioning, else start. */
export function toggleAudition(files, opts) {
  if (isAuditioning(files)) stopAudition();
  else audition(files, opts);
}
