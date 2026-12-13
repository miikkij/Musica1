/**
 * Playback of the store document: a lookahead scheduler feeding the live mixer.
 *
 * Every 25 ms the scheduler asks the PlaybackClock for timeline windows up to 100 ms
 * ahead and schedules clip passes, automation ramps and metronome clicks inside them.
 * Loop wraps are just window boundaries, so looping is seamless. Structural edits made
 * while playing (clip moves, loop region, tempo) reschedule from the current position;
 * mixer edits are applied live by the mixer without rescheduling.
 */
import { audioCtx } from './context.js';
import { Mixer } from './mixer.js';
import { doc, subscribe } from '../store.js';
import { contentEnd, passesInWindow } from '../model/loop.js';
import { automationEvents } from '../model/automation.js';
import { clipGainLinear } from '../model/mix.js';
import { envelopeEvents, makeEdgeMemo, passEnvelopeOptions } from '../model/fades.js';
import { scheduleEnvelope } from './envelope.js';
import { PlaybackClock, activeLoop, resolveStart, clickTimes, countInClicks,
  structureSignature as transportSignature } from '../model/transport.js';
import { barDuration } from '../model/timebase.js';

const LOOKAHEAD = 0.1;      // seconds scheduled ahead of the audio clock
const TIMER_MS = 25;        // scheduler interval
const START_DELAY = 0.03;   // headroom between "play" and the first sound

let playing = false;
let playheadTime = 0;       // timeline seconds (latency-compensated while playing)
let playStartTime = 0;      // where the current playback began (auto-stop returns here)
let clock = null;
let mixer = null;
let clickBus = null;
let timerId = null;
let animFrameId = null;
let onTick = null;
let structureSig = '';
const sources = new Set();

let loopEnabled = false;
let metronomeOn = false;
let countInOn = false;

export function isPlaying() { return playing; }
/** The live mixer while playing (meters read its taps), else null. */
export function getMixer() { return mixer; }
export function getPlayhead() { return playheadTime; }
export function setOnTick(fn) { onTick = fn; }
export function isLoopEnabled() { return loopEnabled; }
export function isMetronomeOn() { return metronomeOn; }
export function isCountInOn() { return countInOn; }

export function setLoopEnabled(on) {
  loopEnabled = !!on;
  if (playing) reschedule();
  notify();
}
export function setMetronome(on) {
  metronomeOn = !!on;
  if (playing) reschedule();
}
export function setCountIn(on) { countInOn = !!on; }

// A/B against reference tracks: view state (never in the document or an export).
let ab = { reference: false, referenceGain: 1 };
export function getReferenceMode() { return { ...ab }; }

// While recording, playback runs on past the end of the content (an empty project too).
let holdOpen = false;
export function setHoldOpen(on) { holdOpen = !!on; }

/** The context time at which the timeline position `start` of this playback is heard (null when stopped). */
export function playbackOrigin() {
  return playing && clock ? { ctx: clock.startCtx, timeline: playStartTime } : null;
}
/** Hear the reference tracks (at `referenceGain`, the level match) instead of the mix. */
export function setReferenceMode(on, referenceGain = 1) {
  ab = { reference: !!on, referenceGain: Number.isFinite(referenceGain) ? referenceGain : 1 };
  if (mixer) {
    mixer.ab = { ...ab };
    mixer.sync(doc, { immediate: true });
  }
}

function notify() { if (onTick) onTick(); }

function currentLoop() {
  return activeLoop(doc.loopRegion, loopEnabled);
}

/** Output latency: what we hear lags the AudioContext clock by this much. */
function outputLatency() {
  return audioCtx.outputLatency || audioCtx.baseLatency || 0;
}

/** Current structure signature (see model/transport.js). */
function structureSignature() {
  return transportSignature(doc, currentLoop());
}

// Live changes (a drag in progress) arrive on every mousemove. Restarting every source each
// time made hundreds of nodes a second and a seam on every track, so while a gesture runs the
// schedule follows at most every LIVE_RESCHEDULE_MS; a committed change reschedules at once.
const LIVE_RESCHEDULE_MS = 120;
let liveTimer = null;

function rescheduleIfChanged() {
  if (playing && structureSignature() !== structureSig) reschedule();
}

subscribe('change', ({ live } = {}) => {
  if (!playing || !mixer) return;
  mixer.sync(doc);
  if (live) {
    if (!liveTimer) liveTimer = setTimeout(() => { liveTimer = null; rescheduleIfChanged(); }, LIVE_RESCHEDULE_MS);
    return;
  }
  clearTimeout(liveTimer);
  liveTimer = null;
  rescheduleIfChanged();
});

// ── Scheduling ───────────────────────────────────────────────────────────────
function trackNode(node, stopAt = null) {
  sources.add(node);
  node.onended = () => sources.delete(node);
  if (stopAt !== null) node.stop(stopAt);
}

function scheduleClick(when, accent) {
  const osc = audioCtx.createOscillator();
  const env = audioCtx.createGain();
  osc.frequency.value = accent ? 1600 : 1000;
  env.gain.setValueAtTime(0, when);
  env.gain.linearRampToValueAtTime(accent ? 0.5 : 0.3, when + 0.002);
  env.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
  osc.connect(env);
  env.connect(clickBus);
  osc.start(when);
  trackNode(osc, when + 0.06);
}

// Seams and crossfades change only with the clip structure, not every 25 ms window.
const trackEdges = makeEdgeMemo();

