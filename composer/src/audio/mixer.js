/**
 * Live mixer graph, built once per playback:
 *   sources -> clip gain -> automation gain -> track gain -> StereoPanner -> master gain -> destination
 *
 * Track gain carries volume × mute/solo, the automation gain carries automation(t) only,
 * so the product is contract 2's master × trackVolume × automation(t).
 * sync() applies mixer changes while playing, smoothed with setTargetAtTime to avoid clicks.
 */
import { trackGain } from '../model/mix.js';

const SMOOTHING = 0.015; // seconds (time constant)

export class Mixer {
  constructor(ctx, destination = ctx.destination) {
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.connect(destination);
    this.strips = new Map(); // trackId -> { automation, gain, pan }
  }

  /** Input node for a track's sources (its automation gain), creating the strip if needed. */
  input(track, tracks) {
    let strip = this.strips.get(track.id);
    if (!strip) {
      const automation = this.ctx.createGain();
      const gain = this.ctx.createGain();
      const pan = this.ctx.createStereoPanner();
      automation.connect(gain);
      gain.connect(pan);
      pan.connect(this.master);
      gain.gain.value = trackGain(track, tracks);
      pan.pan.value = track.pan || 0;
      strip = { automation, gain, pan };
      this.strips.set(track.id, strip);
    }
    return strip.automation;
  }

  automationParam(trackId) {
    return this.strips.get(trackId)?.automation.gain || null;
  }

  /** Drop automation events from `at` on (before rescheduling from there). */
  cancelAutomation(at) {
    for (const strip of this.strips.values()) strip.automation.gain.cancelScheduledValues(at);
  }

  /** Apply master, volume, mute/solo and pan from the document. */
  sync(doc, { immediate = false } = {}) {
    const now = this.ctx.currentTime;
    const set = (param, value) => {
      if (immediate) {
        param.cancelScheduledValues(now);
        param.setValueAtTime(value, now);
      } else {
        param.setTargetAtTime(value, now, SMOOTHING);
      }
    };
    set(this.master.gain, doc.masterVolume);
    const live = new Set();
    for (const track of doc.tracks) {
      live.add(track.id);
      const strip = this.strips.get(track.id);
      if (!strip) continue;
      set(strip.gain.gain, trackGain(track, doc.tracks));
      set(strip.pan.pan, Math.max(-1, Math.min(1, track.pan || 0)));
    }
    // Tracks deleted during playback fade out and disconnect.
    for (const [id, strip] of this.strips) {
      if (!live.has(id)) {
        strip.gain.gain.setTargetAtTime(0, now, SMOOTHING);
        setTimeout(() => strip.pan.disconnect(), 200);
        this.strips.delete(id);
      }
    }
  }

  dispose() {
    const now = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setValueAtTime(this.master.gain.value, now);
    this.master.gain.linearRampToValueAtTime(0, now + 0.01);
    const master = this.master;
    setTimeout(() => master.disconnect(), 50);
    this.strips.clear();
  }
}
