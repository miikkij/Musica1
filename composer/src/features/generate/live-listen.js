/**
 * Hear a song while the generator writes it (ACE Music Flash streams its audio): polls
 * GET /api/generators/{id}/live, fetches new samples from .../live/pcm and schedules them
 * back to back on the shared AudioContext, straight to the output like the library
 * preview, whose slot it shares (starting a preview or Audition stops it, and the other
 * way round). Timeline Play stops it too. It ends by itself once the job is over and the
 * last chunk has played. Fetch/schedule math: model/livepcm.js.
 */
import { audioCtx } from '../../audio/context.js';
import * as player from '../../audio/player.js';
import { fetchLive, fetchLivePcm } from '../../api.js';
import { claimPlayback, releasePlayback } from '../library/exclusive.js';
import { nextFetch, allFetched, deinterleave, scheduleAt, LIVE_CHUNK } from '../../model/livepcm.js';
import { PREVIEW_LEVEL } from '../library/preview.js';

const POLL_MS = 400;
let state = null;
const listeners = new Set();

function emit() {
  for (const fn of listeners) {
    try { fn(state?.jobId ?? null); } catch (err) { console.error('live listen listener failed', err); }
  }
}

/** fn(jobId|null) when listening starts or stops. Returns an unsubscribe. */
export function onListenChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function isListening(jobId) {
  return !!state && (jobId == null || state.jobId === jobId);
}

export function stopListening() {
  if (!state) return;
  const s = state;
  state = null;
  clearTimeout(s.timer);
  for (const src of s.sources) {
    src.onended = null;
    try { src.stop(); } catch { /* not started */ }
  }
  try { s.gain.disconnect(); } catch { /* already */ }
  releasePlayback(stopListening);
  emit();
}

/** Start listening to job `jobId` of generator `genId`. */
export async function startListening(genId, jobId) {
  stopListening();
  claimPlayback(stopListening);
  if (audioCtx.state === 'suspended') await audioCtx.resume();
  const gain = audioCtx.createGain();
  gain.gain.value = PREVIEW_LEVEL;
  gain.connect(audioCtx.destination);
  state = { genId, jobId, cursor: { index: 0, fetched: 0 }, nextTime: null, sources: new Set(), gain, timer: 0, ended: false };
  emit();
  poll(state);
}

function finishIfDone(s) {
  if (s.ended && s.sources.size === 0 && state === s) stopListening();
}

async function poll(s) {
  if (state !== s) return;
  if (player.isPlaying()) { stopListening(); return; }
  let more = false;
  try {
    const live = await fetchLive(s.genId);
    if (state !== s) return;
    if (!live.active || live.job_id !== s.jobId) {
      s.ended = true;               // gone (another job, or kept too long): play out what is scheduled
      finishIfDone(s);
      return;
    }
    const { cursor, fetch } = nextFetch(live.takes, s.cursor);
    s.cursor = cursor;
    if (fetch) {
      const buf = await fetchLivePcm(s.genId, fetch.start, fetch.end, fetch.session);
      if (state !== s) return;
      const channels = live.channels || 2;
      const data = deinterleave(new Float32Array(buf), channels);
      const frames = data[0].length;
      if (frames > 0) {
        const audio = audioCtx.createBuffer(channels, frames, live.sample_rate || 48000);
        data.forEach((ch, i) => audio.copyToChannel(ch, i));
        const src = audioCtx.createBufferSource();
        src.buffer = audio;
        src.connect(s.gain);
        const at = scheduleAt(audioCtx.currentTime, s.nextTime);
        src.start(at);
        s.nextTime = at + audio.duration;
        s.sources.add(src);
        src.onended = () => { s.sources.delete(src); finishIfDone(s); };
        s.cursor = { index: cursor.index, fetched: fetch.start + frames };
        more = fetch.end - fetch.start >= LIVE_CHUNK;   // behind: fetch on right away
      }
    } else if (allFetched(live, cursor)) {
      s.ended = true;
      finishIfDone(s);
      return;
    }
  } catch (err) {
    if (err?.status === 409) {     // nothing is being written any more
      s.ended = true;
      finishIfDone(s);
      return;
    }
    console.warn('listening while generating:', err);
  }
  if (state === s) s.timer = setTimeout(() => poll(s), more ? 0 : POLL_MS);
}
