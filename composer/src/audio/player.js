/**
 * Playback of the store document through Web Audio.
 */
import { audioCtx } from './context.js';
import { doc } from '../store.js';
import { clipEnd } from '../model/loop.js';
import { valueAt } from '../model/automation.js';

let playing = false;
let playheadTime = 0;
let playStartWallTime = 0;
let playStartOffset = 0;
let scheduledSources = [];
let masterGain = null;
let animFrameId = null;
let onTick = null;

export function isPlaying() { return playing; }
export function getPlayhead() { return playheadTime; }
export function setOnTick(fn) { onTick = fn; }

export function setMasterGain(v) {
  if (masterGain) masterGain.gain.value = v;
}

export function play(fromTime) {
  if (playing) stop();
  audioCtx.resume();

  masterGain = audioCtx.createGain();
  masterGain.gain.value = doc.masterVolume;
  masterGain.connect(audioCtx.destination);

  const tracks = doc.tracks;
  const anySolo = tracks.some(t => t.solo);
  const startFrom = fromTime ?? playheadTime;

  for (const track of tracks) {
    if (track.mute) continue;
    if (anySolo && !track.solo) continue;

    const trackGain = audioCtx.createGain();
    const autoPoints = track.automation;
    if (autoPoints.length > 0) {
      const startValue = valueAt(autoPoints, startFrom);
      trackGain.gain.setValueAtTime(startValue, audioCtx.currentTime);
      for (const point of autoPoints) {
        if (point.time > startFrom) {
          const when = audioCtx.currentTime + (point.time - startFrom);
          trackGain.gain.linearRampToValueAtTime(point.value, when);
        }
      }
    } else {
      trackGain.gain.setValueAtTime(track.volume, audioCtx.currentTime);
    }
    trackGain.connect(masterGain);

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
        source.connect(trackGain);

        const offset = Math.max(0, startFrom - loopStart);
        const when = Math.max(0, loopStart - startFrom);
        source.start(audioCtx.currentTime + when, (clip.offset || 0) + offset, loopDur - offset);
        scheduledSources.push(source);
      }
    }
  }

  playing = true;
  playStartWallTime = audioCtx.currentTime;
  playStartOffset = startFrom;
  animFrameId = requestAnimationFrame(tick);
}

function tick() {
  if (!playing) return;
  playheadTime = playStartOffset + (audioCtx.currentTime - playStartWallTime);
  if (onTick) onTick();
  animFrameId = requestAnimationFrame(tick);
}

export function stop() {
  playing = false;
  if (animFrameId) cancelAnimationFrame(animFrameId);
  for (const src of scheduledSources) {
    try { src.stop(); } catch { /* already stopped */ }
  }
  scheduledSources = [];
  if (masterGain) { masterGain.disconnect(); masterGain = null; }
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
