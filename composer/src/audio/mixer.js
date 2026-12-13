/**
 * Live mixer graph, built once per playback:
 *   sources -> clip gain -> automation gain -> track gain -> StereoPanner -> master gain -> destination
 *
 * Track gain carries volume × mute/solo, the automation gain carries automation(t) only,
 * so the product is contract 2's master × trackVolume × automation(t).
 * sync() applies mixer changes while playing, smoothed with setTargetAtTime to avoid clicks.
 */
import { trackGain } from '../model/mix.js';
import { eqFilters, sanitizeSend } from '../model/effects.js';
import { reverbIR, reverbReady } from './reverb.js';

const SMOOTHING = 0.015; // seconds (time constant)
const METER_FFT = 2048;  // ~43 ms at 48 kHz: covers the 33 ms between meter reads

/**
 * Level-meter tap: a channel splitter feeding one AnalyserNode per channel, with the
 * time-domain buffers preallocated (meters read them without allocating). Dead end:
 * nothing is connected to its outputs.
 */
function makeTap(ctx, source) {
  const split = ctx.createChannelSplitter(2);
  source.connect(split);
  const analysers = [0, 1].map((ch) => {
    const an = ctx.createAnalyser();
    an.fftSize = METER_FFT;
    split.connect(an, ch);
    return an;
  });
  return { analysers, bufs: analysers.map(() => new Float32Array(METER_FFT)) };
}

export class Mixer {
  constructor(ctx, destination = ctx.destination) {
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.connect(destination);
    this.strips = new Map(); // trackId -> { automation, gain, pan, tap }
    this.ab = { reference: false, referenceGain: 1 }; // A/B listening (model/mix.js trackGain)
    // Meters: master peak (post-fader) and a K-weighting pair (high shelf + high pass,
    // BS.1770 stage 1 and 2, approximated with BiquadFilterNodes) for short-term loudness.
    this.masterTap = makeTap(ctx, this.master);
    // Shared reverb (model/effects.js): track sends -> one ConvolverNode -> master. The
    // impulse response is export's own; until it is loaded the sends go nowhere.
    this.reverbIn = ctx.createGain();
    this.convolver = null;
    const attach = (buf) => {
      if (!buf || this.convolver || this.disposed) return;
      const conv = ctx.createConvolver();
      conv.normalize = false; // the file is already scaled; export convolves it as is
      conv.buffer = buf;
      this.reverbIn.connect(conv);
      conv.connect(this.master);
      this.convolver = conv;
    };
    if (reverbIR()) attach(reverbIR());
    else reverbReady().then(attach);
    const shelf = ctx.createBiquadFilter();
    shelf.type = 'highshelf';
    shelf.frequency.value = 1681.97;
    shelf.gain.value = 4.0;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 38.13;
    hp.Q.value = 0.5;
    this.master.connect(shelf);
    shelf.connect(hp);
    this.loudnessTap = makeTap(ctx, hp);
  }

  /** Post-fader meter tap of a track (null before its strip exists). */
  meterTap(trackId) {
    return this.strips.get(trackId)?.tap || null;
  }

  /** Input node for a track's sources (its automation gain), creating the strip if needed. */
  input(track, tracks) {
    let strip = this.strips.get(track.id);
    if (!strip) {
      // EQ (3 biquads) -> automation -> volume/mute/solo -> pan -> master, and pan -> send -> reverb.
      const eq = eqFilters(track.eq).map((f) => {
        const node = this.ctx.createBiquadFilter();
        node.type = f.type;
        node.frequency.value = f.freq;
        node.gain.value = f.gainDb;
        if (f.type === 'peaking') node.Q.value = f.q;
        return node;
      });
      const automation = this.ctx.createGain();
      const gain = this.ctx.createGain();
      const pan = this.ctx.createStereoPanner();
      const send = this.ctx.createGain();
      eq[0].connect(eq[1]);
      eq[1].connect(eq[2]);
      eq[2].connect(automation);
      automation.connect(gain);
      gain.connect(pan);
      pan.connect(this.master);
      pan.connect(send);
      send.connect(this.reverbIn);
      gain.gain.value = trackGain(track, tracks, this.ab);
      pan.pan.value = track.pan || 0;
      send.gain.value = sanitizeSend(track.reverb);
      strip = { eq, automation, gain, pan, send, tap: makeTap(this.ctx, pan) };
      this.strips.set(track.id, strip);
    }
    return strip.eq[0];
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
    // sync runs on every document change (each drag frame): only touch params whose
    // target value changed, instead of queueing setTargetAtTime on all of them each time.
    if (!this.lastSet) this.lastSet = new WeakMap();
    const set = (param, value) => {
      if (!immediate && this.lastSet.get(param) === value) return;
      this.lastSet.set(param, value);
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
      set(strip.gain.gain, trackGain(track, doc.tracks, this.ab));
      set(strip.pan.pan, Math.max(-1, Math.min(1, track.pan || 0)));
      set(strip.send.gain, sanitizeSend(track.reverb));
      eqFilters(track.eq).forEach((f, i) => {
        set(strip.eq[i].frequency, f.freq);
        set(strip.eq[i].gain, f.gainDb);
      });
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
    this.disposed = true;
    const now = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setValueAtTime(this.master.gain.value, now);
    this.master.gain.linearRampToValueAtTime(0, now + 0.01);
    const master = this.master;
    setTimeout(() => master.disconnect(), 50);
    this.strips.clear();
  }
}
