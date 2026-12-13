/**
 * Listening to a song while the generator writes it (ACE Music Flash): which samples to
 * fetch next and when to schedule them (pure; the player is features/generate/live-listen.js).
 * PCM comes as 32-bit float, interleaved, at the generator's sample rate (48 kHz).
 */

/** Frames per request: 8 s at 48 kHz (the server allows up to 32 s). */
export const LIVE_CHUNK = 8 * 48000;
/** Head start before the first chunk plays, and after a gap (s). */
export const LIVE_LEAD = 0.25;

/**
 * What to fetch next from a job's takes ([{session, end, done}], in order): the rest of
 * the take at `cursor.index`, then the next take once this one is done and fully fetched.
 * Returns the (possibly advanced) cursor and {session, start, end} or null (wait).
 */
export function nextFetch(takes, cursor, max = LIVE_CHUNK) {
  let { index, fetched } = cursor;
  const list = takes || [];
  while (index < list.length) {
    const take = list[index];
    const range = nextRange(fetched, take.end, max);
    if (range) return { cursor: { index, fetched }, fetch: { session: take.session, ...range } };
    if (!take.done) break;            // more of this take is on its way
    index += 1;
    fetched = 0;
  }
  return { cursor: { index, fetched }, fetch: null };
}

/** Everything of a finished job has been fetched (cursor from nextFetch). */
export function allFetched(live, cursor) {
  return !live.running && cursor.index >= (live.takes?.length || 0);
}

/** Next range to fetch given what was fetched and what exists, or null. */
export function nextRange(fetched, available, max = LIVE_CHUNK) {
  if (!(available > fetched)) return null;
  return { start: fetched, end: Math.min(available, fetched + max) };
}

/** Interleaved samples -> one Float32Array per channel (a trailing partial frame is dropped). */
export function deinterleave(samples, channels) {
  const frames = Math.floor(samples.length / channels);
  const out = Array.from({ length: channels }, () => new Float32Array(frames));
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < channels; c++) out[c][f] = samples[f * channels + c];
  }
  return out;
}

/**
 * When the next chunk starts: right after the previous one, or (first chunk, or the
 * writer fell behind playback) a short lead from now.
 */
export function scheduleAt(now, nextTime, lead = LIVE_LEAD) {
  return nextTime === null || nextTime < now + 0.02 ? now + lead : nextTime;
}
