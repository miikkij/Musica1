/**
 * Playback of the store document through the live mixer (audio/mixer.js).
 */
import { audioCtx } from './context.js';
import { Mixer } from './mixer.js';
import { doc, subscribe } from '../store.js';
import { clipEnd } from '../model/loop.js';
import { valueAt } from '../model/automation.js';

let playing = false;
let playheadTime = 0;
let playStartWallTime = 0;
let playStartOffset = 0;
let scheduledSources = [];
let mixer = null;
let animFrameId = null;
let onTick = null;

export function isPlaying() { return playing; }
export function getPlayhead() { return playheadTime; }
export function setOnTick(fn) { onTick = fn; }

/** Mixer changes (volume, pan, mute, solo, master) apply immediately while playing. */
subscribe('change', () => {
  if (playing && mixer) mixer.sync(doc);
});

function scheduleAutomation(track, startFrom, ctxStart) {
  const param = mixer.automationParam(track.id);
  const points = track.automation;
  param.cancelScheduledValues(0);
  param.setValueAtTime(valueAt(points, startFrom), ctxStart);
  for (const point of points) {
    if (point.time > startFrom) {
      param.linearRampToValueAtTime(point.value, ctxStart + (point.time - startFrom));
    }
  }
}

export function play(fromTime) {
  if (playing) stop();
  audioCtx.resume();

  mixer = new Mixer(audioCtx);
  mixer.sync(doc, { immediate: true });

  const startFrom = fromTime ?? playheadTime;
  const ctxStart = audioCtx.currentTime + 0.02;

  for (const track of doc.tracks) {
    const input = mixer.input(track, doc.tracks);
    scheduleAutomation(track, startFrom, ctxStart);

    for (const clip of track.clips) {
      if (clip.missing || !clip.buffer) continue;
      const end = clipEnd(clip);
      if (end <= startFrom) continue;

      const fullLoops = Math.ceil(clip.loopCount);
      for (let loop = 0; loop < fullLoops; loop++) {
        const loopStart = clip.startTime + loop * clip.duration;
        const loopEnd = Math.min(loopStart + clip.duration, end);
        const loopDur = loopEnd - loopStart;
        if (loopEnd <= startFrom || loopDur <= 0) continue;

        const source = audioCtx.createBufferSource();
        source.buffer = clip.buffer;
        const clipGain = audioCtx.createGain();
        source.connect(clipGain);
        clipGain.connect(input);

        const offset = Math.max(0, startFrom - loopStart);
        const when = Math.max(0, loopStart - startFrom);
        source.start(ctxStart + when, (clip.offset || 0) + offset, loopDur - offset);
        scheduledSources.push(source);
      }
    }
  }
  mixer.sync(doc, { immediate: true });

  playing = true;
  playStartWallTime = ctxStart;
  playStartOffset = startFrom;
  animFrameId = requestAnimationFrame(tick);
}

function tick() {
  if (!playing) return;
  playheadTime = playStartOffset + Math.max(0, audioCtx.currentTime - playStartWallTime);
  if (onTick) onTick();
  animFrameId = requestAnimationFrame(tick);
}

export function stop() {
  playing = false;
  if (animFrameId) cancelAnimationFrame(animFrameId);
  const at = audioCtx.currentTime + 0.012;
  for (const src of scheduledSources) {
    try { src.stop(at); } catch { /* already stopped */ }
  }
  scheduledSources = [];
  if (mixer) { mixer.dispose(); mixer = null; }
  if (onTick) onTick();
}

export function seek(time) {
  playheadTime = Math.max(0, time);
  if (playing) {
    stop();
    play(playheadTime);
  } else if (onTick) {
    onTick();
  }
}

/** Re-schedule from the current position after the document changed under playback. */
export function resync() {
  if (playing) play(playheadTime);
}