function scheduleWindow(w) {
  const ctxOf = (t) => w.ctx0 + (t - w.t0);

  for (const tr of doc.tracks) {
    const input = mixer.input(tr, doc.tracks);

    // Automation: piecewise-linear ramps window by window (edits apply within LOOKAHEAD).
    const param = mixer.automationParam(tr.id);
    for (const ev of automationEvents(tr.automation, w)) {
      if (ev.type === 'set') param.setValueAtTime(ev.value, ctxOf(ev.time));
      else param.linearRampToValueAtTime(ev.value, ctxOf(ev.time));
    }

    // Seamless seams (split halves, a loop continued by a copy) get no de-click ramp.
    // Overlapping clips crossfade (equal-power).
    const { seams, xfades } = trackEdges(tr);
    for (const clip of tr.clips) {
      if (clip.missing || clip.mute || !clip.buffer) continue;
      for (const pass of passesInWindow(clip, w.t0, w.t1, { fromStart: w.fromStart, limit: w.limit, wrapped: !!w.wrapped })) {
        if (pass.length <= 0.0005 || pass.bufferOffset >= clip.buffer.duration) continue;
        // A late window starts the pass where the audio clock is (the envelope is trimmed
        // the same way), instead of shifting the whole pass later.
        const now = audioCtx.currentTime;
        const late = Math.max(0, now - ctxOf(pass.time));
        if (late >= pass.length - 0.0005) continue;
        const src = audioCtx.createBufferSource();
        src.buffer = clip.buffer;
        const clipGain = audioCtx.createGain();
        scheduleEnvelope(clipGain.gain, envelopeEvents(clip, pass.time, pass.time + pass.length, passEnvelopeOptions(seams, clip, pass, xfades)), ctxOf, now);
        src.connect(clipGain);
        // Clip gain (contract 2): a static factor after the envelope, as export multiplies it.
        const level = clipGainLinear(clip);
        if (level !== 1) {
          const levelNode = audioCtx.createGain();
          levelNode.gain.value = level;
          clipGain.connect(levelNode);
          levelNode.connect(input);
        } else {
          clipGain.connect(input);
        }
        src.start(ctxOf(pass.time) + late, pass.bufferOffset + late, pass.length - late);
        trackNode(src);
      }
    }
  }

  if (metronomeOn) {
    for (const c of clickTimes(w.t0, w.t1, doc.bpm, doc.timeSignature)) {
      scheduleClick(ctxOf(c.time), c.accent);
    }
  }
}

function schedulerTick() {
  if (!playing || !clock) return;
  for (const w of clock.advance(audioCtx.currentTime + LOOKAHEAD)) scheduleWindow(w);
}

function stopSources(at = audioCtx.currentTime) {
  for (const node of sources) {
    try { node.stop(at); } catch { /* not started or already stopped */ }
  }
  sources.clear();
}

/** Restart scheduling from the position currently heard, keeping the mixer. */
function reschedule() {
  if (!playing) return;
  const ctxStart = audioCtx.currentTime + START_DELAY;
  const from = clock ? clock.timelineAt(ctxStart) : playheadTime;
  stopSources(ctxStart);
  mixer.cancelAutomation(ctxStart);
  const loop = currentLoop();
  const start = loop && from >= loop.end ? loop.start : from;
  clock = new PlaybackClock(start, ctxStart, loop);
  structureSig = structureSignature();
  schedulerTick();
}

// ── Transport ────────────────────────────────────────────────────────────────
export function play(fromTime) {
  if (playing) stop();
  audioCtx.resume();

  const loop = currentLoop();
  const start = resolveStart(fromTime ?? playheadTime, { loop, contentEnd: contentEnd(doc.tracks) });

  mixer = new Mixer(audioCtx);
  mixer.ab = { ...ab };
  clickBus = audioCtx.createGain();
  clickBus.gain.value = 0.8;
  clickBus.connect(audioCtx.destination);
  for (const tr of doc.tracks) mixer.input(tr, doc.tracks);
  mixer.sync(doc, { immediate: true });

  let ctxStart = audioCtx.currentTime + START_DELAY;
  playing = true;
  if (countInOn) {
    for (const c of countInClicks(doc.bpm, doc.timeSignature)) scheduleClick(ctxStart + c.offset, c.accent);
    ctxStart += barDuration(doc.bpm, doc.timeSignature);
  }

  playStartTime = start;
  playheadTime = start;
  clock = new PlaybackClock(start, ctxStart, loop);
  structureSig = structureSignature();
  schedulerTick();
  timerId = setInterval(schedulerTick, TIMER_MS);
  animFrameId = requestAnimationFrame(tick);
}

function tick() {
  if (!playing) return;
  playheadTime = clock.timelineAt(audioCtx.currentTime - outputLatency());

  // Auto-stop at the end of the content when not looping (metronome-only play keeps going).
  const end = contentEnd(doc.tracks);
  if (!clock.loop && !holdOpen && (end > 0 || !metronomeOn) && playheadTime >= end && audioCtx.currentTime >= clock.startCtx) {
    stop();
    playheadTime = playStartTime;
    notify();
    return;
  }
  notify();
  animFrameId = requestAnimationFrame(tick);
}

export function stop() {
  playing = false;
  if (timerId) { clearInterval(timerId); timerId = null; }
  if (animFrameId) { cancelAnimationFrame(animFrameId); animFrameId = null; }
  stopSources(audioCtx.currentTime + 0.012);
  if (mixer) { mixer.dispose(); mixer = null; }
  if (clickBus) { const bus = clickBus; setTimeout(() => bus.disconnect(), 50); clickBus = null; }
  clock = null;
  notify();
}

export function seek(time) {
  playheadTime = Math.max(0, time);
  if (playing) {
    play(playheadTime);
  } else {
    notify();
  }
}

/** Re-schedule from the current position after the document was replaced (undo/load). */
export function resync() {
  if (!playing) return;
  mixer.sync(doc, { immediate: true });
  reschedule();
}
