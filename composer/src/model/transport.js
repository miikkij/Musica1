/**
 * Transport timing, independent of Web Audio so it can be unit-tested.
 *
 * PlaybackClock maps AudioContext time to timeline time across loop wraps and hands
 * the lookahead scheduler contiguous timeline windows to schedule.
 */
import { beatDuration } from './timebase.js';

export const MIN_LOOP_LENGTH = 0.05; // seconds

/** A loop region usable for playback, or null. */
export function activeLoop(loopRegion, enabled) {
  if (!enabled || !loopRegion) return null;
  const { start, end } = loopRegion;
  if (!(start >= 0) || !(end - start >= MIN_LOOP_LENGTH)) return null;
  return { start, end };
}

/**
 * Where playback should begin. Looping playback that starts at or after the loop end
 * jumps to the loop start; non-looping playback at or after the content end restarts at 0.
 */
export function resolveStart(time, { loop = null, contentEnd = 0 } = {}) {
  const t = Math.max(0, time);
  if (loop && t >= loop.end) return loop.start;
  if (!loop && contentEnd > 0 && t >= contentEnd) return 0;
  return t;
}

export class PlaybackClock {
  /**
   * @param {number} startTime timeline seconds where playback starts
   * @param {number} ctxStart AudioContext time at which startTime sounds
   * @param {{start:number,end:number}|null} loop
   */
  constructor(startTime, ctxStart, loop = null) {
    this.loop = loop;
    this.segments = [{ ctx0: ctxStart, tl0: startTime, fresh: true }];
    this.scheduledCtx = ctxStart;
  }

  get startCtx() { return this.segments[0].ctx0; }

  /**
   * Timeline windows covering AudioContext time up to `until` that have not been handed
   * out yet. Windows are split at the loop end; the first window after a start or wrap
   * has fromStart=true (sounds already in progress there must be started mid-way); the first
   * window after a loop wrap also has wrapped=true (resumed sounds get a de-click ramp).
   * @returns {Array<{t0:number, t1:number, ctx0:number, fromStart:boolean, limit:number, wrapped?:true}>}
   */
  advance(until) {
    const out = [];
    let guard = 0;
    while (this.scheduledCtx < until - 1e-9 && guard++ < 10000) {
      const seg = this.segments[this.segments.length - 1];
      const limit = this.loop ? this.loop.end : Infinity;
      const tlFrom = seg.tl0 + (this.scheduledCtx - seg.ctx0);
      const tlTo = Math.min(tlFrom + (until - this.scheduledCtx), limit);
      if (tlTo > tlFrom) {
        const w = { t0: tlFrom, t1: tlTo, ctx0: seg.ctx0 + (tlFrom - seg.tl0), fromStart: seg.fresh, limit };
        if (seg.fresh && seg.wrap) w.wrapped = true;
        out.push(w);
      }
      seg.fresh = false;
      this.scheduledCtx = seg.ctx0 + (tlTo - seg.tl0);
      if (this.loop && tlTo >= limit - 1e-9) {
        this.segments.push({ ctx0: this.scheduledCtx, tl0: this.loop.start, fresh: true, wrap: true });
        if (this.segments.length > 8) this.segments.splice(1, this.segments.length - 8);
      }
    }
    return out;
  }

  /** Timeline position heard at AudioContext time `ctxTime`. */
  timelineAt(ctxTime) {
    let seg = this.segments[0];
    for (const s of this.segments) {
      if (s.ctx0 <= ctxTime) seg = s;
      else break;
    }
    return seg.tl0 + Math.max(0, ctxTime - seg.ctx0);
  }
}

/**
 * Metronome clicks inside the timeline window [t0, t1).
 * @returns {Array<{time:number, accent:boolean}>}
 */
export function clickTimes(t0, t1, bpm, timeSignature) {
  const beat = beatDuration(bpm, timeSignature);
  const perBar = timeSignature[0];
  const out = [];
  let n = Math.ceil(t0 / beat - 1e-9) || 0; // avoid -0
  for (; n * beat < t1 - 1e-9; n++) {
    out.push({ time: n * beat, accent: n % perBar === 0 });
  }
  return out;
}

/** Count-in clicks: one bar of beats before playback, relative to the count-in start. */
export function countInClicks(bpm, timeSignature) {
  const beat = beatDuration(bpm, timeSignature);
  return Array.from({ length: timeSignature[0] }, (_, i) => ({ offset: i * beat, accent: i === 0 }));
}

/**
 * What the scheduler depends on besides automation and mixer values (which apply
 * live): tempo, time signature, loop region and every clip's placement, audio and
 * mute. A change means the scheduled sources are stale and playback reschedules.
 */
export function structureSignature(doc, loop) {
  const parts = [doc.bpm, doc.timeSignature.join('/'), JSON.stringify(loop)];
  for (const t of doc.tracks) {
    parts.push(t.id);
    for (const c of t.clips) {
      parts.push(`${c.id}:${c.filename}:${c.startTime}:${c.offset}:${c.duration}:${c.loopCount}:${c.phase || 0}:${c.fadeIn || 0}:${c.fadeOut || 0}:`
        + `${c.buffer ? 1 : 0}:${c.mute ? 1 : 0}:${c.gain || 0}`);
    }
  }
  return parts.join('|');
}
